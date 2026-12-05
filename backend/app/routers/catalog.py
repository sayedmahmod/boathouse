"""Catalog Explorer endpoints backed by Unity Catalog + Spark."""
from __future__ import annotations

import asyncio
import os
import re
import shutil
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from .. import db, governance, kernel, orchestrator, spark, uc
from ..config import settings

router = APIRouter(prefix="/catalog", tags=["catalog"])


def _uc_guard(exc: uc.UCError) -> HTTPException:
    return HTTPException(status_code=exc.status, detail=str(exc))


def _access(request: Request) -> governance.CatalogAccess | None:
    return getattr(request.state, "catalog_access", None)


def _quote(name: str) -> str:
    return "`" + name.replace("`", "``") + "`"


def _table_sql_name(request: Request, full_name: str) -> str:
    if _access(request) is not None:
        return ".".join(_quote(part) for part in governance.parse_path("table", full_name))
    return full_name


@router.get("/catalogs")
async def catalogs(request: Request) -> list[dict[str, Any]]:
    access = _access(request)
    try:
        rows = await uc.list_catalogs()
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    # Enrich with schema counts so the tree can show them without a second trip.
    async def enrich(cat: dict) -> dict:
        try:
            schemas = await uc.list_schemas(cat["name"])
        except uc.UCError:
            schemas = []
        if access is not None:
            schemas = [schema for schema in schemas if access.visible((cat["name"], schema["name"]))]
            cat = {key: value for key, value in cat.items() if key not in {"storage_root", "storage_location", "properties"}}
        return {**cat, "schema_count": len(schemas)}

    if access is not None:
        rows = [cat for cat in rows if access.visible((cat["name"],))]
    return list(await asyncio.gather(*(enrich(c) for c in rows)))


class CatalogIn(BaseModel):
    name: str
    comment: str = ""
    storage_root: str | None = None


@router.post("/catalogs")
async def create_catalog(body: CatalogIn) -> dict[str, Any]:
    try:
        created = await uc.create_catalog(body.name, body.comment, body.storage_root)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    # Make the new catalog usable from SQL right away (best effort: Spark may
    # be down, and the next session registers it anyway).
    try:
        session = await asyncio.to_thread(spark.get_session)
        await asyncio.to_thread(spark.register_catalogs, session, [body.name])
    except Exception:  # noqa: BLE001
        pass
    return created


@router.delete("/catalogs/{name}")
async def drop_catalog(name: str, force: bool = False) -> dict[str, Any]:
    try:
        await uc.delete_catalog(name, force)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    # Spark keeps a catalog plugin it has loaded for the whole session, so the
    # dropped catalog would linger in SHOW CATALOGS. Start a fresh session
    # when nothing is running on the current one; otherwise report it.
    session_reset = False
    stale = await asyncio.to_thread(spark.catalog_loaded, name)
    if stale and _workspace_idle():
        try:
            await asyncio.to_thread(spark.get_session, True)
            session_reset = True
        except spark.SparkUnavailable:
            pass
    return {"status": "deleted", "session_reset": session_reset, "session_stale": stale and not session_reset}


def _workspace_idle() -> bool:
    """True when no query, job run, pipeline update or notebook cell is running."""
    busy = db.query_one(
        "SELECT (SELECT COUNT(*) FROM query_history WHERE status = 'RUNNING')"
        " + (SELECT COUNT(*) FROM job_runs WHERE status IN ('RUNNING', 'QUEUED'))"
        " + (SELECT COUNT(*) FROM pipeline_updates WHERE status IN ('RUNNING', 'QUEUED')) AS n"
    )
    if busy and busy["n"]:
        return False
    with kernel._kernels_lock:
        return not any(k.busy for k in kernel._kernels.values())


