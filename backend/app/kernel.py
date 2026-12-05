"""Python execution for notebook cells.

Each notebook gets its own kernel: a persistent namespace in which cells run
one after another, so variables defined in one cell are visible in the next,
as in Jupyter. The namespace is pre-loaded with the shared Spark Connect
session (`spark`), a `display()` helper and an `sql()` shortcut, so Python
cells drive the same cluster as SQL cells.

Execution happens in this API process. That matches the rest of the workspace,
which is a trusted local tool without authentication (see the README's
"Security and scope"); never expose it to an untrusted network.
"""
from __future__ import annotations

import ast
import ctypes
import io
import sys
import threading
import time
import traceback
from types import SimpleNamespace
from typing import Any

from . import db, spark
from .config import settings

# Rows a single Python result renders, on top of the global result cap.
_DISPLAY_ROWS = 1000
# Characters of stdout/stderr kept per cell.
_MAX_OUTPUT = 200_000


class _ThreadRoutedStream(io.TextIOBase):
    """sys.stdout/sys.stderr replacement that sends each thread's writes to the
    buffer of the cell it is running, and everything else to the real stream.

    contextlib.redirect_stdout swaps the process-wide stream, which would mix
    output from concurrently running cells (and from the server itself)."""

    def __init__(self, fallback: Any) -> None:
        self._fallback = fallback
        self._local = threading.local()

    def bind(self, buffer: io.StringIO | None) -> None:
        self._local.buffer = buffer

    def write(self, text: str) -> int:  # type: ignore[override]
        buffer = getattr(self._local, "buffer", None)
        if buffer is not None:
            return buffer.write(text)
        return self._fallback.write(text)

    def flush(self) -> None:
        buffer = getattr(self._local, "buffer", None)
        if buffer is None:
            self._fallback.flush()

    @property
    def encoding(self) -> str:  # type: ignore[override]
        return getattr(self._fallback, "encoding", "utf-8")

    def isatty(self) -> bool:
        return False


_install_lock = threading.Lock()
_stdout: _ThreadRoutedStream | None = None
_stderr: _ThreadRoutedStream | None = None


def _streams() -> tuple[_ThreadRoutedStream, _ThreadRoutedStream]:
    global _stdout, _stderr
    with _install_lock:
        if _stdout is None or sys.stdout is not _stdout:
            _stdout = _ThreadRoutedStream(sys.stdout)
            sys.stdout = _stdout
        if _stderr is None or sys.stderr is not _stderr:
            _stderr = _ThreadRoutedStream(sys.stderr)
            sys.stderr = _stderr
        return _stdout, _stderr


class CellInterrupted(BaseException):
    """Raised inside a running cell when the user cancels it."""


# --------------------------------------------------------------------- results


def _is_spark_df(value: Any) -> bool:
    return all(hasattr(value, attr) for attr in ("schema", "limit", "collect")) and hasattr(value, "sparkSession")


def _is_pandas_df(value: Any) -> bool:
    return type(value).__name__ == "DataFrame" and hasattr(value, "dtypes") and hasattr(value, "to_dict")


def _tabulate(value: Any, limit: int) -> dict[str, Any] | None:
    """Turn a DataFrame-like value into the grid shape the UI renders."""
    if _is_spark_df(value):
        columns = [
            {"name": f.name, "type": f.dataType.simpleString(), "nullable": bool(f.nullable)}
            for f in value.schema.fields
        ]
        collected = value.limit(limit + 1).collect()
        rows = [[spark.json_safe(v) for v in row] for row in collected[:limit]]
        return {"columns": columns, "rows": rows, "row_count": len(rows), "truncated": len(collected) > limit}
    if _is_pandas_df(value):
        frame = value.reset_index(drop=False) if value.index.name else value
        head = frame.head(limit + 1)
        columns = [{"name": str(c), "type": str(t), "nullable": True} for c, t in zip(head.columns, head.dtypes)]
        rows = [[spark.json_safe(v) for v in record] for record in head.itertuples(index=False, name=None)]
        truncated = len(rows) > limit
        return {"columns": columns, "rows": rows[:limit], "row_count": min(len(rows), limit), "truncated": truncated}
    if isinstance(value, list) and value and all(hasattr(r, "asDict") for r in value[:50]):
        first = value[0].asDict()
        columns = [{"name": k, "type": type(v).__name__, "nullable": True} for k, v in first.items()]
        rows = [[spark.json_safe(v) for v in r] for r in value[:limit]]
        return {"columns": columns, "rows": rows, "row_count": len(rows), "truncated": len(value) > limit}
    return None


