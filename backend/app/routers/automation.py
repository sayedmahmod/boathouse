"""Grant-limited job automation and introspection for scoped API tokens."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from .. import api_scopes, db, governance, guardrails, orchestrator

router = APIRouter(prefix="/automation", tags=["automation"])
_RUN_FIELDS = "id, job_id, run_number, status, started_at, ended_at, duration_ms, queued_at, repair_count, trigger, task_runs"


class ApprovedJob(BaseModel):
    id: str
    name: str


class TaskStatus(BaseModel):
    key: str
    status: str
    started_at: str | None = None
    ended_at: str | None = None
    duration_ms: int | None = None


class RunStatus(BaseModel):
    id: str
    job_id: str
    run_number: int
    status: str
    started_at: str
    ended_at: str | None = None
    duration_ms: int | None = None
    queued_at: str | None = None
    repair_count: int
    task_runs: list[TaskStatus]


class ServiceAiIdentity(BaseModel):
    id: str
    name: str
    surfaces: list[str]


class TokenInfo(BaseModel):
    id: str
    service_account: str
    expires_at: str
    scopes: list[str]
    template_id: str | None
    job_ids: list[str] | None
    ai_identities: list[ServiceAiIdentity]


def _token(request: Request) -> tuple[dict, api_scopes.Policy]:
    principal = getattr(request.state, "principal", None)
    policy = getattr(request.state, "api_token_policy", None)
    if principal is None or policy is None:
        raise HTTPException(403, "Use a scoped API token")
    return principal, policy


def _status(row: dict) -> RunStatus:
    return RunStatus.model_validate({**row, "task_runs": db.loads(row["task_runs"], [])})


def _run(job_id: str, run_id: str) -> dict:
    run = db.query_one(f"SELECT {_RUN_FIELDS} FROM job_runs WHERE id = ? AND job_id = ?", (run_id, job_id))
    if run is None:
        raise HTTPException(404, "Run not found for this job")
    return run


def _owned_run(job_id: str, run_id: str, request: Request) -> dict:
    principal, _ = _token(request)
    run = _run(job_id, run_id)
    if run["trigger"] != f"service:{principal['name']}":
        raise HTTPException(403, "This service account can only operate its own runs")
    return run


@router.get("/token")
async def api_token_info(request: Request) -> TokenInfo:
    principal, policy = _token(request)
    identities = [
        {"id": identity["id"], "name": identity["name"], "surfaces": identity["surfaces"]}
        for identity in guardrails.list_identities()
        if identity["enabled"] and principal["id"] in identity["principal_ids"]
    ] if "ai:edit" in policy.scopes else []
    return TokenInfo(id=principal["credential_id"], service_account=principal["name"],
                     expires_at=principal["credential_expires_at"],
                     ai_identities=identities, **api_scopes.policy_info(policy))


@router.get("/jobs")
async def approved_jobs(request: Request) -> list[ApprovedJob]:
    principal, policy = _token(request)
    allowed = governance.approved_job_ids(principal["id"], policy)
    return db.query("SELECT id, name FROM jobs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name, id",
                    (db.dumps(sorted(allowed)),))


@router.get("/jobs/{job_id}/runs")
async def approved_runs(job_id: str, request: Request, limit: int = Query(50, ge=1, le=200),
                        status: str | None = Query(None, max_length=32)) -> list[RunStatus]:
    _token(request)
    if not db.query_one("SELECT id FROM jobs WHERE id = ?", (job_id,)):
        raise HTTPException(404, "Job not found")
    if status:
        rows = db.query(f"SELECT {_RUN_FIELDS} FROM job_runs WHERE job_id = ? AND status = ? "
                        "ORDER BY run_number DESC LIMIT ?", (job_id, status.upper(), limit))
    else:
        rows = db.query(f"SELECT {_RUN_FIELDS} FROM job_runs WHERE job_id = ? ORDER BY run_number DESC LIMIT ?",
                        (job_id, limit))
    return [_status(row) for row in rows]


@router.get("/jobs/{job_id}/runs/{run_id}")
async def approved_run_status(job_id: str, run_id: str, request: Request) -> RunStatus:
    _token(request)
    return _status(_run(job_id, run_id))


@router.post("/jobs/{job_id}/runs/{run_id}/cancel", status_code=202)
async def cancel_approved_run(job_id: str, run_id: str, request: Request) -> dict[str, str]:
    _owned_run(job_id, run_id, request)
    if not await asyncio.to_thread(orchestrator.cancel_run, run_id):
        raise HTTPException(409, "Run is not cancellable")
    status = _run(job_id, run_id)["status"]
    return {"id": run_id, "status": "CANCELING" if status == "RUNNING" else status}


@router.post("/jobs/{job_id}/runs/{run_id}/repair", status_code=202)
async def repair_approved_run(job_id: str, run_id: str, request: Request) -> RunStatus:
    _owned_run(job_id, run_id, request)
    run = orchestrator.repair_run(run_id, respect_concurrency=True)
    if run is None:
        raise HTTPException(409, "Run is not repairable or the job is busy")
    return _status(run)
