"""Spark Connect gateway.

Holds one long-lived Spark Connect session and runs statements on a thread
pool so the FastAPI event loop never blocks. Each statement gets a Spark job
tag, which is what makes real cancellation possible.
"""
from __future__ import annotations

import base64
import datetime as dt
import decimal
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from contextvars import copy_context
from functools import lru_cache
from typing import Any

from . import compute_connections
from .config import settings

log = logging.getLogger("lakehouse.spark")

_session_lock = threading.Lock()
_sessions: dict[tuple[str, str, str], Any] = {}
_tag_sessions: dict[str, Any] = {}
_tag_lock = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="spark")


class SparkUnavailable(RuntimeError):
    """Raised when the Spark Connect server cannot be reached."""


# Errors meaning the session is gone on the server (it restarted, or the
# session timed out). The statement never ran, so it is safe to retry once on
# a fresh session.
_DEAD_SESSION = ("NO_ACTIVE_SESSION", "SESSION_CLOSED", "SESSION_NOT_FOUND", "SESSION_CHANGED", "INVALID_HANDLE")


def is_dead_session(exc: BaseException) -> bool:
    text = f"{type(exc).__name__}: {exc}"
    return any(marker in text for marker in _DEAD_SESSION)


def error_message(exc: BaseException) -> str:
    """The readable part of a Spark error: Spark Connect appends the server's
    JVM stack trace, which buries the message the user needs."""
    message = str(exc)
    cut = message.find("JVM stacktrace:")
    if cut != -1:
        message = message[:cut].rstrip()
    return message


def is_cancellation(exc: BaseException) -> bool:
    """True when a statement stopped because it was cancelled (Spark spells
    it OPERATION_CANCELED / "canceled")."""
    text = str(exc).lower()
    return any(word in text for word in ("operation_canceled", "canceled", "cancelled", "interrupted"))


def _stopped(session: Any) -> bool:
    try:
        return bool(session.is_stopped)
    except Exception:
        return False


def _session_config():
    target = compute_connections.active()
    catalog = compute_connections.catalog_config()
    return target, catalog, (target["id"], target["revision"], catalog["revision"])


def get_session(force_new: bool = False):
    """Reuse a Connect session for a compute target and catalog configuration."""
    target, catalog, key = _session_config()
    with _session_lock:
        session = _sessions.get(key)
        if session is not None and not force_new and not _stopped(session):
            return session
        if session is not None:
            _sessions.pop(key)
            _stop_session(session)
        try:
            import grpc
            from pyspark.sql import SparkSession
            from pyspark.sql.connect.client.core import DefaultChannelBuilder
            from pyspark.sql.connect.client.retries import DefaultPolicy
        except ImportError as exc:
            raise SparkUnavailable("The PySpark Connect client is not installed") from exc
        try:
            endpoint = compute_connections.endpoint(target)
            with DefaultChannelBuilder(endpoint).toChannel() as channel:
                grpc.channel_ready_future(channel).result(timeout=6)
            session = SparkSession.builder.remote(endpoint).create()
            session.client.set_retry_policies([DefaultPolicy(max_retries=4, max_backoff=1000, max_server_retry_delay=2000)])
            register_catalogs(session, config=catalog)
        except grpc.FutureTimeoutError as exc:
            detail = "The SSH tunnel opened but Spark did not respond. Check TCP forwarding and the Spark port." \
                if target["transport"] == "ssh" else "Spark Connect did not accept a gRPC connection"
            raise SparkUnavailable(detail) from exc
        except (ValueError, OSError) as exc:
            if session is not None:
                _stop_session(session)
            detail = str(exc) if isinstance(exc, ValueError) else "Spark Connect could not be reached"
            raise SparkUnavailable(detail) from exc
        except Exception as exc:
            if session is not None:
                _stop_session(session)
            raise SparkUnavailable("Could not start the Spark Connect session") from exc
        _sessions[key] = session
        return session


def _stop_session(session: Any) -> None:
    try:
        session.stop()
    except Exception:
        pass


# Spark catalogs that are not Unity Catalog catalogs of their own.
_RESERVED_CATALOGS = {"spark_catalog", "iceberg", "system"}