# --------------------------------------------------------------------- kernel


class Widgets:
    def __init__(self, parameters: dict[str, str] | None = None) -> None:
        self._values = dict(parameters or {})

    def text(self, name: str, defaultValue: str, label: str | None = None) -> None:
        """Define a text parameter with a default for interactive runs."""
        self._values.setdefault(name, defaultValue)

    def get(self, name: str) -> str:
        return self._values[name]

    def getAll(self) -> dict[str, str]:
        return self._values.copy()


class Kernel:
    def __init__(self, key: str, parameters: dict[str, str] | None = None) -> None:
        self.key = key
        self.widgets = Widgets(parameters)
        self.namespace: dict[str, Any] = {}
        self.lock = threading.Lock()
        self.execution_count = 0
        self.created_at = db.now()
        self.last_used_at = self.created_at
        self.busy = False
        self.thread_id: int | None = None
        self.tag: str | None = None
        self._displays: list[dict[str, Any]] = []
        self._limit = _DISPLAY_ROWS
        self._bootstrapped = False

    # The namespace is filled lazily so a kernel can exist while Spark is down.
    def _bootstrap(self) -> None:
        session = spark.get_session()
        # One cheap round trip before user code runs: if Spark Connect
        # restarted since the last cell, reconnect now instead of failing the
        # cell halfway through.
        try:
            session.conf.get("spark.sql.session.timeZone")
        except Exception as exc:
            if not spark.is_dead_session(exc):
                raise
            spark.recover_session(session)
            session = spark.get_session()
        if self._bootstrapped and self.namespace.get("spark") is session:
            return
        # First run, or the shared session was replaced after Spark Connect
        # restarted: point `spark`/`sql` at the live session.
        self.namespace.update(
            {
                "__name__": "__notebook__",
                "spark": session,
                "display": self._display,
                "sql": lambda statement: spark.parameterized_sql(session, statement, self.widgets.getAll()),
                "dbutils": SimpleNamespace(widgets=self.widgets),
            }
        )
        self._bootstrapped = True

    def _display(self, value: Any, *_: Any, **__: Any) -> None:
        table = _tabulate(value, self._limit)
        if table is not None:
            self._displays.append(table)
        else:
            print(repr(value))

    def execute(
        self, code: str, *, limit: int | None = None, tag: str | None = None,
        canceled: threading.Event | None = None,
    ) -> dict[str, Any]:
        """Run one cell. Never raises: failures come back as status FAILED."""
        with self.lock:
            self.busy = True
            self.thread_id = threading.get_ident()
            self.tag = tag or db.new_id()
            self.execution_count += 1
            self.last_used_at = db.now()
            self._displays = []
            self._limit = min(limit or _DISPLAY_ROWS, settings.max_result_rows)
            out, err = io.StringIO(), io.StringIO()
            stdout, stderr = _streams()
            stdout.bind(out)
            stderr.bind(err)
            t0 = time.perf_counter()
            status, error, value_repr, table = "FINISHED", None, None, None
            session = None
            try:
                if canceled is not None and canceled.is_set():
                    raise CellInterrupted
                self._bootstrap()
                session = self.namespace.get("spark")
                try:
                    session.addTag(self.tag)
                except Exception:
                    session = None
                if canceled is not None and canceled.is_set():
                    raise CellInterrupted
                result = self._run(code)
                if result is not None:
                    table = _tabulate(result, self._limit)
                    if table is None:
                        value_repr = repr(result)[:_MAX_OUTPUT]
            except CellInterrupted:
                status, error = "CANCELED", "Cell interrupted"
            except KeyboardInterrupt:
                status, error = "CANCELED", "Cell interrupted"
            except spark.SparkUnavailable as exc:
                status, error = "FAILED", f"Spark Connect is not reachable: {exc}"
            except BaseException as exc:  # noqa: BLE001 - user code may raise anything
                status = "FAILED"
                error = _format_traceback()
                if spark.is_dead_session(exc):
                    # User code may have side effects, so do not re-run it.
                    spark.recover_session(session)
                    error += (
                        "\nThe Spark Connect session was lost (did the server restart?). "
                        "A new session is ready: run the cell again. DataFrames created "
                        "before the restart must be recreated."
                    )
            finally:
                stdout.bind(None)
                stderr.bind(None)
                if session is not None:
                    try:
                        session.removeTag(self.tag)
                    except Exception:
                        pass
                self.busy = False
                self.thread_id = None
            if table is None and self._displays:
                table = self._displays[-1]
            output = out.getvalue()
            if err.getvalue():
                output += err.getvalue()
            payload: dict[str, Any] = {
                "status": status,
                "duration_ms": int((time.perf_counter() - t0) * 1000),
                "execution_count": self.execution_count,
                "stdout": output[-_MAX_OUTPUT:],
                "value": value_repr,
                "error": error,
                "columns": [],
                "rows": [],
                "row_count": 0,
                "truncated": False,
                "statement_type": "PYTHON",
            }
            if table:
                payload.update(table)
            if len(self._displays) > 1:
                payload["displays"] = self._displays[:-1] if table is self._displays[-1] else self._displays
            return payload

    def _run(self, code: str) -> Any:
        """exec the cell; evaluate a trailing expression and return its value."""
        tree = ast.parse(code, filename="<cell>", mode="exec")
        last_expr = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last_expr = ast.Expression(tree.body.pop().value)
        exec(compile(tree, "<cell>", "exec"), self.namespace)  # noqa: S102 - this is the feature
        if last_expr is not None:
            return eval(compile(last_expr, "<cell>", "eval"), self.namespace)  # noqa: S307
        return None

    def interrupt(self) -> bool:
        """Stop the running cell: cancel its Spark jobs and raise in its thread."""
        if not self.busy:
            return False
        if self.tag:
            spark.cancel_tag(self.tag, session=self.namespace.get("spark"))
        thread_id = self.thread_id
        if thread_id is not None:
            ctypes.pythonapi.PyThreadState_SetAsyncExc(ctypes.c_ulong(thread_id), ctypes.py_object(CellInterrupted))
        return True

    def info(self) -> dict[str, Any]:
        names = sorted(
            k for k, v in self.namespace.items()
            if not k.startswith("_") and k not in {"spark", "display", "sql", "dbutils"} and not isinstance(v, type(sys))
        )
        return {
            "key": self.key,
            "status": "busy" if self.busy else ("idle" if self._bootstrapped else "not started"),
            "execution_count": self.execution_count,
            "created_at": self.created_at,
            "last_used_at": self.last_used_at,
            "variables": [
                {"name": n, "type": type(self.namespace[n]).__name__} for n in names[:200]
            ],
        }


