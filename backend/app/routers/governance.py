"""Sign-in and administration for workspace identities and data access."""
from __future__ import annotations

import asyncio
import sqlite3
import time
from collections import defaultdict, deque
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .. import api_scopes, db, governance as gov, orchestrator, uc

router = APIRouter(tags=["governance"])
Name = Annotated[str, Field(pattern=f"^{gov.NAME_PATTERN}$")]
Password = Annotated[str, Field(min_length=12, max_length=256)]
_login_slots = asyncio.Semaphore(2)
_failed_logins: dict[str, deque[float]] = defaultdict(deque)
_PRINCIPALS = "SELECT id, name, kind, enabled, is_admin, created_at FROM governance_principals"


class Login(BaseModel):
    username: Name
    password: str = Field(max_length=256)


class ChangePassword(BaseModel):
    current: str = Field(max_length=256)
    new_password: Password


def _session_status(principal: dict | None, active: bool) -> dict:
    identity = {key: principal[key] for key in ("id", "name", "kind", "is_admin")} if principal else None
    if identity:
        identity["is_admin"] = bool(identity["is_admin"])
    return {"enabled": active, "principal": identity}


@router.get("/auth/status")
async def auth_status(request: Request, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return _session_status(getattr(request.state, "principal", None), request.state.governance_enabled)


@router.post("/auth/login")
async def auth_login(body: Login, request: Request, response: Response) -> dict:
    if request.headers.get(gov.REQUEST_HEADER) != "workspace":
        raise HTTPException(403, "Workspace request header required")
    client = request.client.host if request.client else "local"
    cutoff = time.monotonic() - 60
    for key, times in list(_failed_logins.items()):
        while times and times[0] < cutoff:
            times.popleft()
        if not times:
            del _failed_logins[key]
    if len(_failed_logins.get(client, ())) >= 10 or len(_failed_logins) >= 5000 or _login_slots.locked():
        raise HTTPException(429, "Too many sign-in attempts. Try again shortly.", headers={"Retry-After": "60"})
    principal = db.query_one("SELECT * FROM governance_principals WHERE name = ? AND kind = 'user' AND enabled = 1", (body.username,))
    current_hash = principal["password_hash"] if principal else None
    async with _login_slots:
        valid = await asyncio.to_thread(gov.verify_password, body.password, current_hash)
    if not valid or not principal:
        _failed_logins[client].append(time.monotonic())
        gov.audit(body.username, "sign_in", "workspace", 401)
        raise HTTPException(401, "Invalid username or password")
    credential = gov.issue_credential(principal["id"], "session", "Browser", timedelta(hours=gov.SESSION_HOURS),
                                      actor=principal["name"], password_hash=current_hash)
    response.set_cookie(gov.COOKIE, credential["secret"], max_age=gov.SESSION_HOURS * 3600,
                        httponly=True, secure=request.url.scheme == "https", samesite="strict", path="/api")
    response.headers["Cache-Control"] = "no-store"
    return _session_status(principal, True)


@router.post("/auth/logout")
async def auth_logout(request: Request, response: Response) -> dict:
    principal = request.state.principal
    with db.transaction() as conn:
        conn.execute("DELETE FROM governance_credentials WHERE id = ?", (principal["credential_id"],))
        gov.audit_operation(conn, principal["name"], "sign_out", "workspace")
    response.delete_cookie(gov.COOKIE, path="/api", samesite="strict", secure=request.url.scheme == "https", httponly=True)
    return _session_status(None, True)


@router.post("/auth/password")
async def auth_change_password(body: ChangePassword, request: Request, response: Response) -> dict:
    principal = request.state.principal
    if principal["kind"] != "user":
        raise HTTPException(403, "Service accounts use API tokens")
    old = db.query_one("SELECT password_hash FROM governance_principals WHERE id = ?", (principal["id"],))
    if _login_slots.locked():
        raise HTTPException(429, "Try again shortly")
    async with _login_slots:
        if not await asyncio.to_thread(gov.verify_password, body.current, old["password_hash"] if old else None):
            raise HTTPException(403, "Current password is incorrect")
        new_hash = await asyncio.to_thread(gov.hash_password, body.new_password)
    with db.transaction() as conn:
        changed = conn.execute("UPDATE governance_principals SET password_hash = ? WHERE id = ? AND password_hash = ? AND enabled = 1",
                               (new_hash, principal["id"], old["password_hash"]))
        if not changed.rowcount:
            raise HTTPException(409, "The account was updated. Sign in again.")
        conn.execute("DELETE FROM governance_credentials WHERE principal_id = ? AND id != ?",
                     (principal["id"], principal["credential_id"]))
        gov.audit_operation(conn, principal["name"], "password_changed", principal["name"])
    return {"status": "updated"}


class PrincipalIn(BaseModel):
    name: Name
    kind: Literal["user", "service"]
    password: Password | None = None
    is_admin: bool = False

    @model_validator(mode="after")
    def credentials_match_kind(self):
        if self.kind == "user" and self.password is None:
            raise ValueError("Set an initial password for a user")
        if self.kind == "service" and (self.password is not None or self.is_admin):
            raise ValueError("Service accounts use scoped roles and tokens")
        return self


class PrincipalPatch(BaseModel):
    enabled: bool | None = None
    is_admin: bool | None = None
    password: Password | None = None


class RoleIn(BaseModel):
    name: Name
    description: str = Field(default="", max_length=500)


class Memberships(BaseModel):
    role_ids: list[str] = Field(max_length=100)


class GrantIn(BaseModel):
    subject_type: Literal["principal", "role"]
    subject_id: str
    level: Literal["catalog", "schema", "table", "job"]
    path: str = Field(min_length=1, max_length=800)
    privilege: Literal["browse", "select", "run"]

    @model_validator(mode="after")
    def privilege_matches_scope(self):
        if (self.level == "job") != (self.privilege == "run"):
            raise ValueError("RUN applies to jobs; BROWSE and SELECT apply to the catalog")
        return self


class TokenIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(min_length=1, max_length=80)
    days: int = Field(default=30, ge=1, le=365)
    template_id: str | None = Field(default=None, max_length=64)
    scopes: list[str] | None = Field(default=None, min_length=1, max_length=len(api_scopes.SCOPES))
    job_ids: list[api_scopes.TokenRef] | None = Field(default=None, min_length=1, max_length=200)

    @model_validator(mode="after")
    def validate_policy(self):
        if self.template_id is not None and self.template_id not in api_scopes.TEMPLATES:
            raise ValueError("Choose a known scope template")
        if self.scopes is not None and set(self.scopes) - api_scopes.SCOPES.keys():
            raise ValueError("Choose known API scopes")
        policy = self.policy()
        if self.job_ids and (not policy or not policy.scopes & api_scopes.JOB_SCOPES):
            raise ValueError("Job IDs require at least one approved job scope")
        return self

    def policy(self) -> api_scopes.Policy | None:
        template = api_scopes.TEMPLATES.get(self.template_id) if self.template_id else None
        if self.scopes is None and template is None:
            return None
        return api_scopes.Policy(
            scopes=frozenset(self.scopes if self.scopes is not None else template.scopes),
            template_id=self.template_id,
            job_ids=frozenset(self.job_ids) if self.job_ids is not None else None,
        )


@router.get("/governance")
async def governance_snapshot() -> dict:
    return {
        "principals": db.query(_PRINCIPALS + " ORDER BY name"),
        "roles": db.query("SELECT * FROM governance_roles ORDER BY name"),
        "memberships": db.query("SELECT * FROM governance_members"),
        "grants": db.query("SELECT g.id, g.principal_id, g.role_id, g.level, COALESCE(j.name, g.path) AS path, g.resource_id, g.privilege, g.created_at"
                           " FROM governance_grants g LEFT JOIN jobs j ON g.level = 'job' AND j.id = g.resource_id ORDER BY path, privilege"),
        "tokens": gov.token_inventory(),
    }


@router.get("/governance/api-scopes")
async def available_api_scopes() -> dict:
    return api_scopes.catalog()


@router.post("/governance/principals", status_code=201)
async def create_principal(body: PrincipalIn, request: Request) -> dict:
    principal_id = db.new_id()
    password = await asyncio.to_thread(gov.hash_password, body.password) if body.password is not None else None
    try:
        with db.transaction() as conn:
            conn.execute("INSERT INTO governance_principals VALUES (?, ?, ?, 1, ?, ?, ?)",
                         (principal_id, body.name, body.kind, body.is_admin, password, db.now()))
            gov.audit_operation(conn, request.state.principal["name"], "principal_created", body.name)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(409, "This identity name is already in use") from exc
    return db.query_one(_PRINCIPALS + " WHERE id = ?", (principal_id,))


@router.patch("/governance/principals/{principal_id}")
async def update_principal(principal_id: str, body: PrincipalPatch, request: Request) -> dict:
    password = await asyncio.to_thread(gov.hash_password, body.password) if body.password is not None else None
    with db.transaction() as conn:
        principal = conn.execute("SELECT * FROM governance_principals WHERE id = ?", (principal_id,)).fetchone()
        if not principal:
            raise HTTPException(404, "Identity not found")
        active = principal["enabled"] if body.enabled is None else body.enabled
        admin = principal["is_admin"] if body.is_admin is None else body.is_admin
        if principal["kind"] == "service" and (admin or password is not None):
            raise HTTPException(400, "Service accounts use scoped roles and tokens")
        if principal["enabled"] and principal["is_admin"] and not (active and admin):
            other = conn.execute("SELECT 1 FROM governance_principals WHERE id != ? AND is_admin AND enabled", (principal_id,)).fetchone()
            if not other:
                raise HTTPException(409, "Keep at least one enabled workspace administrator")
        conn.execute("UPDATE governance_principals SET enabled = ?, is_admin = ?, password_hash = COALESCE(?, password_hash) WHERE id = ?",
                     (active, admin, password, principal_id))
        if not active or password is not None or admin != principal["is_admin"]:
            conn.execute("DELETE FROM governance_credentials WHERE principal_id = ?", (principal_id,))
            if principal["kind"] == "service":
                gov.cleanup_token_policies(conn)
        gov.audit_operation(conn, request.state.principal["name"], "principal_updated", principal["name"])
    return db.query_one(_PRINCIPALS + " WHERE id = ?", (principal_id,))


@router.post("/governance/roles", status_code=201)
async def create_role(body: RoleIn, request: Request) -> dict:
    role_id = db.new_id()
    try:
        with db.transaction() as conn:
            conn.execute("INSERT INTO governance_roles VALUES (?, ?, ?)", (role_id, body.name, body.description))
            gov.audit_operation(conn, request.state.principal["name"], "role_created", body.name)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(409, "This role name is already in use") from exc
    return {"id": role_id, **body.model_dump()}


@router.delete("/governance/roles/{role_id}")
async def delete_role(role_id: str, request: Request) -> dict:
    with db.transaction() as conn:
        role = conn.execute("DELETE FROM governance_roles WHERE id = ? RETURNING name", (role_id,)).fetchone()
        if not role:
            raise HTTPException(404, "Role not found")
        gov.audit_operation(conn, request.state.principal["name"], "role_deleted", role["name"])
    return {"status": "deleted"}


@router.put("/governance/principals/{principal_id}/roles")
async def set_roles(principal_id: str, body: Memberships, request: Request) -> dict:
    with db.transaction() as conn:
        principal = conn.execute("SELECT name FROM governance_principals WHERE id = ?", (principal_id,)).fetchone()
        if not principal:
            raise HTTPException(404, "Identity not found")
        conn.execute("DELETE FROM governance_members WHERE principal_id = ?", (principal_id,))
        try:
            conn.executemany("INSERT INTO governance_members VALUES (?, ?)", ((principal_id, role_id) for role_id in set(body.role_ids)))
        except sqlite3.IntegrityError as exc:
            raise HTTPException(404, "One or more roles are unavailable") from exc
        gov.audit_operation(conn, request.state.principal["name"], "roles_updated", principal["name"])
    return {"status": "updated"}


@router.post("/governance/grants", status_code=201)
async def create_grant(body: GrantIn, request: Request) -> dict:
    if body.level == "job":
        job = db.query_one("SELECT id, name FROM jobs WHERE id = ?", (body.path,))
        if not job:
            raise HTTPException(404, "Job not found")
        path, anchor = job["name"], job["id"]
    else:
        path = ".".join(gov.parse_path(body.level, body.path))
        try:
            anchor = await gov.resource_id(body.level, path)
        except uc.UCError as exc:
            raise HTTPException(exc.status, str(exc)) from exc
    mapping = {"principal": (body.subject_id, None), "role": (None, body.subject_id)}
    with db.transaction() as conn:
        if body.level == "job" and body.subject_type == "principal":
            target = conn.execute("SELECT kind FROM governance_principals WHERE id = ?", (body.subject_id,)).fetchone()
            if target and target["kind"] != "service":
                raise HTTPException(400, "Assign RUN to a service account or a role")
        try:
            grant = conn.execute(
                "INSERT INTO governance_grants VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id",
                (db.new_id(), *mapping[body.subject_type], body.level, path, anchor, body.privilege, db.now()),
            ).fetchone()
        except sqlite3.IntegrityError as exc:
            raise HTTPException(404, "Identity or role not found") from exc
        if not grant:
            raise HTTPException(409, "This permission already exists")
        gov.audit_operation(conn, request.state.principal["name"], "grant_created", f"{path} {body.privilege} {body.subject_id}")
    return {"id": grant["id"]}


@router.delete("/governance/grants/{grant_id}")
async def revoke_grant(grant_id: str, request: Request) -> dict:
    with db.transaction() as conn:
        row = conn.execute("DELETE FROM governance_grants WHERE id = ? RETURNING path, privilege, principal_id, role_id", (grant_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Permission not found")
        gov.audit_operation(conn, request.state.principal["name"], "grant_revoked", f"{row['path']} {row['privilege']} {row['principal_id'] or row['role_id']}")
    return {"status": "revoked"}


@router.post("/governance/principals/{principal_id}/tokens", status_code=201)
async def create_token(principal_id: str, body: TokenIn, request: Request, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    policy = body.policy()
    if policy and policy.job_ids and not policy.job_ids <= gov.approved_job_ids(principal_id):
        raise HTTPException(422, "Each selected job must have a RUN grant for the service account")
    credential = gov.issue_credential(principal_id, "token", body.label, timedelta(days=body.days),
                                      actor=request.state.principal["name"], policy=policy)
    return {**credential, **api_scopes.policy_info(policy)} if policy else credential


@router.delete("/governance/tokens/{token_id}")
async def revoke_token(token_id: str, request: Request) -> dict:
    with db.transaction() as conn:
        row = conn.execute("DELETE FROM governance_credentials WHERE id = ? AND kind = 'token' RETURNING principal_id", (token_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Token not found")
        gov.cleanup_token_policies(conn)
        gov.audit_operation(conn, request.state.principal["name"], "token_revoked", row["principal_id"])
    return {"status": "revoked"}


@router.get("/governance/audit")
async def audit_log(limit: int = Query(100, ge=1, le=500)) -> list[dict]:
    return db.query("SELECT * FROM governance_audit ORDER BY time DESC, rowid DESC LIMIT ?", (limit,))


class ApprovedRunStart(BaseModel):
    id: str
    status: str


@router.post("/automation/jobs/{job_id}/run", status_code=202)
async def run_approved_job(job_id: str, request: Request, response: Response) -> ApprovedRunStart:
    identity = getattr(request.state, "principal", None)
    if not identity or identity["kind"] != "service":
        raise HTTPException(403, "Use a scoped service account token")
    # The job definition and parameters are managed by workspace administrators.
    # Automation accepts only the job ID; the caller cannot supply task inputs.
    scoped = request.state.api_token_policy is not None
    run = orchestrator.start_run(job_id, trigger=f"service:{identity['name']}", allow_queue=scoped)
    if not run:
        raise HTTPException(409, "The job is busy, empty, or unavailable")
    if scoped and "jobs:status" in request.state.api_token_policy.scopes:
        response.headers["Location"] = str(request.app.url_path_for("approved_run_status", job_id=job_id, run_id=run["id"]))
    return ApprovedRunStart(id=run["id"], status=run["status"])