@router.get("/catalogs/{catalog}/schemas")
async def schemas(catalog: str, request: Request) -> list[dict[str, Any]]:
    access = _access(request)
    try:
        rows = await uc.list_schemas(catalog)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc

    async def enrich(schema: dict) -> dict:
        try:
            if access is None:
                tables, volumes, functions = await asyncio.gather(
                    uc.list_tables(catalog, schema["name"]),
                    uc.list_volumes(catalog, schema["name"]),
                    uc.list_functions(catalog, schema["name"]),
                )
            else:
                tables = await uc.list_tables(catalog, schema["name"])
                tables = [t for t in tables if access.visible((catalog, schema["name"], t["name"]))]
                volumes, functions = [], []
                schema = {key: value for key, value in schema.items() if key not in {"storage_root", "storage_location", "properties"}}
        except uc.UCError:
            tables, volumes, functions = [], [], []
        return {
            **schema,
            "table_count": len(tables),
            "volume_count": len(volumes),
            "function_count": len(functions),
        }

    if access is not None:
        rows = [schema for schema in rows if access.visible((catalog, schema["name"]))]
    return list(await asyncio.gather(*(enrich(s) for s in rows)))


class SchemaIn(BaseModel):
    name: str
    comment: str = ""
    storage_root: str | None = None


@router.post("/catalogs/{catalog}/schemas")
async def create_schema(catalog: str, body: SchemaIn) -> dict[str, Any]:
    try:
        return await uc.create_schema(catalog, body.name, body.comment, body.storage_root or None)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc


@router.delete("/schemas/{full_name}")
async def drop_schema(full_name: str, force: bool = False) -> dict[str, str]:
    try:
        await uc.delete_schema(full_name, force)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    return {"status": "deleted"}


@router.get("/catalogs/{catalog}/schemas/{schema}/objects")
async def schema_objects(catalog: str, schema: str, request: Request) -> dict[str, Any]:
    """Everything inside a schema, in one round trip, for the schema page."""
    try:
        access = _access(request)
        if access is not None:
            tables = await uc.list_tables(catalog, schema)
            return {
                "tables": [_table_for_member(t, access, (catalog, schema, t["name"])) for t in tables if access.visible((catalog, schema, t["name"]))],
                "volumes": [], "functions": [], "models": [],
            }
        tables, volumes, functions, models = await asyncio.gather(
            uc.list_tables(catalog, schema),
            uc.list_volumes(catalog, schema),
            uc.list_functions(catalog, schema),
            uc.list_models(catalog, schema),
        )
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    return {"tables": tables, "volumes": volumes, "functions": functions, "models": models}


def _table_for_member(table: dict, access: governance.CatalogAccess, path: tuple[str, ...]) -> dict:
    return {**{key: value for key, value in table.items() if key not in {"storage_location", "properties", "view_definition"}},
            "can_select": access.covers(path, "select")}



def _columns_via_spark(full_name: str) -> list[dict[str, Any]]:
    """Read a table's schema from Spark.

    Unity Catalog OSS 0.4.x registers tables created through the Spark
    connector without column metadata, so `columns` comes back empty for
    everything this workspace creates. DESCRIBE gives us the real schema.
    """
    try:
        described = spark.run_sql(f"DESCRIBE TABLE {full_name}", limit=500)
    except Exception:
        return []

    names = [c["name"] for c in described.get("columns", [])]
    try:
        i_name = names.index("col_name")
        i_type = names.index("data_type")
    except ValueError:
        return []
    i_comment = names.index("comment") if "comment" in names else None

    out: list[dict[str, Any]] = []
    for position, row in enumerate(described.get("rows", [])):
        col_name = (row[i_name] or "").strip()
        # DESCRIBE appends a blank line then partition metadata; stop there.
        if not col_name or col_name.startswith("#"):
            break
        out.append(
            {
                "name": col_name,
                "type_text": row[i_type],
                "type_name": (row[i_type] or "").split("(")[0].upper(),
                "comment": row[i_comment] if i_comment is not None else None,
                "nullable": True,
                "position": position,
                "partition_index": None,
            }
        )
    return out


