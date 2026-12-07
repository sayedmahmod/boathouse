"""Workspace identities and catalog grants. Spark and UC run behind this API."""
from __future__ import annotations

import argparse
import asyncio
import getpass
import hashlib
import hmac
import json
import os
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, Request
from pydantic import ValidationError

from . import api_scopes, db, uc

COOKIE = "open_lakehouse_session"
REQUEST_HEADER = "x-open-lakehouse-request"
SESSION_HOURS = 12
NAME_PATTERN = r"[A-Za-z0-9][A-Za-z0-9@._+-]{0,127}"
_DUMMY_SALT = bytes(16)
_RESOURCE_GETTERS = {"catalog": uc.get_catalog, "schema": uc.get_schema, "table": uc.get_table}
_ID_FIELDS = {"catalog": "id", "schema": "schema_id", "table": "table_id"}
_SCOPED_PREFIX = "ol_api_"
_SCOPED_DIGEST_PREFIX = "scoped-v1:"
_POLICY_KEY_PREFIX = "api-token:"


def enabled() -> bool:
    return db.query_one("SELECT 1 FROM governance_principals WHERE is_admin = 1 LIMIT 1") is not None


def _scrypt(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024**2)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"{salt.hex()}:{_scrypt(password, salt).hex()}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    salt, expected = (bytes.fromhex(part) for part in stored_hash.split(":")) if stored_hash else (_DUMMY_SALT, bytes(64))
    matches = hmac.compare_digest(_scrypt(password, salt), expected)
    return bool(stored_hash and matches)


def _digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def _scoped_digest(secret: str) -> str:
    # Keep scoped tokens invalid on older gateways that lack scope enforcement.
    return _SCOPED_DIGEST_PREFIX + _digest(secret)


