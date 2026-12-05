"""Notebooks: ordered cells executed against Spark Connect."""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .. import db, kernel, queries, spark

router = APIRouter(prefix="/notebooks", tags=["notebooks"])


class CellIn(BaseModel):
    id: str
    language: str = "sql"        # sql | python | markdown
    source: str = ""
    # Display state stored with the notebook cell.
    title: str = ""
    collapsed: bool = False
    hide_code: bool = False
    hide_result: bool = False


class NotebookIn(BaseModel):
    name: str
    cells: list[CellIn] = []
    default_language: str = "sql"
    folder_id: str | None = None


def _hydrate(row: dict[str, Any]) -> dict[str, Any]:
    row["cells"] = db.loads(row.get("cells"), [])
    row["favorite"] = bool(row.get("favorite"))
    return row


@router.get("")
async def list_notebooks() -> list[dict[str, Any]]:
    return [_hydrate(r) for r in db.query("SELECT * FROM notebooks ORDER BY updated_at DESC")]


@router.post("")
async def create_notebook(body: NotebookIn) -> dict[str, Any]:
    nid = db.new_id()
    ts = db.now()
    db.execute(
        "INSERT INTO notebooks (id, name, folder_id, cells, default_language, created_at, updated_at)"
        " VALUES (?,?,?,?,?,?,?)",
        (nid, body.name, body.folder_id, db.dumps([c.model_dump() for c in body.cells]),
         body.default_language, ts, ts),
    )
    return await get_notebook(nid)


@router.get("/{nid}")
async def get_notebook(nid: str) -> dict[str, Any]:
    row = db.query_one("SELECT * FROM notebooks WHERE id = ?", (nid,))
    if not row:
        raise HTTPException(status_code=404, detail="Notebook not found")
    return _hydrate(row)


class NotebookPatch(BaseModel):
    name: str | None = None
    cells: list[CellIn] | None = None
    default_language: str | None = None
    favorite: bool | None = None


@router.patch("/{nid}")
async def update_notebook(nid: str, body: NotebookPatch) -> dict[str, Any]:
    if not db.query_one("SELECT id FROM notebooks WHERE id = ?", (nid,)):
        raise HTTPException(status_code=404, detail="Notebook not found")
    fields, params = [], []
    if body.name is not None:
        fields.append("name = ?"); params.append(body.name)
    if body.cells is not None:
        fields.append("cells = ?"); params.append(db.dumps([c.model_dump() for c in body.cells]))
    if body.default_language is not None:
        fields.append("default_language = ?"); params.append(body.default_language)
    if body.favorite is not None:
        fields.append("favorite = ?"); params.append(1 if body.favorite else 0)
    fields.append("updated_at = ?"); params.append(db.now())
    params.append(nid)
    db.execute(f"UPDATE notebooks SET {', '.join(fields)} WHERE id = ?", params)
    return await get_notebook(nid)


@router.delete("/{nid}")
async def delete_notebook(nid: str) -> dict[str, str]:
    db.execute("DELETE FROM notebooks WHERE id = ?", (nid,))
    db.execute("DELETE FROM notebook_outputs WHERE notebook_id = ?", (nid,))
    kernel.restart(f"notebook:{nid}")
    return {"status": "deleted"}


class RunCellIn(BaseModel):
    source: str
    language: str = "sql"


class RunAllIn(BaseModel):
    # The editor's current cells. Without them the saved version runs, which
    # would silently ignore unsaved edits.
    cells: list[CellIn] | None = None


# Rows of a cell result kept with the notebook so outputs survive a reload.
_STORED_ROWS = 200


