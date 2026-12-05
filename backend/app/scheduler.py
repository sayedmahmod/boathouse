"""Background ticker: fires schedules and evaluates alerts.

Job and pipeline *execution* lives in :mod:`app.orchestrator` and
:mod:`app.pipelines`; this module only decides *when* something should run. It
ticks every 10 seconds and:

* triggers jobs whose ``next_run_at`` has passed, then recomputes it
* keeps ``continuous`` jobs running
* drains the job run queue when concurrency frees up
* triggers pipelines on their schedule
* evaluates due alerts

Schedules are one of: ``interval`` (every N minutes/hours), ``daily`` (HH:MM),
or ``cron`` (a five-field expression plus a timezone).
"""
from __future__ import annotations

import logging
import threading
from datetime import datetime, timedelta, timezone
from typing import Any

from . import cron, db, notifications, orchestrator, pipelines, queries

log = logging.getLogger("lakehouse.scheduler")

_stop = threading.Event()
_thread: threading.Thread | None = None

_TICK_SECONDS = 10


def compute_next_run(schedule: dict[str, Any] | None, after: datetime | None = None) -> str | None:
    if not schedule:
        return None
    base = after or datetime.now(timezone.utc)
    kind = schedule.get("kind")
    try:
        if kind == "interval":
            every = max(1, int(schedule.get("every", 15)))
            unit = schedule.get("unit", "minutes")
            delta = timedelta(minutes=every) if unit == "minutes" else timedelta(hours=every)
            return _iso(base + delta)
        if kind == "daily":
            hh, _, mm = str(schedule.get("at", "03:00")).partition(":")
            target = base.replace(hour=int(hh or 3), minute=int(mm or 0), second=0, microsecond=0)
            if target <= base:
                target += timedelta(days=1)
            return _iso(target)
        if kind == "cron":
            expr = cron.Cron(schedule.get("cron", "0 * * * *"), schedule.get("tz", "UTC"))
            return _iso(expr.next_after(base))
    except (cron.CronError, ValueError) as exc:
        log.warning("bad schedule %s: %s", schedule, exc)
        return None
    return None


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


# --------------------------------------------------------------------- alerts


AGGREGATIONS = ("first", "sum", "avg", "min", "max", "count", "count_distinct")


