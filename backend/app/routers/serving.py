"""Serving endpoints: create, configure, start/stop, query."""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .. import db, serving, uc
from ..config import settings

router = APIRouter(prefix="/serving-endpoints", tags=["serving"])

_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$")


class ServedEntityIn(BaseModel):
    entity_name: str
    entity_version: int
    traffic_percentage: int = 100
    name: str | None = None


class EndpointIn(BaseModel):
    name: str
    description: str = ""
    tags: dict[str, str] = Field(default_factory=dict)
    served_entities: list[ServedEntityIn]


class ConfigIn(BaseModel):
    served_entities: list[ServedEntityIn]


class EndpointPatch(BaseModel):
    description: str | None = None
    tags: dict[str, str] | None = None


def _out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": row["name"],
        "description": row["description"],
        "tags": db.loads(row["tags"], {}),
        "served_entities": db.loads(row["entities"], []),
        "state": row["state"],
        "state_message": row["state_message"],
        "created_by": row["created_by"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "task": "Custom model",
        "invocation_path": f"/api/serving-endpoints/{row['name']}/invocations",
    }


def _get(name: str) -> dict[str, Any]:
    row = db.query_one("SELECT * FROM serving_endpoints WHERE name = ?", (name,))
    if not row:
        raise HTTPException(404, f"Serving endpoint '{name}' does not exist.")
    return row


async def _entities(items: list[ServedEntityIn]) -> list[dict[str, Any]]:
    if not items:
        raise HTTPException(400, "Add at least one served entity.")
    if sum(i.traffic_percentage for i in items) != 100:
        raise HTTPException(400, "Traffic percentages of the served entities must add up to 100.")
    out, seen = [], set()
    for item in items:
        key = (item.entity_name, item.entity_version)
        if key in seen:
            raise HTTPException(400, f"{item.entity_name} version {item.entity_version} is listed twice.")
        seen.add(key)
        try:
            version = await uc.get_model_version(item.entity_name, item.entity_version)
        except uc.UCError as exc:
            raise HTTPException(400, f"{item.entity_name} version {item.entity_version}: {exc}") from exc
        short = item.entity_name.split(".")[-1]
        out.append({
            "entity_name": item.entity_name,
            "entity_version": item.entity_version,
            "traffic_percentage": item.traffic_percentage,
            "name": item.name or f"{short}-{item.entity_version}",
            "source": version.get("source") or "",
        })
    return out


@router.get("")
async def list_endpoints() -> list[dict[str, Any]]:
    return [_out(r) for r in db.query("SELECT * FROM serving_endpoints ORDER BY updated_at DESC")]


@router.post("")
async def create_endpoint(body: EndpointIn) -> dict[str, Any]:
    if not _NAME.match(body.name):
        raise HTTPException(400, "Endpoint names use letters, digits, '-' and '_' (max 63 characters).")
    if db.query_one("SELECT name FROM serving_endpoints WHERE name = ?", (body.name,)):
        raise HTTPException(409, f"A serving endpoint named '{body.name}' already exists.")
    entities = await _entities(body.served_entities)
    now = db.now()
    db.execute(
        "INSERT INTO serving_endpoints (name, description, tags, entities, state, created_by, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?)",
        (body.name, body.description, db.dumps(body.tags), db.dumps(entities), "NOT_READY", settings.workspace_user, now, now),
    )
    serving.record_event(body.name, "CREATED", f"Endpoint created by {settings.workspace_user}.")
    serving.start_loading(body.name, entities)
    return _out(_get(body.name))


@router.get("/{name}")
async def get_endpoint(name: str) -> dict[str, Any]:
    return _out(_get(name))


@router.patch("/{name}")
async def update_endpoint(name: str, body: EndpointPatch) -> dict[str, Any]:
    row = _get(name)
    db.execute(
        "UPDATE serving_endpoints SET description = ?, tags = ?, updated_at = ? WHERE name = ?",
        (
            body.description if body.description is not None else row["description"],
            db.dumps(body.tags) if body.tags is not None else row["tags"],
            db.now(),
            name,
        ),
    )
    return _out(_get(name))


@router.put("/{name}/config")
async def update_config(name: str, body: ConfigIn) -> dict[str, Any]:
    _get(name)
    entities = await _entities(body.served_entities)
    db.execute("UPDATE serving_endpoints SET entities = ?, updated_at = ? WHERE name = ?", (db.dumps(entities), db.now(), name))
    summary = ", ".join(f"{e['entity_name']} v{e['entity_version']} ({e['traffic_percentage']}%)" for e in entities)
    serving.record_event(name, "CONFIG_UPDATED", f"Served entities changed to {summary}.")
    serving.unload(name)
    serving.start_loading(name, entities)
    return _out(_get(name))


@router.post("/{name}/stop")
async def stop_endpoint(name: str) -> dict[str, Any]:
    _get(name)
    serving.unload(name)
    db.execute("UPDATE serving_endpoints SET state = 'STOPPED', state_message = '', updated_at = ? WHERE name = ?", (db.now(), name))
    serving.record_event(name, "STOPPED", "Endpoint stopped; served models were unloaded.")
    return _out(_get(name))


@router.post("/{name}/start")
async def start_endpoint(name: str) -> dict[str, Any]:
    row = _get(name)
    serving.record_event(name, "STARTED", "Endpoint started.")
    serving.start_loading(name, db.loads(row["entities"], []))
    return _out(_get(name))


@router.delete("/{name}")
async def delete_endpoint(name: str) -> dict[str, str]:
    _get(name)
    serving.unload(name)
    db.execute("DELETE FROM serving_endpoints WHERE name = ?", (name,))
    db.execute("DELETE FROM serving_events WHERE endpoint = ?", (name,))
    db.execute("DELETE FROM serving_requests WHERE endpoint = ?", (name,))
    return {"status": "deleted"}


@router.get("/{name}/events")
async def endpoint_events(name: str, limit: int = Query(200, ge=1, le=1000)) -> list[dict[str, Any]]:
    _get(name)
    return serving.events(name, limit)


@router.get("/{name}/metrics")
async def endpoint_metrics(name: str, minutes: int = Query(60, ge=5, le=7 * 24 * 60)) -> dict[str, Any]:
    _get(name)
    return serving.metrics(name, minutes)


@router.get("/{name}/example")
def input_example(name: str) -> dict[str, Any]:
    """The first served model's serving_input_example.json, to prefill the Query dialog."""
    import json
    import os

    entities = db.loads(_get(name)["entities"], [])
    for entity in entities:
        try:
            model_dir = serving.resolve_model_dir(entity.get("source", ""))
        except serving.ServingError:
            continue
        path = os.path.join(model_dir, "serving_input_example.json")
        if os.path.isfile(path):
            with open(path, encoding="utf-8") as fh:
                return {"example": json.load(fh)}
    return {"example": None}


@router.post("/{name}/invocations")
def invocations(name: str, body: dict[str, Any]) -> Any:
    try:
        result = serving.invoke(name, body)
    except serving.ServingError as exc:
        return JSONResponse(status_code=exc.status, content={"error_code": "BAD_REQUEST" if exc.status == 400 else "SERVING_ERROR", "message": str(exc)})
    # The body holds only the predictions; the served entity is a header.
    served = result.pop("served_entity", "")
    return JSONResponse(content=result, headers={"served-model-name": served})
