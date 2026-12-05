"""Workspace tree, global search, recents and favourites."""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from .. import db, uc

router = APIRouter(prefix="/workspace", tags=["workspace"])

_KINDS = (
    ("notebooks", "notebook", "/notebooks/{id}"),
    ("saved_queries", "query", "/sql-editor?query={id}"),
    ("dashboards", "dashboard", "/dashboards/{id}"),
)


class FolderIn(BaseModel):
    name: str
    parent_id: str | None = None


class FolderPatch(BaseModel):
    name: str | None = None
    parent_id: str | None = None
    move_to_root: bool = False


class ObjectPatch(BaseModel):
    favorite: bool | None = None
    folder_id: str | None = None
    # folder_id=None is ambiguous with "not given"; this flag moves to the root.
    move_to_root: bool = False


_TABLE_FOR = {kind: table for table, kind, _ in _KINDS}


def _folder_or_404(fid: str) -> dict[str, Any]:
    row = db.query_one("SELECT * FROM folders WHERE id = ?", (fid,))
    if not row:
        raise HTTPException(status_code=404, detail="Folder not found")
    return row


def _descendants(fid: str) -> set[str]:
    """The folder and every folder nested under it."""
    found = {fid}
    frontier = [fid]
    while frontier:
        children = db.query(
            f"SELECT id FROM folders WHERE parent_id IN ({','.join('?' for _ in frontier)})", frontier
        )
        frontier = [c["id"] for c in children if c["id"] not in found]
        found.update(frontier)
    return found


@router.get("/folders")
async def folders() -> list[dict[str, Any]]:
    rows = db.query("SELECT * FROM folders ORDER BY name COLLATE NOCASE")
    counts: dict[str, int] = {}
    for table, _, _ in _KINDS:
        for row in db.query(f"SELECT folder_id, COUNT(*) AS n FROM {table} WHERE folder_id IS NOT NULL GROUP BY folder_id"):
            counts[row["folder_id"]] = counts.get(row["folder_id"], 0) + row["n"]
    for row in rows:
        row["object_count"] = counts.get(row["id"], 0)
    return rows


@router.post("/folders")
async def create_folder(body: FolderIn) -> dict[str, Any]:
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Folder name is required")
    if body.parent_id:
        _folder_or_404(body.parent_id)
    fid = db.new_id()
    db.execute(
        "INSERT INTO folders (id, name, parent_id, created_at) VALUES (?,?,?,?)",
        (fid, name, body.parent_id, db.now()),
    )
    return db.query_one("SELECT * FROM folders WHERE id = ?", (fid,)) or {}


@router.patch("/folders/{fid}")
async def update_folder(fid: str, body: FolderPatch) -> dict[str, Any]:
    _folder_or_404(fid)
    if body.name is not None:
        if not body.name.strip():
            raise HTTPException(status_code=422, detail="Folder name is required")
        db.execute("UPDATE folders SET name = ? WHERE id = ?", (body.name.strip(), fid))
    if body.move_to_root:
        db.execute("UPDATE folders SET parent_id = NULL WHERE id = ?", (fid,))
    elif body.parent_id is not None:
        _folder_or_404(body.parent_id)
        if body.parent_id in _descendants(fid):
            raise HTTPException(status_code=422, detail="A folder cannot be moved into itself")
        db.execute("UPDATE folders SET parent_id = ? WHERE id = ?", (body.parent_id, fid))
    return _folder_or_404(fid)


@router.delete("/folders/{fid}")
async def delete_folder(fid: str) -> dict[str, str]:
    """Delete a folder. Its objects and sub-folders move up to its parent, so
    deleting a folder never deletes notebooks, queries or dashboards."""
    folder = _folder_or_404(fid)
    parent = folder.get("parent_id")
    for table, _, _ in _KINDS:
        db.execute(f"UPDATE {table} SET folder_id = ? WHERE folder_id = ?", (parent, fid))
    db.execute("UPDATE folders SET parent_id = ? WHERE parent_id = ?", (parent, fid))
    db.execute("DELETE FROM folders WHERE id = ?", (fid,))
    return {"status": "deleted"}