def _numeric(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _aggregate(values: list[Any], aggregation: str) -> Any:
    if aggregation == "count":
        return sum(1 for v in values if v is not None)
    if aggregation == "count_distinct":
        return len({str(v) for v in values if v is not None})
    if aggregation == "first":
        return values[0] if values else None
    nums = [n for n in (_numeric(v) for v in values) if n is not None]
    if not nums:
        return None
    if aggregation == "sum":
        return sum(nums)
    if aggregation == "avg":
        return sum(nums) / len(nums)
    if aggregation == "min":
        return min(nums)
    if aggregation == "max":
        return max(nums)
    return values[0] if values else None


def condition_outcome(alert: dict[str, Any], *, source_id: str | None = None) -> dict[str, Any]:
    """Run the alert query and evaluate its condition without persisting anything.

    Mirrors the alert editor's condition block: an aggregation (first row, sum, avg,
    min, max, count, count distinct) of one column, an operator, and a threshold that is
    either a static value or the same aggregation of a second column.
    """
    aggregation = alert.get("aggregation") or "first"
    threshold_type = alert.get("threshold_type") or "static"
    limit = 1 if aggregation == "first" else 10000
    outcome = queries.run_blocking(alert["sql"], source="alert", source_id=source_id, limit=limit)
    columns = [c["name"] for c in outcome.get("columns", [])]
    base: dict[str, Any] = {"columns": columns, "value": None, "threshold_value": None, "error": None}
    if outcome["status"] != "FINISHED":
        return {**base, "state": "error", "error": outcome.get("error") or "query failed"}
    rows = outcome.get("rows", [])
    if not rows:
        empty = alert.get("empty_result_state") or "error"
        return {**base, "state": empty, "error": "query returned no rows" if empty == "error" else None}
    column = alert.get("column_name") or (columns[0] if columns else None)
    if column not in columns:
        return {**base, "state": "error", "error": f"column '{column}' not in result"}
    value = _aggregate([r[columns.index(column)] for r in rows], aggregation)
    threshold: Any = alert.get("threshold")
    if threshold_type == "column":
        if threshold not in columns:
            return {**base, "value": value, "state": "error", "error": f"threshold column '{threshold}' not in result"}
        threshold = _aggregate([r[columns.index(threshold)] for r in rows], aggregation)
    if value is None:
        return {**base, "state": "error", "error": f"no numeric values in '{column}' to {aggregation}"}
    state = "triggered" if _compare(value, alert.get("operator") or ">", str(threshold)) else "ok"
    return {**base, "state": state, "value": value, "threshold_value": threshold}


def evaluate_alert(alert_id: str) -> dict[str, Any] | None:
    alert = db.query_one("SELECT * FROM alerts WHERE id = ?", (alert_id,))
    if not alert:
        return None
    result = condition_outcome(alert, source_id=alert_id)
    state, value, error = result["state"], result["value"], result["error"]
    checked = db.now()
    previous = alert.get("state") or "unknown"

    db.execute(
        "UPDATE alerts SET state=?, last_checked_at=?, last_value=?"
        + (", last_triggered_at=?" if state == "triggered" else "")
        + " WHERE id=?",
        (state, checked, None if value is None else str(value), checked, alert_id)
        if state == "triggered"
        else (state, checked, None if value is None else str(value), alert_id),
    )
    db.execute(
        "INSERT INTO alert_events (id, alert_id, state, value, checked_at, error) VALUES (?,?,?,?,?,?)",
        (db.new_id(), alert_id, state, None if value is None else str(value), checked, error),
    )

    # Notify on a change into TRIGGERED/ERROR (or on every TRIGGERED evaluation when the
    # alert repeats), and optionally when it recovers to OK.
    urls = db.loads(alert.get("notifications"), []) or []
    repeat = (alert.get("notify_mode") or "once") == "each"
    send = (
        (state in ("triggered", "error") and (state != previous or (repeat and state == "triggered")))
        or (state == "ok" and previous in ("triggered", "error") and bool(alert.get("notify_on_ok")))
    )
    if urls and send:
        notifications.dispatch(
            f"alert_{state}",
            urls,
            {
                "subject_kind": "alert",
                "subject_id": alert_id,
                "alert_name": alert["name"],
                "state": state.upper(),
                "previous_state": previous.upper(),
                "value": value,
                "threshold": result.get("threshold_value") if result.get("threshold_value") is not None else alert.get("threshold"),
                "operator": alert.get("operator"),
                "column": alert.get("column_name"),
                "aggregation": alert.get("aggregation") or "first",
                "error": error,
                "evaluated_at": checked,
                "alert_url": f"/alerts/{alert_id}",
            },
        )
    return {"state": state, "value": value, "checked_at": checked, "error": error, "notified": bool(urls and send)}


def _compare(value: Any, operator: str, threshold: str) -> bool:
    try:
        left: Any = float(value)
        right: Any = float(threshold)
    except (TypeError, ValueError):
        left, right = str(value), str(threshold)
    return {
        ">": left > right, ">=": left >= right,
        "<": left < right, "<=": left <= right,
        "==": left == right, "!=": left != right,
    }.get(operator, False)


# --------------------------------------------------------------------- ticker


def _tick() -> None:
    now_dt = datetime.now(timezone.utc)

    for job in db.query("SELECT * FROM jobs WHERE paused = 0"):
        schedule = db.loads(job.get("schedule"), None)
        if bool(job.get("continuous")):
            if not db.query_one(
                "SELECT id FROM job_runs WHERE job_id = ? AND status IN ('RUNNING','QUEUED')", (job["id"],)
            ):
                threading.Thread(target=orchestrator.start_run, args=(job["id"], "continuous"), daemon=True).start()
            continue
        if not schedule:
            continue
        next_run = _parse(job.get("next_run_at"))
        if next_run is None:
            db.execute("UPDATE jobs SET next_run_at = ? WHERE id = ?", (compute_next_run(schedule), job["id"]))
            continue
        if next_run <= now_dt:
            db.execute("UPDATE jobs SET next_run_at = ? WHERE id = ?", (compute_next_run(schedule), job["id"]))
            threading.Thread(target=orchestrator.start_run, args=(job["id"], "scheduled"), daemon=True).start()

    try:
        orchestrator.drain_queue()
    except Exception:  # noqa: BLE001
        log.exception("queue drain failed")

    for pipeline in db.query("SELECT * FROM pipelines WHERE paused = 0"):
        schedule = db.loads(pipeline.get("schedule"), None)
        if not schedule:
            continue
        next_run = _parse(pipeline.get("next_run_at"))
        if next_run is None:
            db.execute("UPDATE pipelines SET next_run_at = ? WHERE id = ?", (compute_next_run(schedule), pipeline["id"]))
            continue
        if next_run <= now_dt:
            db.execute("UPDATE pipelines SET next_run_at = ? WHERE id = ?", (compute_next_run(schedule), pipeline["id"]))
            threading.Thread(target=pipelines.start_update, args=(pipeline["id"], "scheduled"), daemon=True).start()

    for alert in db.query("SELECT * FROM alerts WHERE paused = 0"):
        schedule = db.loads(alert.get("schedule"), None)
        if not schedule:
            continue
        last = _parse(alert.get("last_checked_at"))
        due = last is None or (compute_next_run(schedule, last) or "") <= _iso(now_dt)
        if due:
            threading.Thread(target=evaluate_alert, args=(alert["id"],), daemon=True).start()


def _loop() -> None:
    while not _stop.wait(_TICK_SECONDS):
        try:
            _tick()
        except Exception:  # noqa: BLE001 - the ticker must never die
            log.exception("scheduler tick failed")


def start() -> None:
    global _thread
    if _thread and _thread.is_alive():
        return
    _stop.clear()
    _thread = threading.Thread(target=_loop, name="scheduler", daemon=True)
    _thread.start()
    log.info("scheduler started")


def stop() -> None:
    _stop.set()