@router.get("/tables/{full_name}")
async def table_detail(full_name: str, request: Request) -> dict[str, Any]:
    try:
        table = await uc.get_table(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    if not table.get("columns"):
        table["columns"] = await asyncio.to_thread(_columns_via_spark, _table_sql_name(request, full_name))
    override = db.query_one("SELECT * FROM table_comments WHERE full_name = ?", (full_name,))
    if override:
        table["comment"] = override["comment"]
    access = _access(request)
    return table if access is None else _table_for_member(table, access, governance.parse_path("table", full_name))


@router.delete("/tables/{full_name}")
async def drop_table(full_name: str, purge: bool = False) -> dict[str, Any]:
    """Remove a table from Unity Catalog. Tables here are EXTERNAL, so their
    files stay; `purge=true` also deletes them when they live in the
    workspace's own warehouse directory (never anywhere else)."""
    local: str | None = None
    if purge:
        try:
            table = await uc.get_table(full_name)
        except uc.UCError as exc:
            raise _uc_guard(exc) from exc
        local = _warehouse_local_path(table.get("storage_location") or "")
        if local is None:
            raise HTTPException(
                400, "Only tables stored in the workspace warehouse directory can have their files deleted."
            )
    try:
        await uc.delete_table(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    purged = False
    if local and os.path.isdir(os.path.join(local, "_delta_log")):
        await asyncio.to_thread(shutil.rmtree, local, True)
        purged = True
    return {"status": "deleted", "files_deleted": purged}


def _warehouse_local_path(location: str) -> str | None:
    """Local directory of a table under the warehouse root, else None."""
    root = settings.pipeline_storage_root.rstrip("/") + "/"
    if not location.startswith(root):
        return None
    rel = location[len(root):].strip("/")
    parts = rel.split("/")
    if not rel or any(p in ("", ".", "..") for p in parts) or len(parts) not in (2, 3):
        return None
    base = os.path.realpath(settings.warehouse_dir)
    path = os.path.realpath(os.path.join(base, *parts))
    return path if path.startswith(base + os.sep) else None


class CommentIn(BaseModel):
    comment: str


@router.put("/tables/{full_name}/comment")
async def set_comment(full_name: str, body: CommentIn) -> dict[str, str]:
    db.execute(
        "INSERT INTO table_comments (full_name, comment, updated_at) VALUES (?,?,?)"
        " ON CONFLICT(full_name) DO UPDATE SET comment=excluded.comment, updated_at=excluded.updated_at",
        (full_name, body.comment, db.now()),
    )
    return {"status": "saved"}


def _run(sql: str, limit: int | None = None) -> dict[str, Any]:
    return spark.run_sql(sql, limit=limit)


@router.get("/tables/{full_name}/sample")
async def table_sample(full_name: str, request: Request, limit: int = Query(100, ge=1, le=1000)) -> dict[str, Any]:
    """Sample Data tab — a real SELECT against the table."""
    try:
        return await asyncio.to_thread(_run, f"SELECT * FROM {_table_sql_name(request, full_name)} LIMIT {limit}", limit)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=spark.error_message(exc)) from exc


@router.get("/tables/{full_name}/history")
async def table_history(full_name: str, limit: int = Query(50, ge=1, le=200)) -> dict[str, Any]:
    """Delta transaction log — powers the History tab and time travel."""
    try:
        return await asyncio.to_thread(_run, f"DESCRIBE HISTORY {full_name} LIMIT {limit}", limit)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=spark.error_message(exc)) from exc


@router.get("/tables/{full_name}/detail")
async def table_detail_spark(full_name: str) -> dict[str, Any]:
    """DESCRIBE DETAIL — size on disk, file count, partition columns."""
    try:
        return await asyncio.to_thread(_run, f"DESCRIBE DETAIL {full_name}", 1)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=spark.error_message(exc)) from exc