def _catalog_names(config: dict) -> list[str]:
    import httpx

    catalog_token = compute_connections.catalog_token(config)
    headers = {"Authorization": f"Bearer {catalog_token}"} if catalog_token and catalog_token != "not_used" else {}
    names = []
    page_token = ""
    for _ in range(50):
        response = httpx.get(
            f"{config['url'].rstrip('/')}/api/2.1/unity-catalog/catalogs",
            params={"page_token": page_token} if page_token else None,
            headers=headers, timeout=5,
        )
        response.raise_for_status()
        body = response.json()
        names.extend(item["name"] for item in body.get("catalogs") or [])
        page_token = body.get("next_page_token")
        if not page_token:
            break
    return [name for name in names if name.lower() not in _RESERVED_CATALOGS and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name)]


def register_catalogs(session: Any, names: list[str] | None = None, *, config: dict | None = None) -> list[str]:
    """Configure Unity Catalog on the Spark driver with its network-facing URL."""
    config = config or compute_connections.catalog_config()
    override = config["source"] == "settings"
    try:
        catalog_token = compute_connections.catalog_token(config)
        if names is None:
            names = _catalog_names(config)
        uri = config["spark_url"] or session.conf.get("spark.sql.catalog.unity.uri", None) or config["url"]
        token = catalog_token if override else session.conf.get("spark.sql.catalog.unity.token", None) or catalog_token
        added = []
        for name in names:
            if name.lower() in _RESERVED_CATALOGS or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
                continue
            key = f"spark.sql.catalog.{name}"
            if not override and session.conf.get(key, None):
                continue
            session.conf.set(f"{key}.uri", uri)
            session.conf.set(f"{key}.token", token or "not_used")
            session.conf.set(key, "io.unitycatalog.spark.UCSingleCatalog")
            added.append(name)
        return added
    except Exception as exc:
        if override:
            raise ValueError("Spark could not configure the workspace Unity Catalog") from exc
        log.warning("Unity Catalog registration unavailable on the default Spark session")
        return []


def catalog_loaded(name: str) -> bool:
    """Whether the live session has instantiated catalog `name` (it then
    shows in SHOW CATALOGS until the session ends)."""
    _, _, key = _session_config()
    session = _sessions.get(key)
    if session is None or _stopped(session):
        return False
    try:
        session.conf.unset(f"spark.sql.catalog.{name}")
        session.conf.unset(f"spark.sql.catalog.{name}.uri")
        session.conf.unset(f"spark.sql.catalog.{name}.token")
        rows = session.sql("SHOW CATALOGS").collect()
    except Exception:  # noqa: BLE001
        return False
    return any(str(r[0]).lower() == name.lower() for r in rows)


def table_location(catalog: str, schema: str, table: str, root: str | None = None) -> str:
    """Directory for the Delta files of a table the workspace creates.

    UC OSS rejects managed tables, so tables are EXTERNAL under the warehouse
    mount. `unity` keeps the schema/table layout; other catalogs get their own
    prefix so equal names never share a directory (frontend/src/lib/storage.ts
    applies the same rule)."""
    base = (root or settings.pipeline_storage_root).rstrip("/")
    prefix = "" if catalog == "unity" else f"{catalog}/"
    return f"{base}/{prefix}{schema}/{table}"


def recover_session(stale: Any) -> None:
    """Drop the cached session if it is still the session that failed."""
    with _session_lock:
        for key, session in list(_sessions.items()):
            if session is stale:
                _sessions.pop(key)
                _stop_session(stale)
                break


def reset_session() -> None:
    target, _, _ = _session_config()
    with _session_lock:
        for key in [key for key in _sessions if key[0] == target["id"]]:
            _stop_session(_sessions.pop(key))


def stop_sessions() -> None:
    with _session_lock:
        for session in _sessions.values():
            _stop_session(session)
        _sessions.clear()


