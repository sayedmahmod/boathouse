"""AI/BI-style dashboards: datasets (SQL) plus widgets that visualise them."""
from __future__ import annotations

import asyncio
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, field_validator, model_validator

from .. import db, queries
from ..dashboards import published_definition

router = APIRouter(prefix="/dashboards", tags=["dashboards"])


class DatasetIn(BaseModel):
    key: str
    name: str
    sql: str


class WidgetIn(BaseModel):
    id: str
    type: str = "table"          # table | bar | line | area | pie | counter | text
    title: str = ""
    dataset_key: str | None = None
    x: str | None = None
    y: list[str] = []
    group_by: str | None = None
    text: str = ""
    layout: dict[str, Any] = {}
    options: dict[str, Any] = {}


class DashboardDefinition(BaseModel):
    name: str
    description: str = ""
    datasets: list[DatasetIn] = []
    widgets: list[WidgetIn] = []

    @field_validator("name")
    @classmethod
    def nonempty_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Dashboard name cannot be empty")
        return value.strip()

    @model_validator(mode="after")
    def unique_keys(self) -> DashboardDefinition:
        if len({dataset.key for dataset in self.datasets}) != len(self.datasets):
            raise ValueError("Dataset keys must be unique")
        if len({widget.id for widget in self.widgets}) != len(self.widgets):
            raise ValueError("Widget IDs must be unique")
        return self


class DashboardIn(DashboardDefinition):
    folder_id: str | None = None
    draft_only: bool = False


def _hydrate(row: dict[str, Any], *, include_publication: bool = False) -> dict[str, Any]:
    if include_publication:
        row["published"] = published_definition(row)
    row["widgets"] = db.loads(row.get("widgets"), [])
    row["datasets"] = db.loads(row.get("datasets"), [])
    row["favorite"] = bool(row.get("favorite"))
    row["is_published"] = bool(row["is_published"])
    row.pop("publication")
    return row


@router.get("")
async def list_dashboards() -> list[dict[str, Any]]:
    return [_hydrate(r) for r in db.query("SELECT * FROM dashboards ORDER BY updated_at DESC")]


@router.post("")
async def create_dashboard(body: DashboardIn) -> dict[str, Any]:
    did = db.new_id()
    ts = db.now()
    db.execute(
        "INSERT INTO dashboards (id, name, description, folder_id, widgets, datasets, created_at, updated_at, is_published)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (did, body.name, body.description, body.folder_id,
         db.dumps([w.model_dump() for w in body.widgets]),
         db.dumps([d.model_dump() for d in body.datasets]), ts, ts, not body.draft_only),
    )
    return await get_dashboard(did)


@router.get("/{did}")
async def get_dashboard(did: str) -> dict[str, Any]:
    row = db.query_one("SELECT * FROM dashboards WHERE id = ?", (did,))
    if not row:
        raise HTTPException(status_code=404, detail="Dashboard not found")
    return _hydrate(row, include_publication=True)


class DashboardPatch(BaseModel):
    name: str | None = None
    description: str | None = None
    datasets: list[DatasetIn] | None = None
    widgets: list[WidgetIn] | None = None
    favorite: bool | None = None


@router.patch("/{did}")
async def update_dashboard(did: str, body: DashboardPatch) -> dict[str, Any]:
    if not db.query_one("SELECT id FROM dashboards WHERE id = ?", (did,)):
        raise HTTPException(status_code=404, detail="Dashboard not found")
    fields, params = [], []
    if body.name is not None:
        fields.append("name = ?"); params.append(body.name)
    if body.description is not None:
        fields.append("description = ?"); params.append(body.description)
    if body.datasets is not None:
        fields.append("datasets = ?"); params.append(db.dumps([d.model_dump() for d in body.datasets]))
    if body.widgets is not None:
        fields.append("widgets = ?"); params.append(db.dumps([w.model_dump() for w in body.widgets]))
    if fields:
        # A content PATCH has historically updated the live dashboard.
        fields.extend(("is_published = 1", "publication = NULL", "updated_at = ?"))
        params.append(db.now())
    if body.favorite is not None:
        fields.append("favorite = ?"); params.append(1 if body.favorite else 0)
    if fields:
        db.execute(f"UPDATE dashboards SET {', '.join(fields)} WHERE id = ?", (*params, did))
    return await get_dashboard(did)


def _save_definition(did: str, body: DashboardDefinition, *, publish: bool) -> None:
    # Snapshot the previous live definition on the first draft save. A publish
    # promotes the submitted definition and removes any previous snapshot.
    db.execute(
        """UPDATE dashboards
           SET publication = CASE
                 WHEN ? THEN NULL
                 WHEN is_published AND publication IS NULL THEN
                   json_object('name', name, 'description', description,
                               'datasets', json(datasets), 'widgets', json(widgets))
                 ELSE publication END,
               is_published = is_published OR ?,
               name = ?, description = ?, datasets = ?, widgets = ?, updated_at = ?
           WHERE id = ?""",
        (
            publish, publish, body.name, body.description,
            db.dumps([d.model_dump() for d in body.datasets]),
            db.dumps([w.model_dump() for w in body.widgets]), db.now(), did,
        ),
    )


@router.put("/{did}/draft")
async def save_draft(did: str, body: DashboardDefinition) -> dict[str, Any]:
    _save_definition(did, body, publish=False)
    return await get_dashboard(did)


@router.post("/{did}/publish")
async def publish_dashboard(did: str, body: DashboardDefinition) -> dict[str, Any]:
    _save_definition(did, body, publish=True)
    return await get_dashboard(did)


@router.delete("/{did}")
async def delete_dashboard(did: str) -> dict[str, str]:
    db.execute("DELETE FROM dashboards WHERE id = ?", (did,))
    return {"status": "deleted"}


@router.post("/{did}/refresh")
async def refresh(did: str, version: Literal["published", "draft"] = "published") -> dict[str, Any]:
    """Execute datasets from the requested saved version."""
    dashboard = await get_dashboard(did)
    definition = dashboard if version == "draft" else dashboard["published"]
    if definition is None:
        raise HTTPException(status_code=409, detail="Publish this dashboard before refreshing its published datasets")
    datasets = definition["datasets"]

    def run_all() -> dict[str, Any]:
        out: dict[str, Any] = {}
        for dataset in datasets:
            if not dataset["sql"].strip():
                continue
            outcome = queries.run_blocking(dataset["sql"], source="dashboard", source_id=did)
            out[dataset["key"]] = {
                "status": outcome["status"],
                "columns": outcome.get("columns", []),
                "rows": outcome.get("rows", []),
                "row_count": outcome.get("row_count", 0),
                "error": outcome.get("error"),
                "duration_ms": outcome.get("duration_ms"),
            }
        return out

    return {"refreshed_at": db.now(), "data": await asyncio.to_thread(run_all)}