@router.get("/tables/{full_name}/profile")
async def table_profile(full_name: str, request: Request, limit: int = Query(20, ge=1, le=60)) -> dict[str, Any]:
    """Column statistics for the table insights panel."""
    try:
        table = await uc.get_table(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc

    sql_table = _table_sql_name(request, full_name)
    columns = table.get("columns") or await asyncio.to_thread(_columns_via_spark, sql_table)
    numeric_types = {"INT", "LONG", "SHORT", "BYTE", "FLOAT", "DOUBLE", "DECIMAL"}
    selected = columns[:limit]
    if not selected:
        return {"row_count": 0, "columns": []}

    parts = ["COUNT(*) AS __rows"]
    for i, col in enumerate(selected):
        name = _quote(col["name"])
        parts.append(f"COUNT({name}) AS c{i}_nonnull")
        parts.append(f"COUNT(DISTINCT {name}) AS c{i}_distinct")
        if (col.get("type_name") or "").upper() in numeric_types:
            parts.append(f"CAST(MIN({name}) AS DOUBLE) AS c{i}_min")
            parts.append(f"CAST(MAX({name}) AS DOUBLE) AS c{i}_max")
            parts.append(f"CAST(AVG({name}) AS DOUBLE) AS c{i}_avg")

    sql = f"SELECT {', '.join(parts)} FROM {sql_table}"
    try:
        result = await asyncio.to_thread(_run, sql, 1)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=spark.error_message(exc)) from exc

    names = [c["name"] for c in result["columns"]]
    values = result["rows"][0] if result["rows"] else []
    lookup = dict(zip(names, values))
    total = int(lookup.get("__rows") or 0)

    out = []
    for i, col in enumerate(selected):
        non_null = int(lookup.get(f"c{i}_nonnull") or 0)
        out.append(
            {
                "name": col["name"],
                "type": col.get("type_text") or col.get("type_name"),
                "comment": col.get("comment"),
                "nullable": col.get("nullable", True),
                "non_null": non_null,
                "null_count": max(0, total - non_null),
                "null_pct": round((total - non_null) / total * 100, 2) if total else 0.0,
                "distinct": int(lookup.get(f"c{i}_distinct") or 0),
                "min": lookup.get(f"c{i}_min"),
                "max": lookup.get(f"c{i}_max"),
                "avg": lookup.get(f"c{i}_avg"),
            }
        )
    return {"row_count": total, "columns": out}