def json_safe(value: Any) -> Any:
    """Convert a Spark value into something json.dumps can handle."""
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    if isinstance(value, decimal.Decimal):
        return float(value)
    if isinstance(value, (dt.datetime, dt.date, dt.time)):
        return value.isoformat()
    if isinstance(value, dt.timedelta):
        return value.total_seconds()
    if isinstance(value, (bytes, bytearray)):
        return base64.b64encode(bytes(value)).decode("ascii")
    if isinstance(value, dict):
        return {str(k): json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [json_safe(v) for v in value]
    as_dict = getattr(value, "asDict", None)
    if callable(as_dict):
        try:
            return {str(k): json_safe(v) for k, v in as_dict().items()}
        except Exception:
            pass
    return str(value)


# Statements that produce a result set worth rendering as a grid.
_SELECTISH = re.compile(r"^\s*(select|with|show|describe|desc|explain|values|table|from)\b", re.I)
_DDL = re.compile(r"^\s*(create|alter|drop|truncate|comment|grant|revoke|use|set|refresh|msck|vacuum|optimize|analyze|repair)\b", re.I)
_DML = re.compile(r"^\s*(insert|update|delete|merge|copy)\b", re.I)


def statement_type(sql: str) -> str:
    stripped = strip_comments(sql).strip()
    if _SELECTISH.match(stripped):
        return "SELECT"
    if _DML.match(stripped):
        return "DML"
    if _DDL.match(stripped):
        return "DDL"
    return "OTHER"


def strip_comments(sql: str) -> str:
    sql = re.sub(r"/\*.*?\*/", " ", sql, flags=re.S)
    sql = re.sub(r"--[^\n]*", " ", sql)
    return sql


_TABLE_REF = re.compile(
    r"\b(?:from|join|into|update|table|using|merge\s+into|insert\s+overwrite(?:\s+table)?)\s+"
    r"(?:if\s+(?:not\s+)?exists\s+)?"
    r"(`?[A-Za-z_][\w]*`?(?:\.`?[A-Za-z_][\w]*`?){0,2})",
    re.I,
)

# Words the reference pattern can capture that are never table names.
_NOT_TABLES = {
    "select", "values", "lateral", "unnest", "json", "if", "exists", "not", "as",
    "table", "set", "using", "on", "where", "read_files", "parquet", "csv", "delta",
    "iceberg", "orc", "text", "avro",
}
_FILE_FORMATS = {"parquet", "csv", "json", "delta", "orc", "text", "avro", "binaryfile"}


def referenced_tables(sql: str) -> list[str]:
    """Best-effort extraction of table identifiers, used to build lineage."""
    found: list[str] = []
    for match in _TABLE_REF.finditer(strip_comments(sql)):
        name = match.group(1).replace("`", "")
        if name.lower() in _NOT_TABLES:
            continue
        # parquet.`/path` style direct file reads are not tables.
        if "." in name and name.split(".")[0].lower() in _FILE_FORMATS:
            continue
        if name not in found:
            found.append(name)
    return found


def split_statements(sql: str) -> list[str]:
    """Split a script on semicolons that are not inside quotes or comments."""
    statements: list[str] = []
    buf: list[str] = []
    quote: str | None = None
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        if quote:
            buf.append(ch)
            if ch == "\\" and nxt:
                buf.append(nxt)
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in ("'", '"', "`"):
            quote = ch
            buf.append(ch)
            i += 1
            continue
        if ch == "-" and nxt == "-":
            while i < n and sql[i] != "\n":
                buf.append(sql[i])
                i += 1
            continue
        if ch == "/" and nxt == "*":
            buf.append(ch)
            buf.append(nxt)
            i += 2
            while i < n and not (sql[i] == "*" and i + 1 < n and sql[i + 1] == "/"):
                buf.append(sql[i])
                i += 1
            continue
        if ch == ";":
            statements.append("".join(buf))
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    if "".join(buf).strip():
        statements.append("".join(buf))
    return [s for s in (st.strip() for st in statements) if s]


def _schema_fields(df: Any) -> list[dict[str, Any]]:
    try:
        return [
            {
                "name": f.name,
                "type": f.dataType.simpleString(),
                "nullable": bool(f.nullable),
            }
            for f in df.schema.fields
        ]
    except Exception:
        return []


_SQL_PARAMETER_TOKEN = re.compile(
    r"[rR]'[^']*(?:'|\Z)|[rR]\"[^\"]*(?:\"|\Z)"
    r"|'(?:\\[\s\S]|''|[^'\\])*(?:'|\Z)|\"(?:\\[\s\S]|\"\"|[^\"\\])*(?:\"|\Z)"
    r"|`(?:``|[^`])*(?:`|\Z)|--[^\r\n]*|(?P<block>/\*)|::|:(?P<name>[A-Za-z_][A-Za-z0-9_]*)"
)
_BLOCK_COMMENT_TOKEN = re.compile(r"/\*|\*/")


def _bind_string_parameters(sql: str, parameters: dict[str, str]) -> str:
    """Replace bound markers outside quoted text and comments with hex literals."""
    parts: list[str] = []
    cursor = copied_until = 0
    while token := _SQL_PARAMETER_TOKEN.search(sql, cursor):
        cursor = token.end()
        if token.group("block"):
            depth = 1
            cursor = len(sql)
            for delimiter in _BLOCK_COMMENT_TOKEN.finditer(sql, token.end()):
                depth += 1 if delimiter[0] == "/*" else -1
                if depth == 0:
                    cursor = delimiter.end()
                    break
        name = token.group("name")
        if name is not None and name in parameters:
            # Only hexadecimal digits reach SQL, regardless of quoting settings.
            literal = parameters[name].encode("utf-8").hex()
            parts.extend((sql[copied_until:token.start()], f"CAST(X'{literal}' AS STRING)"))
            copied_until = token.end()
    parts.append(sql[copied_until:])
    return "".join(parts)


@lru_cache(maxsize=4)
def _needs_parameter_workaround(session: Any) -> bool:
    # SPARK-59672: Spark 4.1 drops bound arguments when a custom SQL parser is installed.
    return session.version.startswith("4.1.") and bool(session.conf.get("spark.sql.extensions", ""))


def parameterized_sql(session: Any, sql: str, parameters: dict[str, str] | None = None):
    if parameters and _needs_parameter_workaround(session):
        return session.sql(_bind_string_parameters(sql, parameters))
    return session.sql(sql, args=parameters)


def run_sql(
    sql: str, *, limit: int | None = None, tag: str | None = None, parameters: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Execute one statement and materialise its result.

    Runs on the calling thread — callers dispatch it through `submit`.
    """
    spark = get_session()
    try:
        return _run_sql_on(spark, sql, limit, tag, parameters)
    except Exception as exc:
        if not is_dead_session(exc):
            raise
        recover_session(spark)
        return _run_sql_on(get_session(), sql, limit, tag, parameters)


def _run_sql_on(spark: Any, sql: str, limit: int | None, tag: str | None, parameters: dict[str, str] | None) -> dict[str, Any]:
    if tag:
        with _tag_lock:
            _tag_sessions[tag] = spark
        try:
            spark.addTag(tag)
        except Exception:
            pass
    try:
        df = parameterized_sql(spark, sql, parameters)
        kind = statement_type(sql)
        cap = settings.max_result_rows if limit is None else min(limit, settings.max_result_rows)
        columns = _schema_fields(df)
        if not columns:
            return {"columns": [], "rows": [], "row_count": 0, "truncated": False, "statement_type": kind}
        # Pull one extra row so we can tell the UI the grid was truncated.
        collected = df.limit(cap + 1).collect()
        truncated = len(collected) > cap
        rows = [[json_safe(v) for v in row] for row in collected[:cap]]
        return {
            "columns": columns,
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
            "statement_type": kind,
        }
    finally:
        if tag:
            with _tag_lock:
                _tag_sessions.pop(tag, None)
            try:
                spark.removeTag(tag)
            except Exception:
                pass


def cancel_tag(tag: str, *, session: Any = None) -> bool:
    try:
        with _tag_lock:
            session = _tag_sessions.get(tag, session)
        if session is None:
            return False
        session.interruptTag(tag)
        return True
    except Exception as exc:
        log.warning("interruptTag(%s) failed: %s", tag, exc)
        return False


def submit(fn, *args, **kwargs):
    with compute_connections.using(compute_connections.active()):
        return _pool.submit(copy_context().run, fn, *args, **kwargs)


_probe_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="spark-probe")


def _check_session(session: Any, workload: bool) -> dict:
    version = session.version
    if not workload:
        return {"version": version}
    session.sql("SELECT 1").collect()
    try:
        names = _catalog_names(compute_connections.catalog_config())
        if names:
            session.sql(f"SHOW NAMESPACES IN `{names[0]}`").collect()
    except Exception as exc:
        if is_dead_session(exc):
            raise
        raise SparkUnavailable("Spark SQL responded, but the workspace Unity Catalog check failed") from exc
    return {"version": version, "catalogs": [row[0] for row in session.sql("SHOW CATALOGS").collect()]}


def _probe(workload: bool) -> dict:
    session = get_session()
    try:
        return _check_session(session, workload)
    except Exception as exc:
        if not is_dead_session(exc):
            raise
        recover_session(session)
        return _check_session(get_session(), workload)


def health(timeout: float = 6.0, workload: bool = False) -> dict[str, Any]:
    """Probe the selected target without exposing its connection credentials."""
    label = compute_connections.label(compute_connections.active())
    future = _probe_pool.submit(copy_context().run, _probe, workload)
    try:
        return {"reachable": True, **future.result(timeout=timeout), "remote": label}
    except FutureTimeout:
        future.cancel()
        message = f"Spark Connect did not answer within {timeout:.0f}s"
    except SparkUnavailable as exc:
        message = str(exc)
    except Exception:
        message = "Spark answered, but the connection check failed"
    return {"reachable": False, "error": message, "remote": label}
