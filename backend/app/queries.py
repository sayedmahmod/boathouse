"""Asynchronous SQL execution with history, cancellation and lineage capture.

A statement submitted here returns immediately with a query id. The frontend
polls for status, which is what lets the SQL editor show a live "Running"
state and offer a working Cancel button.
"""
from __future__ import annotations

import logging
import re
import threading
import time
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Any

from . import compute_connections, db, spark

log = logging.getLogger("lakehouse.queries")

# query_id -> result payload for finished/running statements.
_results: dict[str, dict[str, Any]] = {}
_results_lock = threading.RLock()
_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_MAX_CACHED = 200


def _remember(query_id: str, payload: dict[str, Any]) -> None:
    with _results_lock:
        _results[query_id] = payload
        if len(_results) > _MAX_CACHED:
            oldest = sorted(_results.items(), key=lambda kv: kv[1].get("_seq", 0))[: len(_results) - _MAX_CACHED]
            for key, _ in oldest:
                _results.pop(key, None)


def get_result(query_id: str) -> dict[str, Any] | None:
    with _results_lock:
        return _results.get(query_id)


_seq = 0
_seq_lock = threading.Lock()


def _next_seq() -> int:
    global _seq
    with _seq_lock:
        _seq += 1
        return _seq


def submit_query(
    sql: str,
    *,
    source: str = "editor",
    source_id: str | None = None,
    limit: int | None = None,
    namespace: str | None = None,
) -> dict[str, Any]:
    """Start a statement and return its initial (running) record.

    `namespace` ("catalog.schema") is the editor's default catalog and schema:
    unqualified table names resolve against it."""
    query_id = db.new_id()
    started = db.now()
    stmt_type = spark.statement_type(sql)
    tables = spark.referenced_tables(sql)
    target_id = compute_connections.active()["id"]

    db.execute(
        "INSERT INTO query_history (id, sql, status, started_at, source, source_id, statement_type, referenced_tables, compute_id)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (query_id, sql, "RUNNING", started, source, source_id, stmt_type, db.dumps(tables), target_id),
    )

    record = {
        "id": query_id,
        "sql": sql,
        "status": "RUNNING",
        "started_at": started,
        "statement_type": stmt_type,
        "referenced_tables": tables,
        "source": source,
        "source_id": source_id,
        "compute_id": target_id,
        "_seq": _next_seq(),
    }
    _remember(query_id, record)
    spark.submit(_run, query_id, sql, limit, namespace)
    return record


def use_namespace(namespace: str | None) -> None:
    """Point the session at catalog.schema (the editor's default namespace)."""
    if not namespace:
        return
    parts = namespace.split(".")
    if len(parts) != 2 or not all(_IDENT.match(p) for p in parts):
        raise ValueError(f"Invalid catalog.schema '{namespace}'")
    spark.run_sql(f"USE `{parts[0]}`.`{parts[1]}`")


def _run(query_id: str, sql: str, limit: int | None, namespace: str | None = None) -> None:
    t0 = time.perf_counter()
    try:
        use_namespace(namespace)
        result = spark.run_sql(sql, limit=limit, tag=query_id)
        duration = int((time.perf_counter() - t0) * 1000)
        ended = db.now()
        with _results_lock:
            record = _results.get(query_id, {})
            record.update(
                {
                    "status": "FINISHED",
                    "ended_at": ended,
                    "duration_ms": duration,
                    "columns": result["columns"],
                    "rows": result["rows"],
                    "row_count": result["row_count"],
                    "truncated": result["truncated"],
                    "error": None,
                }
            )
            _results[query_id] = record
        db.execute(
            "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, row_count=? WHERE id=?",
            ("FINISHED", ended, duration, result["row_count"], query_id),
        )
    except Exception as exc:  # noqa: BLE001 - surfaced verbatim to the editor
        duration = int((time.perf_counter() - t0) * 1000)
        ended = db.now()
        message = spark.error_message(exc)
        status = "CANCELED" if spark.is_cancellation(exc) else "FAILED"
        with _results_lock:
            record = _results.get(query_id, {})
            record.update(
                {
                    "status": status,
                    "ended_at": ended,
                    "duration_ms": duration,
                    "error": message,
                    "columns": [],
                    "rows": [],
                    "row_count": 0,
                    "truncated": False,
                }
            )
            _results[query_id] = record
        db.execute(
            "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, error=? WHERE id=?",
            (status, ended, duration, message, query_id),
        )


def cancel(query_id: str) -> bool:
    record = get_result(query_id)
    if not record or record.get("status") != "RUNNING":
        return False
    return spark.cancel_tag(query_id)


