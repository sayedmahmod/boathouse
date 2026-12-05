"""Alerts: a query plus a condition on one of its columns, evaluated on a schedule."""
from __future__ import annotations

import asyncio
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from .. import db, notifications, scheduler

router = APIRouter(prefix="/alerts", tags=["alerts"])

Aggregation = Literal["first", "sum", "avg", "min", "max", "count", "count_distinct"]
ThresholdType = Literal["static", "column"]
NotifyMode = Literal["once", "each"]
ResultState = Literal["error", "ok", "triggered"]
Operator = Literal[">", ">=", "<", "<=", "==", "!="]


class AlertIn(BaseModel):
    name: str
    description: str = ""
    sql: str
    column_name: str = ""
    operator: Operator = ">"
    threshold: str = "0"
    aggregation: Aggregation = "first"
    threshold_type: ThresholdType = "static"
    schedule: dict[str, Any] | None = None
    paused: bool = True
    notifications: list[str] = []
    notify_mode: NotifyMode = "once"
    notify_on_ok: bool = False
    empty_result_state: ResultState = "error"


def _hydrate(row: dict[str, Any]) -> dict[str, Any]:
    row["schedule"] = db.loads(row.get("schedule"), None)
    row["paused"] = bool(row.get("paused"))
    row["favorite"] = bool(row.get("favorite"))
    row["notify_on_ok"] = bool(row.get("notify_on_ok"))
    row["notifications"] = db.loads(row.get("notifications"), []) or []
    return row


@router.get("")
async def list_alerts() -> list[dict[str, Any]]:
    return [_hydrate(r) for r in db.query("SELECT * FROM alerts ORDER BY updated_at DESC")]


@router.post("")
async def create_alert(body: AlertIn) -> dict[str, Any]:
    if not body.name.strip():
        raise HTTPException(status_code=422, detail="Alert name is required")
    aid = db.new_id()
    ts = db.now()
    db.execute(
        "INSERT INTO alerts (id, name, description, sql, column_name, operator, threshold, aggregation, threshold_type,"
        " schedule, paused, notifications, notify_mode, notify_on_ok, empty_result_state, created_at, updated_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            aid, body.name.strip(), body.description, body.sql, body.column_name, body.operator, body.threshold,
            body.aggregation, body.threshold_type, db.dumps(body.schedule) if body.schedule else None,
            1 if body.paused else 0, db.dumps([u.strip() for u in body.notifications if u.strip()]),
            body.notify_mode, 1 if body.notify_on_ok else 0, body.empty_result_state, ts, ts,
        ),
    )
    return await get_alert(aid)


class ConditionTest(BaseModel):
    sql: str
    column_name: str = ""
    operator: Operator = ">"
    threshold: str = "0"
    aggregation: Aggregation = "first"
    threshold_type: ThresholdType = "static"
    empty_result_state: ResultState = "error"


@router.post("/test-condition")
async def test_condition(body: ConditionTest) -> dict[str, Any]:
    """Evaluate a condition against the current data without saving or notifying."""
    return await asyncio.to_thread(scheduler.condition_outcome, body.model_dump())


@router.get("/{aid}")
async def get_alert(aid: str) -> dict[str, Any]:
    row = db.query_one("SELECT * FROM alerts WHERE id = ?", (aid,))
    if not row:
        raise HTTPException(status_code=404, detail="Alert not found")
    return _hydrate(row)


class AlertPatch(BaseModel):
    name: str | None = None
    description: str | None = None
    sql: str | None = None
    column_name: str | None = None
    operator: Operator | None = None
    threshold: str | None = None
    aggregation: Aggregation | None = None
    threshold_type: ThresholdType | None = None
    schedule: dict[str, Any] | None = None
    # schedule=None is ambiguous with "not given"; this flag removes the schedule.
    clear_schedule: bool = False
    paused: bool | None = None
    favorite: bool | None = None
    notifications: list[str] | None = None
    notify_mode: NotifyMode | None = None
    notify_on_ok: bool | None = None
    empty_result_state: ResultState | None = None


@router.patch("/{aid}")
async def update_alert(aid: str, body: AlertPatch) -> dict[str, Any]:
    if not db.query_one("SELECT id FROM alerts WHERE id = ?", (aid,)):
        raise HTTPException(status_code=404, detail="Alert not found")
    if body.name is not None and not body.name.strip():
        raise HTTPException(status_code=422, detail="Alert name is required")
    fields, params = [], []
    for column, value in (
        ("name", body.name.strip() if body.name is not None else None), ("description", body.description),
        ("sql", body.sql), ("column_name", body.column_name), ("operator", body.operator),
        ("threshold", body.threshold), ("aggregation", body.aggregation), ("threshold_type", body.threshold_type),
        ("notify_mode", body.notify_mode), ("empty_result_state", body.empty_result_state),
    ):
        if value is not None:
            fields.append(f"{column} = ?"); params.append(value)
    if body.clear_schedule:
        fields.append("schedule = ?"); params.append(None)
    elif body.schedule is not None:
        fields.append("schedule = ?"); params.append(db.dumps(body.schedule))
    for column, flag in (("paused", body.paused), ("favorite", body.favorite), ("notify_on_ok", body.notify_on_ok)):
        if flag is not None:
            fields.append(f"{column} = ?"); params.append(1 if flag else 0)
    if body.notifications is not None:
        fields.append("notifications = ?"); params.append(db.dumps([u.strip() for u in body.notifications if u.strip()]))
    if body.favorite is None or len(fields) > 1:
        fields.append("updated_at = ?"); params.append(db.now())
    params.append(aid)
    db.execute(f"UPDATE alerts SET {', '.join(fields)} WHERE id = ?", params)
    return await get_alert(aid)


@router.post("/{aid}/clone")
async def clone_alert(aid: str) -> dict[str, Any]:
    src = await get_alert(aid)
    body = AlertIn(**{k: v for k, v in src.items() if k in AlertIn.model_fields})
    body.name = f"{src['name']} (clone)"
    body.paused = True
    return await create_alert(body)


@router.delete("/{aid}")
async def delete_alert(aid: str) -> dict[str, str]:
    db.execute("DELETE FROM alert_events WHERE alert_id = ?", (aid,))
    db.execute("DELETE FROM alerts WHERE id = ?", (aid,))
    return {"status": "deleted"}


@router.post("/{aid}/evaluate")
async def evaluate(aid: str) -> dict[str, Any]:
    if not db.query_one("SELECT id FROM alerts WHERE id = ?", (aid,)):
        raise HTTPException(status_code=404, detail="Alert not found")
    result = await asyncio.to_thread(scheduler.evaluate_alert, aid)
    return result or {}


@router.get("/{aid}/events")
async def events(aid: str, limit: int = Query(50, ge=1, le=200)) -> list[dict[str, Any]]:
    return db.query(
        "SELECT * FROM alert_events WHERE alert_id = ? ORDER BY checked_at DESC LIMIT ?", (aid, limit)
    )


@router.get("/{aid}/notifications")
async def notification_log(aid: str, limit: int = Query(50, ge=1, le=200)) -> list[dict[str, Any]]:
    return notifications.recent(limit, subject_id=aid)