def _store_output(nid: str, cell_id: str, result: dict[str, Any]) -> None:
    stored = dict(result)
    if len(stored.get("rows") or []) > _STORED_ROWS:
        stored["rows"] = stored["rows"][:_STORED_ROWS]
        stored["truncated"] = True
    stored.pop("displays", None)
    stored["ran_at"] = db.now()
    db.execute(
        "INSERT INTO notebook_outputs (notebook_id, cell_id, result, updated_at) VALUES (?,?,?,?)"
        " ON CONFLICT(notebook_id, cell_id) DO UPDATE SET result = excluded.result, updated_at = excluded.updated_at",
        (nid, cell_id, db.dumps(stored), stored["ran_at"]),
    )


def _run_sql_cell(nid: str, cell_id: str, source: str) -> dict[str, Any]:
    last: dict[str, Any] = {"status": "SKIPPED", "columns": [], "rows": [], "row_count": 0}
    kern = kernel.peek(f"notebook:{nid}")
    parameters = kern.widgets.getAll() if kern else None
    for stmt in spark.split_statements(source):
        last = queries.run_blocking(stmt, source="notebook", source_id=f"{nid}:{cell_id}", parameters=parameters)
        if last["status"] != "FINISHED":
            break
    return last


def _run_cell_sync(nid: str, cell_id: str, language: str, source: str) -> dict[str, Any]:
    if language == "markdown" or not source.strip():
        return {"status": "SKIPPED", "columns": [], "rows": [], "row_count": 0}
    if language == "python":
        result = queries.run_python(source, kernel_key=f"notebook:{nid}", source="notebook", source_id=f"{nid}:{cell_id}")
    else:
        result = _run_sql_cell(nid, cell_id, source)
    if result.get("status") != "SKIPPED":
        _store_output(nid, cell_id, result)
    return result


@router.post("/{nid}/cells/{cell_id}/run")
async def run_cell(nid: str, cell_id: str, body: RunCellIn) -> dict[str, Any]:
    await get_notebook(nid)
    return await asyncio.to_thread(_run_cell_sync, nid, cell_id, body.language, body.source)


@router.post("/{nid}/run")
async def run_all_cells(nid: str, body: RunAllIn | None = None) -> dict[str, Any]:
    notebook = await get_notebook(nid)
    cells = [c.model_dump() for c in body.cells] if body and body.cells is not None else notebook["cells"]

    def run_all() -> list[dict[str, Any]]:
        results = []
        for cell in cells:
            language = cell.get("language", "sql")
            if language == "markdown" or not cell.get("source", "").strip():
                continue
            outcome = _run_cell_sync(nid, cell["id"], language, cell["source"])
            results.append({"cell_id": cell["id"], **outcome})
            if outcome.get("status") in ("FAILED", "CANCELED", "TIMED_OUT"):
                break
        return results

    return {"results": await asyncio.to_thread(run_all)}


@router.get("/{nid}/outputs")
async def cell_outputs(nid: str) -> dict[str, Any]:
    rows = db.query("SELECT cell_id, result FROM notebook_outputs WHERE notebook_id = ?", (nid,))
    return {r["cell_id"]: db.loads(r["result"], {}) for r in rows}


@router.delete("/{nid}/outputs")
async def clear_outputs(nid: str) -> dict[str, str]:
    db.execute("DELETE FROM notebook_outputs WHERE notebook_id = ?", (nid,))
    return {"status": "cleared"}


@router.get("/{nid}/kernel")
async def kernel_info(nid: str) -> dict[str, Any]:
    kern = kernel.peek(f"notebook:{nid}")
    if kern is None:
        return {"key": f"notebook:{nid}", "status": "not started", "execution_count": 0, "variables": []}
    return kern.info()


@router.post("/{nid}/kernel/interrupt")
async def interrupt_kernel(nid: str) -> dict[str, Any]:
    kern = kernel.peek(f"notebook:{nid}")
    return {"interrupted": bool(kern and kern.interrupt())}


@router.post("/{nid}/kernel/restart")
async def restart_kernel(nid: str) -> dict[str, str]:
    kernel.restart(f"notebook:{nid}")
    return {"status": "restarted"}