def run_blocking(
    sql: str,
    *,
    source: str = "job",
    source_id: str | None = None,
    limit: int | None = None,
    namespace: str | None = None,
    parameters: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Execute synchronously — used by the job runner and alert evaluator."""
    query_id = db.new_id()
    started = db.now()
    stmt_type = spark.statement_type(sql)
    tables = spark.referenced_tables(sql)
    db.execute(
        "INSERT INTO query_history (id, sql, status, started_at, source, source_id, statement_type, referenced_tables)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (query_id, sql, "RUNNING", started, source, source_id, stmt_type, db.dumps(tables)),
    )
    t0 = time.perf_counter()
    try:
        use_namespace(namespace)
        result = spark.run_sql(sql, limit=limit, tag=query_id, parameters=parameters)
        duration = int((time.perf_counter() - t0) * 1000)
        db.execute(
            "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, row_count=? WHERE id=?",
            ("FINISHED", db.now(), duration, result["row_count"], query_id),
        )
        return {"id": query_id, "status": "FINISHED", "duration_ms": duration, **result}
    except Exception as exc:  # noqa: BLE001
        duration = int((time.perf_counter() - t0) * 1000)
        message = spark.error_message(exc)
        status = "CANCELED" if spark.is_cancellation(exc) else "FAILED"
        db.execute(
            "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, error=? WHERE id=?",
            (status, db.now(), duration, message, query_id),
        )
        return {"id": query_id, "status": status, "duration_ms": duration, "error": message, "columns": [], "rows": [], "row_count": 0}


def run_tagged(
    sql: str,
    *,
    tag: str,
    source: str = "job",
    source_id: str | None = None,
    limit: int | None = None,
    timeout_s: float | None = None,
    parameters: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Execute one statement under a Spark job tag, honouring a wall-clock timeout.

    On timeout the tag is interrupted so the Spark job actually stops, and the
    result comes back with status ``TIMED_OUT``. Used by the job orchestrator,
    which needs both cancellation and per-task time limits.
    """
    query_id = db.new_id()
    started = db.now()
    stmt_type = spark.statement_type(sql)
    tables = spark.referenced_tables(sql)
    db.execute(
        "INSERT INTO query_history (id, sql, status, started_at, source, source_id, statement_type, referenced_tables)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (query_id, sql, "RUNNING", started, source, source_id, stmt_type, db.dumps(tables)),
    )
    t0 = time.perf_counter()
    future = spark.submit(spark.run_sql, sql, limit=limit, tag=tag, parameters=parameters)
    try:
        result = future.result(timeout=timeout_s)
        duration = int((time.perf_counter() - t0) * 1000)
        db.execute(
            "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, row_count=? WHERE id=?",
            ("FINISHED", db.now(), duration, result["row_count"], query_id),
        )
        return {"id": query_id, "status": "FINISHED", "duration_ms": duration, **result}
    except FutureTimeout:
        spark.cancel_tag(tag)
        duration = int((time.perf_counter() - t0) * 1000)
        db.execute(
            "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, error=? WHERE id=?",
            ("CANCELED", db.now(), duration, f"timed out after {timeout_s:.0f}s", query_id),
        )
        return {"id": query_id, "status": "TIMED_OUT", "duration_ms": duration,
                "error": f"statement timed out after {timeout_s:.0f}s", "columns": [], "rows": [], "row_count": 0}
    except Exception as exc:  # noqa: BLE001
        duration = int((time.perf_counter() - t0) * 1000)
        message = spark.error_message(exc)
        status = "CANCELED" if spark.is_cancellation(exc) else "FAILED"
        db.execute(
            "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, error=? WHERE id=?",
            (status, db.now(), duration, message, query_id),
        )
        return {"id": query_id, "status": status, "duration_ms": duration, "error": message,
                "columns": [], "rows": [], "row_count": 0}


def run_python(
    code: str,
    *,
    kernel_key: str,
    source: str = "notebook",
    source_id: str | None = None,
    timeout_s: float | None = None,
    tag: str | None = None,
    canceled: threading.Event | None = None,
) -> dict[str, Any]:
    """Run a Python cell in a kernel and record it in query history.

    On timeout the cell is interrupted (Spark jobs cancelled, KeyboardInterrupt
    raised in the cell's thread) and the result is TIMED_OUT.
    """
    from . import kernel as kernels

    query_id = db.new_id()
    db.execute(
        "INSERT INTO query_history (id, sql, status, started_at, source, source_id, statement_type, referenced_tables)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (query_id, code, "RUNNING", db.now(), source, source_id, "PYTHON", "[]"),
    )
    kern = kernels.get(kernel_key)
    future = spark.submit(kern.execute, code, tag=tag or query_id, canceled=canceled)
    try:
        result = future.result(timeout=timeout_s)
    except FutureTimeout:
        kern.interrupt()
        try:
            future.result(timeout=30)
        except Exception:  # noqa: BLE001
            pass
        result = {"status": "TIMED_OUT", "duration_ms": int((timeout_s or 0) * 1000),
                  "error": f"cell timed out after {timeout_s:.0f}s", "columns": [], "rows": [], "row_count": 0}
    status = {"FINISHED": "FINISHED", "CANCELED": "CANCELED", "TIMED_OUT": "CANCELED"}.get(result["status"], "FAILED")
    db.execute(
        "UPDATE query_history SET status=?, ended_at=?, duration_ms=?, row_count=?, error=? WHERE id=?",
        (status, db.now(), result.get("duration_ms"), result.get("row_count", 0), result.get("error"), query_id),
    )
    return {"id": query_id, **result}


def history(
    limit: int = 100,
    status: str | None = None,
    search: str | None = None,
    source: str | None = None,
    since: str | None = None,
    min_duration_ms: int | None = None,
) -> list[dict[str, Any]]:
    clauses, params = [], []
    if source and source != "all":
        clauses.append("source = ?")
        params.append(source)
    if since:
        clauses.append("started_at >= ?")
        params.append(since)
    if min_duration_ms:
        clauses.append("duration_ms >= ?")
        params.append(min_duration_ms)
    if status and status != "all":
        clauses.append("status = ?")
        params.append(status.upper())
    if search:
        clauses.append("sql LIKE ?")
        params.append(f"%{search}%")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = db.query(
        f"SELECT * FROM query_history {where} ORDER BY started_at DESC LIMIT ?",
        (*params, limit),
    )
    for row in rows:
        row["referenced_tables"] = db.loads(row.get("referenced_tables"), [])
        row["spark_job_ids"] = db.loads(row.get("spark_job_ids"), [])
    return rows