def _object_rows(where: str = "", params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for table, kind, href in _KINDS:
        rows = db.query(f"SELECT * FROM {table} {where} ORDER BY updated_at DESC", params)
        for row in rows:
            out.append(
                {
                    "id": row["id"],
                    "name": row["name"],
                    "kind": kind,
                    "href": href.format(id=row["id"]),
                    "updated_at": row.get("updated_at"),
                    "created_at": row.get("created_at"),
                    "favorite": bool(row.get("favorite")),
                    "folder_id": row.get("folder_id"),
                }
            )
    out.sort(key=lambda o: o.get("updated_at") or "", reverse=True)
    return out


@router.get("/objects")
async def objects(folder_id: str | None = None, all: bool = False) -> list[dict[str, Any]]:  # noqa: A002
    """Workspace objects: one folder's contents (the root when no folder is
    given), or every object in every folder with ``all=true``."""
    if all:
        return _object_rows()
    if folder_id is None:
        return _object_rows("WHERE folder_id IS NULL")
    return _object_rows("WHERE folder_id = ?", (folder_id,))


@router.patch("/objects/{kind}/{oid}")
async def update_object(kind: str, oid: str, body: ObjectPatch) -> dict[str, str]:
    """Favourite or move a notebook, saved query or dashboard."""
    table = _TABLE_FOR.get(kind)
    if not table:
        raise HTTPException(status_code=404, detail=f"Unknown workspace object kind: {kind}")
    if not db.query_one(f"SELECT id FROM {table} WHERE id = ?", (oid,)):
        raise HTTPException(status_code=404, detail="Object not found")
    if body.favorite is not None:
        db.execute(f"UPDATE {table} SET favorite = ? WHERE id = ?", (1 if body.favorite else 0, oid))
    if body.move_to_root:
        db.execute(f"UPDATE {table} SET folder_id = NULL WHERE id = ?", (oid,))
    elif body.folder_id is not None:
        _folder_or_404(body.folder_id)
        db.execute(f"UPDATE {table} SET folder_id = ? WHERE id = ?", (body.folder_id, oid))
    return {"status": "updated"}


@router.get("/favorites")
async def favorites() -> list[dict[str, Any]]:
    return _object_rows("WHERE favorite = 1")


class RecentIn(BaseModel):
    kind: str
    object_id: str
    name: str
    href: str


@router.post("/recents")
async def track_recent(body: RecentIn) -> dict[str, str]:
    db.execute("DELETE FROM recents WHERE kind = ? AND object_id = ?", (body.kind, body.object_id))
    db.execute(
        "INSERT INTO recents (id, kind, object_id, name, href, visited_at) VALUES (?,?,?,?,?,?)",
        (db.new_id(), body.kind, body.object_id, body.name, body.href, db.now()),
    )
    db.execute(
        "DELETE FROM recents WHERE id NOT IN (SELECT id FROM recents ORDER BY visited_at DESC LIMIT 50)"
    )
    db.execute(
        "INSERT INTO object_views (kind, object_id, views, last_viewed) VALUES (?,?,1,?)"
        " ON CONFLICT(kind, object_id) DO UPDATE SET views = views + 1, last_viewed = excluded.last_viewed",
        (body.kind, body.object_id, db.now()),
    )
    return {"status": "ok"}


@router.get("/views")
async def object_views(kind: str) -> dict[str, int]:
    """Views per object of one kind, for the "Popular" filter of listing pages."""
    table = _RECENT_TABLES.get(kind)
    join = f"JOIN {table} AS o ON o.id = v.object_id" if table else ""
    rows = db.query(f"SELECT v.object_id, v.views FROM object_views AS v {join} WHERE v.kind = ?", (kind,))
    return {r["object_id"]: r["views"] for r in rows}


# Workspace objects whose recents entries must follow deletes and renames.
_RECENT_TABLES = {
    "notebook": "notebooks", "query": "saved_queries", "dashboard": "dashboards",
    "job": "jobs", "pipeline": "pipelines", "alert": "alerts",
}


async def _uc_missing(row: dict[str, Any]) -> bool:
    """True when a recent table or model no longer exists in Unity Catalog."""
    getter = {"table": uc.get_table, "model": uc.get_model}.get(row["kind"])
    if not getter:
        return False
    try:
        await getter(row["name"])
    except uc.UCError as exc:
        return exc.status == 404
    except Exception:  # noqa: BLE001 - an unreachable catalog must not hide recents
        return False
    return False


@router.get("/recents")
async def recents(limit: int = Query(20, ge=1, le=50)) -> list[dict[str, Any]]:
    rows = db.query("SELECT * FROM recents ORDER BY visited_at DESC")
    uc_rows = [r for r in rows if r["kind"] in ("table", "model")]
    missing = await asyncio.gather(*(_uc_missing(r) for r in uc_rows))
    for row, gone in zip(uc_rows, missing):
        if gone:
            db.execute("DELETE FROM recents WHERE id = ?", (row["id"],))
            row["_gone"] = True
    out: list[dict[str, Any]] = []
    for row in rows:
        if row.pop("_gone", False):
            continue
        table = _RECENT_TABLES.get(row["kind"])
        if table:
            current = db.query_one(f"SELECT name FROM {table} WHERE id = ?", (row["object_id"],))
            if not current:
                # The object was deleted since it was opened; drop the stale entry.
                db.execute("DELETE FROM recents WHERE id = ?", (row["id"],))
                continue
            row["name"] = current["name"]
        out.append(row)
        if len(out) >= limit:
            break
    return out


@router.get("/search")
async def search(q: str = Query(..., min_length=1), limit: int = Query(30, ge=1, le=100)) -> list[dict[str, Any]]:
    """Global search across workspace objects and Unity Catalog assets."""
    needle = f"%{q.lower()}%"
    results: list[dict[str, Any]] = []

    for table, kind, href in _KINDS:
        for row in db.query(
            f"SELECT id, name FROM {table} WHERE LOWER(name) LIKE ? LIMIT ?", (needle, limit)
        ):
            results.append(
                {"kind": kind, "name": row["name"], "id": row["id"], "href": href.format(id=row["id"]), "subtitle": kind.title()}
            )

    for row in db.query("SELECT id, name FROM jobs WHERE LOWER(name) LIKE ? LIMIT ?", (needle, limit)):
        results.append({"kind": "job", "name": row["name"], "id": row["id"], "href": f"/jobs/{row['id']}", "subtitle": "Job"})
    for row in db.query("SELECT id, name FROM pipelines WHERE LOWER(name) LIKE ? LIMIT ?", (needle, limit)):
        results.append({"kind": "pipeline", "name": row["name"], "id": row["id"], "href": f"/pipelines/{row['id']}", "subtitle": "Pipeline"})
    for row in db.query("SELECT id, name FROM alerts WHERE LOWER(name) LIKE ? LIMIT ?", (needle, limit)):
        results.append({"kind": "alert", "name": row["name"], "id": row["id"], "href": f"/alerts/{row['id']}", "subtitle": "Alert"})

    # Catalog assets: catalogs, schemas and tables whose name contains the query.
    try:
        catalogs = await uc.list_catalogs()
        for cat in catalogs:
            if q.lower() in cat["name"].lower():
                results.append({"kind": "catalog", "name": cat["name"], "id": cat["name"], "href": f"/catalog/{cat['name']}", "subtitle": "Catalog"})
            try:
                schemas = await uc.list_schemas(cat["name"])
            except uc.UCError:
                continue
            for sch in schemas:
                full_schema = f"{cat['name']}.{sch['name']}"
                if q.lower() in sch["name"].lower():
                    results.append({"kind": "schema", "name": full_schema, "id": full_schema, "href": f"/catalog/{cat['name']}/{sch['name']}", "subtitle": "Schema"})
                try:
                    tables = await uc.list_tables(cat["name"], sch["name"])
                except uc.UCError:
                    continue
                for tbl in tables:
                    if q.lower() in tbl["name"].lower():
                        full = f"{full_schema}.{tbl['name']}"
                        results.append(
                            {"kind": "table", "name": full, "id": full, "href": f"/catalog/{cat['name']}/{sch['name']}/{tbl['name']}", "subtitle": f"{tbl.get('table_type', 'TABLE')} · {tbl.get('data_source_format', '')}".strip(" ·")}
                        )
    except uc.UCError:
        pass

    return results[:limit]


@router.get("/summary")
async def summary() -> dict[str, Any]:
    """Counters for the home page."""
    def count(table: str) -> int:
        row = db.query_one(f"SELECT COUNT(*) AS n FROM {table}")
        return int((row or {}).get("n") or 0)

    catalog_stats = {"catalogs": 0, "schemas": 0, "tables": 0}
    try:
        catalogs = await uc.list_catalogs()
        catalog_stats["catalogs"] = len(catalogs)
        for cat in catalogs:
            schemas = await uc.list_schemas(cat["name"])
            catalog_stats["schemas"] += len(schemas)
            for sch in schemas:
                catalog_stats["tables"] += len(await uc.list_tables(cat["name"], sch["name"]))
    except uc.UCError:
        pass

    return {
        "catalog": catalog_stats,
        "notebooks": count("notebooks"),
        "queries": count("saved_queries"),
        "dashboards": count("dashboards"),
        "jobs": count("jobs"),
        "pipelines": count("pipelines"),
        "alerts": count("alerts"),
        "runs_today": int((db.query_one(
            "SELECT COUNT(*) AS n FROM job_runs WHERE started_at >= date('now')"
        ) or {}).get("n") or 0),
        "queries_today": int((db.query_one(
            "SELECT COUNT(*) AS n FROM query_history WHERE started_at >= date('now')"
        ) or {}).get("n") or 0),
    }