def issue_credential(principal_id: str, kind: str, label: str, lifetime: timedelta, *, actor: str,
                     password_hash: str | None = None, policy: api_scopes.Policy | None = None) -> dict:
    prefix = _SCOPED_PREFIX if policy else ("ol_service_" if kind == "token" else "ol_session_")
    secret = prefix + secrets.token_urlsafe(32)
    stamp = (datetime.now(timezone.utc) + lifetime).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    credential_id = db.new_id()
    with db.transaction() as conn:
        principal = conn.execute("SELECT * FROM governance_principals WHERE id = ?", (principal_id,)).fetchone()
        if kind == "session":
            if not principal or not principal["enabled"] or principal["kind"] != "user" or principal["password_hash"] != password_hash:
                raise HTTPException(401, "Invalid username or password")
        elif not principal or not principal["enabled"] or principal["kind"] != "service":
            raise HTTPException(409, "An enabled service account is required")
        conn.execute("DELETE FROM governance_credentials WHERE expires_at <= ?", (db.now(),))
        conn.execute("INSERT INTO governance_credentials VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (credential_id, principal_id, kind, _scoped_digest(secret) if policy else _digest(secret), label, db.now(), stamp))
        if kind == "token":
            cleanup_token_policies(conn)
        if policy:
            conn.execute("INSERT INTO app_settings VALUES (?, ?, ?)",
                         (_POLICY_KEY_PREFIX + credential_id, json.dumps(api_scopes.policy_info(policy)), db.now()))
        audit_operation(conn, actor, "sign_in" if kind == "session" else "token_issued", principal["name"])
    return {"id": credential_id, "secret": secret, "expires_at": stamp}


def authenticate(request: Request) -> dict | None:
    authorization = request.headers.get("authorization")
    if authorization is not None:
        scheme, _, secret = authorization.partition(" ")
        if scheme.lower() != "bearer":
            return None
        kind = "token"
    else:
        secret = request.cookies.get(COOKIE, "")
        kind = "session"
    if not secret or len(secret) > 160:
        return None
    scoped = kind == "token" and secret.startswith(_SCOPED_PREFIX)
    principal = db.query_one(
        "SELECT p.id, p.name, p.kind, p.is_admin, c.id AS credential_id, c.kind AS credential_kind,"
        " c.expires_at AS credential_expires_at,"
        " (SELECT value FROM app_settings WHERE key = ? || c.id) AS token_policy"
        " FROM governance_principals p JOIN governance_credentials c ON c.principal_id = p.id"
        " WHERE c.digest = ? AND c.kind = ? AND c.expires_at > ? AND p.enabled = 1",
        (_POLICY_KEY_PREFIX, _scoped_digest(secret) if scoped else _digest(secret), kind, db.now()),
    )
    if principal:
        raw_policy = principal.pop("token_policy")
        if scoped:
            if not raw_policy or principal["kind"] != "service":
                return None
            try:
                principal["api_token_policy"] = api_scopes.Policy.model_validate_json(raw_policy)
            except ValidationError:
                return None
    return principal


def token_inventory() -> list[dict]:
    tokens = db.query(
        "SELECT c.id, c.principal_id, c.label, c.created_at, c.expires_at, c.digest GLOB ? AS scoped, s.value AS policy"
        " FROM governance_credentials c LEFT JOIN app_settings s ON s.key = ? || c.id"
        " WHERE c.kind = 'token' ORDER BY c.created_at DESC", (_SCOPED_DIGEST_PREFIX + "*", _POLICY_KEY_PREFIX),
    )
    for token in tokens:
        scoped = token.pop("scoped")
        raw_policy = token.pop("policy")
        try:
            policy = api_scopes.Policy.model_validate_json(raw_policy) if raw_policy else None
        except ValidationError:
            token.update({"scopes": [], "template_id": None, "job_ids": None})
        else:
            token.update(api_scopes.policy_info(policy))
            if scoped and policy is None:
                token["scopes"] = []
    return tokens


def cleanup_token_policies(conn) -> None:
    conn.execute(
        "DELETE FROM app_settings WHERE key GLOB ? AND NOT EXISTS ("
        "SELECT 1 FROM governance_credentials c WHERE c.id = substr(app_settings.key, ?))",
        (_POLICY_KEY_PREFIX + "*", len(_POLICY_KEY_PREFIX) + 1),
    )


def audit(actor: str, action: str, resource: str, status: int) -> None:
    db.execute("INSERT INTO governance_audit VALUES (?, ?, ?, ?, ?, ?)", (db.new_id(), db.now(), actor, action, resource[:300], status))


def audit_operation(conn, actor: str, action: str, resource: str) -> None:
    conn.execute("INSERT INTO governance_audit VALUES (?, ?, ?, ?, ?, 200)", (db.new_id(), db.now(), actor, action, resource))


def parse_path(level: str, path: str) -> tuple[str, ...]:
    parts = tuple(path.strip().split("."))
    if len(parts) != ("catalog", "schema", "table").index(level) + 1 or any(
        not part or len(part) > 255 or any(ch in part for ch in "/\\%?#\x00\r\n") for part in parts
    ):
        raise HTTPException(400, "Use a catalog, catalog.schema or catalog.schema.table name for the selected scope")
    return parts


async def resource_id(level: str, path: str) -> str:
    # Resolve by name through UC, then bind the grant to the actual object ID.
    # A name reused after a delete must not pick up a previous object's grants.
    obj = await _RESOURCE_GETTERS[level](path)
    identifier = obj.get(_ID_FIELDS[level]) or obj.get("id")
    if not identifier:
        raise HTTPException(409, "Unity Catalog did not return a stable object ID")
    return identifier


@dataclass(frozen=True)
class CatalogAccess:
    grants: tuple[tuple[tuple[str, ...], str], ...]

    def covers(self, path: tuple[str, ...], privilege: str = "browse") -> bool:
        return any(path[:len(scope)] == scope and (privilege == "browse" or allowed == privilege) for scope, allowed in self.grants)

    def visible(self, path: tuple[str, ...]) -> bool:
        return self.covers(path) or any(scope[:len(path)] == path for scope, _ in self.grants)


def principal_grants(principal_id: str) -> list[dict]:
    return db.query(
        "SELECT DISTINCT level, path, resource_id, privilege FROM governance_grants WHERE principal_id = ?"
        " OR role_id IN (SELECT role_id FROM governance_members WHERE principal_id = ?)", (principal_id, principal_id),
    )


def approved_job_ids(principal_id: str, policy: api_scopes.Policy | None = None) -> set[str]:
    ids = {grant["resource_id"] for grant in principal_grants(principal_id) if grant["level"] == "job"}
    return ids & policy.job_ids if policy and policy.job_ids is not None else ids


async def catalog_access(principal_id: str) -> CatalogAccess:
    rows = [grant for grant in principal_grants(principal_id) if grant["level"] != "job"]
    limit = asyncio.Semaphore(8)

    async def current(level: str, path: str) -> str | None:
        async with limit:
            try:
                return await resource_id(level, path)
            except uc.UCError:
                return None

    anchors = list(dict.fromkeys((row["level"], row["path"]) for row in rows))
    ids = dict(zip(anchors, await asyncio.gather(*(current(*anchor) for anchor in anchors))))
    return CatalogAccess(tuple(
        (parse_path(row["level"], row["path"]), row["privilege"])
        for row in rows if ids[(row["level"], row["path"])] == row["resource_id"]
    ))


_PUBLIC = {"/api/health", "/api/auth/status", "/api/auth/login"}
_ACCOUNT = {"/api/auth/logout", "/api/auth/password"}
_CATALOG_LIST = {"catalogs", "tree"}
_CATALOG_BROWSE = {"schemas", "schema_objects", "table_detail"}
_CATALOG_SELECT = {"table_sample", "table_profile"}


async def enforce(request: Request) -> None:
    name = request.scope["route"].name
    path = request.scope["path"]
    active = enabled()
    request.state.governance_enabled = active
    if not active:
        bearer = request.headers.get("authorization", "").partition(" ")[2]
        setup_path = path.startswith(("/api/governance", "/api/auth", "/api/automation")) and path != "/api/auth/status"
        if setup_path or (path not in _PUBLIC and bearer.startswith(_SCOPED_PREFIX)):
            raise HTTPException(403, "Enable governance with the local administrator setup command")
        return

    principal = authenticate(request)
    policy = principal.pop("api_token_policy", None) if principal else None
    request.state.principal = principal
    request.state.api_token_policy = policy
    if path in _PUBLIC:
        return
    if not principal:
        if path.startswith("/api/automation/") or "authorization" in request.headers:
            raise HTTPException(401, "A valid service account bearer token is required", headers={"WWW-Authenticate": "Bearer"})
        raise HTTPException(401, "Sign in to the workspace")
    request.state.gov_audit = (principal["name"], name, path)
    if request.method not in {"GET", "HEAD", "OPTIONS"} and principal["credential_kind"] == "session":
        if request.headers.get(REQUEST_HEADER) != "workspace":
            raise HTTPException(403, "Workspace request header required")
    if policy is not None:
        route_path = request.scope["route"].path
        # FastAPI can retain the original router path after include_router.
        route_path = route_path if route_path.startswith("/api/") else f"/api{route_path}"
        operation = f"{request.method} {route_path}"
        scope = api_scopes.ROUTE_SCOPES.get(operation)
        if (scope is not None or operation == api_scopes.TOKEN_INFO) and route_path.format_map(request.path_params) != path:
            raise HTTPException(403, "This operation requires a workspace session")
        if operation == api_scopes.TOKEN_INFO:
            return
        if scope is None or not api_scopes.permitted(policy, scope):
            raise HTTPException(403, f"API token requires {scope}" if scope else "This operation requires a workspace session")
        if scope in api_scopes.JOB_SCOPES:
            job_id = request.path_params.get("job_id")
            if job_id is not None and job_id not in approved_job_ids(principal["id"], policy):
                raise HTTPException(403, "The service account or token does not have access to this job")
        if scope not in api_scopes.CATALOG_GRANT_SCOPES or "catalog:all" in policy.scopes:
            return
    if (path in _ACCOUNT or principal["is_admin"]) and policy is None:
        return
    if name == "run_approved_job" and path.startswith("/api/automation/jobs/") and request.method == "POST" and principal["kind"] == "service":
        if request.path_params["job_id"] in approved_job_ids(principal["id"]):
            return
    if path.startswith("/api/catalog/") and request.method == "GET" and name in (_CATALOG_LIST | _CATALOG_BROWSE | _CATALOG_SELECT):
        access = await catalog_access(principal["id"])
        request.state.catalog_access = access
        if name in _CATALOG_LIST:
            return
        params = request.path_params
        if name == "schemas":
            permitted = access.visible(parse_path("catalog", params["catalog"]))
        elif name == "schema_objects":
            permitted = access.visible((params["catalog"], params["schema"]))
        else:
            target = parse_path("table", params["full_name"])
            permitted = access.covers(target, "select") if name in _CATALOG_SELECT else access.visible(target)
        if permitted:
            return
    raise HTTPException(403, "This identity does not have permission for this action")


def bootstrap_admin(name: str, password: str) -> None:
    if not re.fullmatch(NAME_PATTERN, name) or not 12 <= len(password) <= 256:
        raise ValueError("Use a valid account name and a password of 12 to 256 characters")
    stored = hash_password(password)
    with db.transaction() as conn:
        if conn.execute("SELECT 1 FROM governance_principals LIMIT 1").fetchone():
            raise ValueError("Governance has already been initialized")
        conn.execute("INSERT INTO governance_principals VALUES (?, ?, 'user', 1, 1, ?, ?)", (db.new_id(), name, stored, db.now()))
        audit_operation(conn, name, "bootstrap", name)


def recover_admin(name: str, password: str) -> None:
    if not 12 <= len(password) <= 256:
        raise ValueError("Use a password of 12 to 256 characters")
    stored = hash_password(password)
    with db.transaction() as conn:
        admin = conn.execute(
            "UPDATE governance_principals SET password_hash = ?, enabled = 1 WHERE name = ? AND is_admin = 1 RETURNING id, name",
            (stored, name),
        ).fetchone()
        if not admin:
            raise ValueError("Workspace administrator not found")
        conn.execute("DELETE FROM governance_credentials WHERE principal_id = ?", (admin["id"],))
        audit_operation(conn, "system:local", "administrator_recovered", admin["name"])


def _main() -> None:
    parser = argparse.ArgumentParser(description="Initialize or recover workspace governance from the host")
    parser.add_argument("username")
    parser.add_argument("--reset-password", action="store_true", help="Recover an existing administrator and revoke their sessions")
    parser.add_argument("--credentials-file", help="Create a private file containing a generated initial password")
    args = parser.parse_args()
    configure_admin = recover_admin if args.reset_password else bootstrap_admin
    if args.credentials_file:
        password = secrets.token_urlsafe(32)
        fd = os.open(args.credentials_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            with os.fdopen(fd, "w") as handle:
                handle.write(f"Username: {args.username}\nPassword: {password}\n")
            configure_admin(args.username, password)
        except BaseException:
            os.unlink(args.credentials_file)
            raise
    else:
        password = getpass.getpass("Initial administrator password: ")
        if password != getpass.getpass("Repeat password: "):
            parser.error("Passwords do not match")
        configure_admin(args.username, password)
    print(f"Governance is active. Administrator: {args.username}")


if __name__ == "__main__":
    _main()