@router.get("/volumes/{full_name}")
async def volume_detail(full_name: str) -> dict[str, Any]:
    try:
        return await uc.get_volume(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc


@router.get("/functions/{full_name}")
async def function_detail(full_name: str) -> dict[str, Any]:
    try:
        return await uc.get_function(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc


# ------------------------------------------------------------------- models

_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,254}$")


def _model_meta(full_name: str) -> tuple[bool, dict[str, str], dict[str, int]]:
    """Favorite flag, tags and aliases kept in the workspace DB (UC OSS has no API for them)."""
    meta = db.query_one("SELECT favorite, tags FROM model_meta WHERE full_name = ?", (full_name,))
    aliases = db.query("SELECT alias, version FROM model_aliases WHERE full_name = ? ORDER BY alias", (full_name,))
    return (
        bool(meta and meta["favorite"]),
        db.loads(meta["tags"], {}) if meta else {},
        {a["alias"]: a["version"] for a in aliases},
    )


def _model_out(model: dict, versions: list[dict]) -> dict[str, Any]:
    latest = max((v.get("version") or 0 for v in versions), default=None)
    favorite, tags, aliases = _model_meta(model.get("full_name", ""))
    for v in versions:
        v["aliases"] = sorted(a for a, n in aliases.items() if n == v.get("version"))
    full = model.get("full_name", "")
    latest_run: dict[int, dict[str, Any]] = {}
    for d in _deployments(full):
        latest_run.setdefault(d["version"], d)
    for v in versions:
        v["deployment"] = latest_run.get(v.get("version"))
    return {
        **model,
        "version_count": len(versions),
        "latest_version": latest,
        "favorite": favorite,
        "tags": tags,
        "aliases": aliases,
        "deployment_job": _deployment_job(full),
    }


def _drop_model_meta(full_name: str) -> None:
    db.execute("DELETE FROM model_meta WHERE full_name = ?", (full_name,))
    db.execute("DELETE FROM model_aliases WHERE full_name = ?", (full_name,))
    db.execute("DELETE FROM model_deployments WHERE full_name = ?", (full_name,))


# ------------------------------------------------------ deployment jobs
# A model can be connected to a job that takes the job
# parameters model_name and model_version. Registering a new version starts
# it; a version page can start it again. Runs are ordinary job runs.

_DEPLOY_PARAMS = ("model_name", "model_version")


def _deployment_job(full_name: str) -> dict[str, Any] | None:
    meta = db.query_one("SELECT deployment_job_id FROM model_meta WHERE full_name = ?", (full_name,))
    job_id = meta and meta.get("deployment_job_id")
    if not job_id:
        return None
    job = db.query_one("SELECT id, name FROM jobs WHERE id = ?", (job_id,))
    return job or {"id": job_id, "name": None, "missing": True}


def _deployments(full_name: str, version: int | None = None) -> list[dict[str, Any]]:
    sql = (
        "SELECT d.run_id, d.version, d.job_id, d.created_at, r.status, r.run_number, r.started_at, r.ended_at, "
        "r.task_runs, r.error FROM model_deployments d LEFT JOIN job_runs r ON r.id = d.run_id "
        "WHERE d.full_name = ?"
    )
    params: list[Any] = [full_name]
    if version is not None:
        sql += " AND d.version = ?"
        params.append(version)
    rows = db.query(sql + " ORDER BY d.created_at DESC", params)
    for row in rows:
        tasks = db.loads(row.pop("task_runs", None), [])
        row["tasks"] = [
            {"key": t.get("task_key") or t.get("key"), "status": t.get("status"), "ended_at": t.get("ended_at")}
            for t in tasks
        ]
    return rows


def _start_deployment(full_name: str, version: int) -> dict[str, Any]:
    job = _deployment_job(full_name)
    if not job or job.get("missing"):
        raise HTTPException(409, "This model has no deployment job. Connect one on the model page first.")
    run = orchestrator.start_run(
        job["id"], "model_version", {"model_name": full_name, "model_version": str(version)}, wait=False
    )
    if run is None:
        raise HTTPException(409, "The deployment job could not start: it has no tasks or is at its concurrent-run limit.")
    db.execute(
        "INSERT INTO model_deployments (run_id, full_name, version, job_id, created_at) VALUES (?,?,?,?,?)",
        (run["id"], full_name, version, job["id"], db.now()),
    )
    return run


def _ensure_meta_row(full_name: str) -> None:
    db.execute("INSERT OR IGNORE INTO model_meta (full_name) VALUES (?)", (full_name,))


@router.get("/models")
async def all_models() -> list[dict[str, Any]]:
    """Every registered model in every catalog and schema, newest first."""
    try:
        cats = await uc.list_catalogs()
        schema_lists = await asyncio.gather(*(uc.list_schemas(c["name"]) for c in cats))
        pairs = [(s["catalog_name"], s["name"]) for schemas_ in schema_lists for s in schemas_]
        model_lists = await asyncio.gather(*(uc.list_models(c, s) for c, s in pairs))
        models = [m for ms in model_lists for m in ms]
        version_lists = await asyncio.gather(*(uc.list_model_versions(m["full_name"]) for m in models))
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    out = [_model_out(m, v) for m, v in zip(models, version_lists)]
    out.sort(key=lambda m: m.get("updated_at") or m.get("created_at") or 0, reverse=True)
    return out


class ModelIn(BaseModel):
    catalog: str
    schema_name: str
    name: str
    comment: str = ""


@router.post("/models")
async def register_model(body: ModelIn) -> dict[str, Any]:
    for label, value in (("catalog", body.catalog), ("schema", body.schema_name), ("model", body.name)):
        if not _NAME.match(value):
            raise HTTPException(400, f"Invalid {label} name '{value}': use letters, digits and underscores.")
    try:
        schema = await uc.get_schema(f"{body.catalog}.{body.schema_name}")
    except uc.UCError as exc:
        if exc.status != 404:
            raise _uc_guard(exc) from exc
        schema = None
    try:
        if schema is None:
            # UC only registers models where a managed location exists, so a
            # schema created here gets one.
            root = f"{settings.model_storage_root.rstrip('/')}/{body.catalog}/{body.schema_name}"
            await uc.create_schema(body.catalog, body.schema_name, "Registered models", root)
        model = await uc.create_model(body.catalog, body.schema_name, body.name, body.comment)
    except uc.UCError as exc:
        if "managed location" in str(exc).lower():
            raise HTTPException(
                409,
                f"Schema {body.catalog}.{body.schema_name} has no managed location, which Unity Catalog needs "
                "for models. Register the model in a new schema (for example 'ml'): it is created with one.",
            ) from exc
        raise _uc_guard(exc) from exc
    return _model_out(model, [])


@router.get("/models/{full_name}")
async def model_detail(full_name: str) -> dict[str, Any]:
    try:
        model, versions = await asyncio.gather(uc.get_model(full_name), uc.list_model_versions(full_name))
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    versions.sort(key=lambda v: v.get("version") or 0, reverse=True)
    return {**_model_out(model, versions), "versions": versions, "deployments": _deployments(full_name)}


@router.delete("/models/{full_name}")
async def drop_model(full_name: str) -> dict[str, str]:
    try:
        await uc.delete_model(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    _drop_model_meta(full_name)
    return {"status": "deleted"}


class ModelUpdate(BaseModel):
    comment: str | None = None
    new_name: str | None = None
    favorite: bool | None = None
    tags: dict[str, str] | None = None


@router.patch("/models/{full_name}")
async def update_model(full_name: str, body: ModelUpdate) -> dict[str, Any]:
    """Edit a model's description or rename it (within its schema)."""
    if body.new_name is not None and not _NAME.match(body.new_name):
        raise HTTPException(400, f"Invalid model name '{body.new_name}': use letters, digits and underscores.")
    if body.tags is not None:
        for key in body.tags:
            if not key.strip() or len(key) > 255:
                raise HTTPException(400, "Tag keys must be 1-255 characters.")
    try:
        if body.comment is not None or body.new_name is not None:
            model = await uc.update_model(full_name, body.comment, body.new_name)
        else:
            model = await uc.get_model(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    if body.favorite is not None or body.tags is not None:
        favorite, tags, _ = _model_meta(full_name)
        db.execute(
            "INSERT INTO model_meta (full_name, favorite, tags) VALUES (?,?,?) "
            "ON CONFLICT(full_name) DO UPDATE SET favorite = excluded.favorite, tags = excluded.tags",
            (
                full_name,
                int(body.favorite if body.favorite is not None else favorite),
                db.dumps({k.strip(): v for k, v in body.tags.items()} if body.tags is not None else tags),
            ),
        )
    new_full = model.get("full_name") or full_name
    if new_full != full_name:
        db.execute("UPDATE model_meta SET full_name = ? WHERE full_name = ?", (new_full, full_name))
        db.execute("UPDATE model_aliases SET full_name = ? WHERE full_name = ?", (new_full, full_name))
        db.execute("UPDATE model_deployments SET full_name = ? WHERE full_name = ?", (new_full, full_name))
    favorite, tags, aliases = _model_meta(new_full)
    return {**model, "favorite": favorite, "tags": tags, "aliases": aliases, "deployment_job": _deployment_job(new_full)}


class DeploymentJobIn(BaseModel):
    job_id: str | None = None


@router.put("/models/{full_name}/deployment-job")
async def set_deployment_job(full_name: str, body: DeploymentJobIn) -> dict[str, Any]:
    """Connect (job_id) or disconnect (null) the model's deployment job."""
    try:
        await uc.get_model(full_name)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    if body.job_id:
        job = db.query_one("SELECT id, name, parameters, max_concurrent_runs FROM jobs WHERE id = ?", (body.job_id,))
        if not job:
            raise HTTPException(404, "Job not found")
        names = {p.get("name") for p in db.loads(job.get("parameters"), [])}
        missing = [p for p in _DEPLOY_PARAMS if p not in names]
        if missing:
            raise HTTPException(
                400,
                f"Job '{job['name']}' is not a valid deployment job: it needs the job parameters "
                f"model_name and model_version (missing: {', '.join(missing)}).",
            )
        if int(job.get("max_concurrent_runs") or 1) != 1:
            raise HTTPException(400, f"Job '{job['name']}' must allow at most 1 concurrent run to be a deployment job.")
    _ensure_meta_row(full_name)
    db.execute("UPDATE model_meta SET deployment_job_id = ? WHERE full_name = ?", (body.job_id or None, full_name))
    return {"deployment_job": _deployment_job(full_name)}


@router.post("/models/{full_name}/versions/{version}/deployment")
async def start_deployment(full_name: str, version: int) -> dict[str, Any]:
    """Start the deployment job for one version ("Start deployment job")."""
    try:
        await uc.get_model_version(full_name, version)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    run = _start_deployment(full_name, version)
    return {"run_id": run["id"], "status": run.get("status")}


_ALIAS = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,254}$")


class AliasIn(BaseModel):
    version: int


@router.put("/models/{full_name}/aliases/{alias}")
async def set_model_alias(full_name: str, alias: str, body: AliasIn) -> dict[str, Any]:
    """Point an alias (e.g. "champion") at a version, moving it if it already exists."""
    if not _ALIAS.match(alias) or re.fullmatch(r"[vV]\d+", alias) or alias.lower() == "latest":
        raise HTTPException(400, f"Invalid alias '{alias}': use letters, digits and underscores; 'latest' and v<number> are reserved.")
    try:
        await uc.get_model_version(full_name, body.version)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    db.execute(
        "INSERT INTO model_aliases (full_name, alias, version, created_at) VALUES (?,?,?,?) "
        "ON CONFLICT(full_name, alias) DO UPDATE SET version = excluded.version, created_at = excluded.created_at",
        (full_name, alias, body.version, db.now()),
    )
    return {"alias": alias, "version": body.version}


@router.delete("/models/{full_name}/aliases/{alias}")
async def delete_model_alias(full_name: str, alias: str) -> dict[str, str]:
    db.execute("DELETE FROM model_aliases WHERE full_name = ? AND alias = ?", (full_name, alias))
    return {"status": "deleted"}


@router.get("/models/{full_name}/versions/{version}")
async def model_version_detail(full_name: str, version: int) -> dict[str, Any]:
    try:
        out = await uc.get_model_version(full_name, version)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    _, _, aliases = _model_meta(full_name)
    return {
        **out,
        "aliases": sorted(a for a, n in aliases.items() if n == version),
        "deployment_job": _deployment_job(full_name),
        "deployments": _deployments(full_name, version),
    }


class ModelVersionUpdate(BaseModel):
    comment: str = ""


@router.patch("/models/{full_name}/versions/{version}")
async def update_model_version(full_name: str, version: int, body: ModelVersionUpdate) -> dict[str, Any]:
    try:
        return await uc.update_model_version(full_name, version, body.comment)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc


class ModelVersionIn(BaseModel):
    source: str
    run_id: str = ""
    comment: str = ""


@router.post("/models/{full_name}/versions")
async def add_model_version(full_name: str, body: ModelVersionIn) -> dict[str, Any]:
    parts = full_name.split(".")
    if len(parts) != 3:
        raise HTTPException(400, "Expected catalog.schema.model")
    if not body.source.strip():
        raise HTTPException(400, "A version needs the location of its artifacts (source).")
    try:
        created = await uc.create_model_version(*parts, body.source.strip(), body.run_id.strip(), body.comment)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    job = _deployment_job(full_name)
    if job and not job.get("missing") and created.get("version") is not None:
        # A connected deployment job runs for every new version.
        try:
            run = _start_deployment(full_name, int(created["version"]))
            created["deployment"] = {"run_id": run["id"], "status": run.get("status")}
        except HTTPException as exc:
            created["deployment_error"] = exc.detail
    return created


@router.delete("/models/{full_name}/versions/{version}")
async def drop_model_version(full_name: str, version: int) -> dict[str, str]:
    try:
        await uc.delete_model_version(full_name, version)
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    db.execute("DELETE FROM model_aliases WHERE full_name = ? AND version = ?", (full_name, version))
    db.execute("DELETE FROM model_deployments WHERE full_name = ? AND version = ?", (full_name, version))
    return {"status": "deleted"}


# ------------------------------------------------- tables on disk, not in UC


def _scan_warehouse(root: str) -> list[tuple[list[str], str]]:
    """Delta table directories under the warehouse: (path parts, spark path).

    `unity` tables live at <schema>/<table>, other catalogs at
    <catalog>/<schema>/<table> (see spark.table_location)."""
    found: list[tuple[list[str], str]] = []
    if not os.path.isdir(root):
        return found
    spark_root = settings.pipeline_storage_root.rstrip("/")
    for current, dirs, _files in os.walk(root):
        rel = os.path.relpath(current, root)
        parts = [] if rel == "." else rel.split(os.sep)
        if "_delta_log" in dirs and len(parts) in (2, 3):
            found.append((parts, f"{spark_root}/{'/'.join(parts)}"))
            dirs[:] = []  # a table's own sub-directories are partitions
            continue
        if len(parts) >= 3:
            dirs[:] = []
        dirs[:] = [d for d in dirs if not d.startswith((".", "_"))]
    return found


@router.get("/unregistered-tables")
async def unregistered_tables() -> dict[str, Any]:
    """Delta tables that exist in the warehouse directory but not in Unity
    Catalog, e.g. after the UC container was recreated without its data."""
    try:
        cats = await uc.list_catalogs()
        schema_lists = await asyncio.gather(*(uc.list_schemas(c["name"]) for c in cats))
        pairs = [(s["catalog_name"], s["name"]) for schemas_ in schema_lists for s in schemas_]
        table_lists = await asyncio.gather(*(uc.list_tables(c, s) for c, s in pairs))
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    known_names = {t["full_name"].lower() for ts in table_lists for t in ts if t.get("full_name")}
    known_paths = {(t.get("storage_location") or "").rstrip("/") for ts in table_lists for t in ts}
    catalogs = {c["name"] for c in cats}
    out = []
    for parts, location in await asyncio.to_thread(_scan_warehouse, settings.warehouse_dir):
        if len(parts) == 2:
            catalog, schema, table = "unity", parts[0], parts[1]
        else:
            catalog, schema, table = parts
            if catalog not in catalogs:
                continue
        if not all(_NAME.match(x) for x in (catalog, schema, table)):
            continue
        full = f"{catalog}.{schema}.{table}"
        if full.lower() in known_names or location in known_paths:
            continue
        out.append({"full_name": full, "location": location})
    return {"tables": sorted(out, key=lambda t: t["full_name"]), "directory": settings.warehouse_dir}


class RegisterIn(BaseModel):
    tables: list[dict[str, str]]


@router.post("/register-tables")
async def register_tables(body: RegisterIn) -> dict[str, Any]:
    """Create EXTERNAL table entries for Delta directories found on disk.
    The schema comes from the Delta log, so no data is read or rewritten."""
    results = []
    for item in body.tables:
        full, location = item.get("full_name", ""), item.get("location", "")
        parts = full.split(".")
        if len(parts) != 3 or not all(_NAME.match(p) for p in parts) or "'" in location:
            results.append({"full_name": full, "status": "FAILED", "error": "invalid name or location"})
            continue
        if not location.startswith(settings.pipeline_storage_root.rstrip("/") + "/"):
            results.append({"full_name": full, "status": "FAILED", "error": "location is outside the warehouse"})
            continue
        try:
            await asyncio.to_thread(spark.run_sql, f"CREATE SCHEMA IF NOT EXISTS {parts[0]}.{parts[1]}")
            await asyncio.to_thread(
                spark.run_sql, f"CREATE TABLE IF NOT EXISTS {full} USING DELTA LOCATION '{location}'"
            )
            results.append({"full_name": full, "status": "REGISTERED"})
        except Exception as exc:  # noqa: BLE001 - reported per table
            results.append({"full_name": full, "status": "FAILED", "error": spark.error_message(exc)})
    return {"results": results}


@router.get("/external-locations")
async def external_locations() -> dict[str, Any]:
    try:
        locations, credentials = await asyncio.gather(uc.list_external_locations(), uc.list_credentials())
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
    return {"external_locations": locations, "credentials": credentials, "storage_root": settings.warehouse_root}


@router.get("/tree")
async def tree(request: Request) -> list[dict[str, Any]]:
    """Flat catalog/schema listing used to hydrate the explorer sidebar."""
    try:
        cats = await uc.list_catalogs()
        access = _access(request)
        out = []
        for cat in cats:
            if access is not None and not access.visible((cat["name"],)):
                continue
            try:
                schemas_ = await uc.list_schemas(cat["name"])
            except uc.UCError:
                schemas_ = []
            out.append({"name": cat["name"], "comment": cat.get("comment"), "schemas": [
                s["name"] for s in schemas_ if access is None or access.visible((cat["name"], s["name"]))
            ]})
        return out
    except uc.UCError as exc:
        raise _uc_guard(exc) from exc
