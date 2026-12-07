"""Boathouse API.

A thin gateway in front of the running lakehouse: Unity Catalog for metadata,
Spark Connect for execution, the Spark master/driver UIs for cluster state,
and a local SQLite database for workspace objects the lakehouse itself does
not model (saved queries, dashboards, jobs, alerts, notebooks).
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import api_scopes, compute_connections, compute_monitor, db, governance, scheduler, serving as serving_runtime, spark
from .config import settings
from .routers import (
    ai, alerts, automation, catalog, compute, dashboards, governance as governance_routes, guardrails, ingestion, integrations, jobs, lineage, notebooks, pipelines,
    serving, sql, streaming, workspace,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
log = logging.getLogger("lakehouse")


@asynccontextmanager
async def lifespan(_: FastAPI):
    db.connect()
    scheduler.start()
    compute_monitor.start()
    serving_runtime.restore()
    log.info("workspace API ready")
    yield
    scheduler.stop()
    compute_monitor.stop()
    spark.stop_sessions()
    compute_connections.stop_tunnels()


app = FastAPI(
    title="Boathouse API",
    version="1.0.0",
    lifespan=lifespan,
    dependencies=[Depends(governance.enforce)],
)


@app.middleware("http")
async def governance_audit(request: Request, call_next):
    response = await call_next(request)
    event = getattr(request.state, "gov_audit", None)
    if getattr(request.state, "governance_enabled", False) or request.url.path.startswith("/api/integrations/"):
        response.headers["Cache-Control"] = "no-store"
    if event:
        actor, route, target = event
        if response.status_code in {401, 403} or route in {"table_sample", "table_profile"} or (
            request.method not in {"GET", "HEAD", "OPTIONS"} and not target.startswith(("/api/auth/", "/api/governance/"))
        ):
            governance.audit(actor, route, target, response.status_code)
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    from fastapi.exception_handlers import request_validation_exception_handler

    if request.url.path.startswith(("/api/auth/", "/api/governance/", "/api/integrations/", "/api/guardrails/")):
        errors = [{key: entry[key] for key in ("loc", "msg", "type")} for entry in exc.errors()]
        return JSONResponse({"detail": errors}, status_code=422, headers={"Cache-Control": "no-store"})
    return await request_validation_exception_handler(request, exc)


for router in (catalog, sql, compute, jobs, pipelines, dashboards, alerts, notebooks, lineage, workspace, streaming, ingestion, ai, serving, governance_routes, automation, guardrails, integrations):
    app.include_router(router.router, prefix="/api")


@app.get("/api/config")
async def config() -> dict:
    """Endpoints the UI shows on the compute and settings pages."""
    return {
        "spark_remote": compute_connections.label(compute_connections.active()),
        "unity_catalog_url": compute_connections.catalog_config()["url"],
        "spark_master_ui": settings.spark_master_ui,
        "spark_worker_ui": settings.spark_worker_ui,
        "spark_driver_ui": settings.spark_connect_ui,
        "s3_endpoint": settings.s3_endpoint,
        "warehouse_root": settings.warehouse_root,
        "kafka_bootstrap": settings.kafka_bootstrap,
        "max_result_rows": settings.max_result_rows,
        # Single-user workspace: every object is owned by the account running the API.
        "workspace_user": settings.workspace_user,
    }


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok"}


_default_openapi = app.openapi


def _workspace_openapi() -> dict:
    schema = _default_openapi()
    api_scopes.annotate_openapi(schema)
    return schema


app.openapi = _workspace_openapi