def _format_traceback() -> str:
    """Traceback with the kernel's own frames removed, so it points at the cell."""
    etype, value, tb = sys.exc_info()
    frames = traceback.extract_tb(tb)
    # Only the user's own code is useful: the kernel's frames and library
    # internals (pyspark's gRPC client, pandas, ...) just bury the message.
    keep = [f for f in frames if f.filename == "<cell>"]
    lines = ["Traceback (most recent call last):\n"] if keep else []
    lines += traceback.format_list(keep)
    message = "".join(traceback.format_exception_only(etype, value))
    # Spark Connect errors append the server's JVM stack trace to the message.
    jvm = message.find("\n\nJVM stacktrace:")
    if jvm != -1:
        message = message[:jvm].rstrip() + "\n"
    lines.append(message)
    return "".join(lines)[-_MAX_OUTPUT:]


_kernels: dict[str, Kernel] = {}
_kernels_lock = threading.Lock()


def get(key: str, parameters: dict[str, str] | None = None) -> Kernel:
    with _kernels_lock:
        kernel = _kernels.get(key)
        if kernel is None:
            kernel = _kernels[key] = Kernel(key, parameters)
        return kernel


def peek(key: str) -> Kernel | None:
    with _kernels_lock:
        return _kernels.get(key)


def all_kernels() -> list[Kernel]:
    with _kernels_lock:
        return list(_kernels.values())


def restart(key: str) -> None:
    with _kernels_lock:
        kernel = _kernels.pop(key, None)
    if kernel is not None:
        kernel.interrupt()


def discard_prefix(prefix: str) -> None:
    """Drop kernels created for one job run once it finishes."""
    with _kernels_lock:
        for key in [k for k in _kernels if k.startswith(prefix)]:
            _kernels.pop(key, None)
