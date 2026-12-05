"""Compute: the Spark cluster, its workers, executors and Spark jobs."""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter

from .. import cluster, compute_connections, compute_monitor, db, kernel, spark, uc
from ..config import settings

router = APIRouter(prefix="/compute", tags=["compute"])


@router.get("/cluster")
async def cluster_overview() -> dict[str, Any]:
    with compute_connections.using(compute_connections.get(compute_connections.ENV_TARGET)):
        master, worker, connect = await asyncio.gather(
            cluster.master_state(),
            cluster.worker_state(),
            asyncio.to_thread(spark.health),
        )
    return {
        "master": master,
        "worker": worker,
        "connect": connect,
        "links": {
            "master_ui": settings.spark_master_ui,
            "worker_ui": settings.spark_worker_ui,
            "driver_ui": settings.spark_connect_ui,
        },
    }


@router.get("/executors")
async def executors() -> list[dict[str, Any]]:
    return await cluster.executors()


@router.get("/spark-jobs")
async def spark_jobs(limit: int = 60) -> list[dict[str, Any]]:
    return await cluster.spark_jobs(limit)


@router.post("/connect/restart-session")
async def restart_session() -> dict[str, Any]:
    """Drop and rebuild the Spark Connect session — the 'Restart' button."""
    compute_monitor.record_event("RESTARTING", "Spark Connect session restart requested from the workspace.")
    with compute_connections.using(compute_connections.get(compute_connections.ENV_TARGET)):
        await asyncio.to_thread(spark.reset_session)
        result = await asyncio.to_thread(spark.health)
    if result.get("reachable"):
        compute_monitor.record_event("RUNNING", f"New Spark Connect session ready (Apache Spark {result.get('version')}).")
    else:
        compute_monitor.record_event("RESTART_FAILED", f"Session restart failed: {result.get('error')}")
    return result


@router.get("/metrics")
async def metrics(minutes: int = 60) -> dict[str, Any]:
    """Sampled CPU, memory and task history for the Metrics tab."""
    return {
        "interval_seconds": compute_monitor.INTERVAL,
        "containers": compute_monitor.containers(),
        "samples": compute_monitor.history(max(1, min(minutes, compute_monitor.RETENTION_HOURS * 60))),
    }


@router.get("/events")
async def events(limit: int = 200) -> list[dict[str, Any]]:
    return compute_monitor.events(limit)


@router.get("/driver-logs")
async def driver_logs(lines: int = 500) -> dict[str, Any]:
    return await asyncio.to_thread(compute_monitor.driver_logs, lines)


@router.get("/notebooks")
async def attached_notebooks() -> list[dict[str, Any]]:
    """Notebooks with a live Python kernel on this cluster's Spark Connect session."""
    kernels = {k.key.split(":", 1)[1]: k for k in kernel.all_kernels() if k.key.startswith("notebook:")}
    if not kernels:
        return []
    marks = ",".join("?" for _ in kernels)
    rows = db.query(f"SELECT id, name, default_language AS language FROM notebooks WHERE id IN ({marks})", tuple(kernels))
    out = []
    for row in rows:
        info = kernels[row["id"]].info()
        out.append({
            "id": row["id"],
            "name": row["name"],
            "language": row["language"],
            "status": info["status"],
            "execution_count": info["execution_count"],
            "attached_at": info["created_at"],
            "last_used_at": info["last_used_at"],
        })
    return sorted(out, key=lambda r: r["last_used_at"] or "", reverse=True)


@router.get("/health")
async def health() -> dict[str, Any]:
    spark_health, uc_health, master = await asyncio.gather(
        asyncio.to_thread(spark.health),
        uc.health(),
        cluster.master_state(),
    )
    services = [
        {
            "name": "Spark Connect",
            "kind": "compute",
            "healthy": spark_health.get("reachable", False),
            "detail": spark_health.get("version") or spark_health.get("error"),
            "endpoint": compute_connections.label(compute_connections.active()),
        },
        {
            "name": "Spark Master",
            "kind": "compute",
            "healthy": master.get("reachable", False),
            "detail": f"{master.get('alive_workers', 0)} worker(s)" if master.get("reachable") else master.get("error"),
            "endpoint": settings.spark_master_ui,
        },
        {
            "name": "Unity Catalog",
            "kind": "catalog",
            "healthy": uc_health.get("reachable", False),
            "detail": f"{uc_health.get('catalog_count', 0)} catalog(s)" if uc_health.get("reachable") else uc_health.get("error"),
            "endpoint": uc_health["url"],
        },
    ]
    services.append(await _probe("Object storage (S3)", "storage", settings.s3_endpoint))
    return {"services": services, "healthy": all(s["healthy"] for s in services)}


async def _probe(name: str, kind: str, url: str) -> dict[str, Any]:
    import httpx

    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(url)
        return {"name": name, "kind": kind, "healthy": resp.status_code < 500, "detail": f"HTTP {resp.status_code}", "endpoint": url}
    except Exception as exc:  # noqa: BLE001
        return {"name": name, "kind": kind, "healthy": False, "detail": str(exc), "endpoint": url}
