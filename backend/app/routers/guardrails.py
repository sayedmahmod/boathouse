"""AI guardrails: rulesets, AI roles, AI identities, policy preview, playground and events.

When governance is on, only workspace administrators reach these routes.
"""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field, ValidationError

from .. import ai_graph, db, guardrails as g

router = APIRouter(prefix="/guardrails", tags=["guardrails"])


def _operate(fn, *args):
    try:
        return fn(*args)
    except KeyError as exc:
        raise HTTPException(404, "Not found. Reload the page and try again.") from exc
    except LookupError as exc:
        raise HTTPException(400, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/overview")
async def guardrails_overview() -> dict[str, Any]:
    return {**g.overview(), "pipeline": ai_graph.describe()}


@router.get("/catalog")
async def guardrails_catalog() -> dict[str, Any]:
    return g.catalog()


@router.get("/defaults")
async def guardrails_defaults() -> list[dict]:
    """Default rulesets as templates. Nothing is saved."""
    return [body.model_dump(mode="json") for body in g.default_rulesets()]


# ------------------------------------------------------------------ rulesets


@router.get("/rulesets")
async def list_rulesets() -> list[dict]:
    return g.list_rulesets()


@router.post("/rulesets", status_code=201)
async def create_ruleset(body: g.RulesetIn) -> dict:
    return _operate(g.save_ruleset, body)


@router.put("/rulesets/{ruleset_id}")
async def update_ruleset(ruleset_id: str, body: g.RulesetIn) -> dict:
    return _operate(g.save_ruleset, body, ruleset_id)


@router.delete("/rulesets/{ruleset_id}", status_code=204)
async def delete_ruleset(ruleset_id: str) -> None:
    _operate(g.delete_ruleset, ruleset_id)


# --------------------------------------------------------------------- roles


@router.get("/roles")
async def list_ai_roles() -> list[dict]:
    return g.list_roles()


@router.post("/roles", status_code=201)
async def create_ai_role(body: g.RoleIn) -> dict:
    return _operate(g.save_role, body)


@router.put("/roles/{role_id}")
async def update_ai_role(role_id: str, body: g.RoleIn) -> dict:
    return _operate(g.save_role, body, role_id)


@router.delete("/roles/{role_id}", status_code=204)
async def delete_ai_role(role_id: str) -> None:
    _operate(g.delete_role, role_id)


# ---------------------------------------------------------------- identities


@router.get("/identities")
async def list_ai_identities() -> dict[str, Any]:
    principals = db.query("SELECT id, name, kind, enabled FROM governance_principals ORDER BY kind, name")
    return {"identities": g.list_identities(), "principals": [{**p, "enabled": bool(p["enabled"])} for p in principals]}


@router.post("/identities", status_code=201)
async def create_ai_identity(body: g.IdentityIn) -> dict:
    return _operate(g.save_identity, body)


@router.put("/identities/{identity_id}")
async def update_ai_identity(identity_id: str, body: g.IdentityIn) -> dict:
    return _operate(g.save_identity, body, identity_id)


@router.delete("/identities/{identity_id}", status_code=204)
async def delete_ai_identity(identity_id: str) -> None:
    _operate(g.delete_identity, identity_id)


# -------------------------------------------------------- policy and testing


@router.get("/policy")
async def effective_policy(request: Request, surface: str = Query("editor", max_length=48),
                           identity_id: str = Query("", max_length=64)) -> dict[str, Any]:
    """Which identity, role and rulesets a request on this surface would use."""
    try:
        identity = g.resolve_identity(surface, identity_id, getattr(request.state, "principal", None))
    except g.PolicyError as exc:
        raise HTTPException(exc.status, str(exc)) from exc
    policy = g.build_policy(identity)
    rules = [{"ruleset": ruleset["name"], "source": ruleset["source"], **rule.model_dump(mode="json")} for ruleset, rule in policy.rules()]
    return {**policy.summary(), "rules": rules}


class EvaluateIn(BaseModel):
    text: str = Field(max_length=g.MAX_TEXT)
    stage: Literal["input", "output"] = "input"
    language: str = Field(default="text", max_length=32)
    surface: str = Field(default="editor", max_length=48)
    # "policy": the identity's effective policy. "rulesets": only the listed rulesets. "draft": only the draft rules.
    scope: Literal["policy", "rulesets", "draft"] = "policy"
    identity_id: str = Field(default="", max_length=64)
    ruleset_ids: list[str] = Field(default_factory=list, max_length=100)
    rules: list[dict[str, Any]] = Field(default_factory=list, max_length=100)
    mode: Literal["enforce", "monitor"] | None = None


@router.post("/evaluate")
async def evaluate(body: EvaluateIn, request: Request) -> dict[str, Any]:
    """Run guardrails against a sample text. Nothing is sent to a model and nothing is logged."""
    try:
        draft = g.parse_rules(body.rules) if body.rules else None
    except ValidationError as exc:
        raise HTTPException(422, "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors()[:5])) from exc
    if body.scope == "policy":
        try:
            identity = g.resolve_identity(body.surface, body.identity_id, getattr(request.state, "principal", None))
        except g.PolicyError as exc:
            raise HTTPException(exc.status, str(exc)) from exc
        policy = g.build_policy(identity, draft_rules=draft)
    else:
        policy = g.build_policy(None, include_global=False, extra_rulesets=body.ruleset_ids if body.scope == "rulesets" else [],
                                draft_rules=draft if body.scope == "draft" else None)
    if body.mode:
        policy.mode = body.mode
    vault = g.Vault()
    report = g.evaluate(body.text, stage=body.stage, language=body.language, policy=policy, vault=vault)
    return {**report.public(include_text=True), "policy": policy.summary(), "placeholders": len(vault.values)}


# -------------------------------------------------------------------- events


@router.get("/events")
async def guardrail_events(decision: str = Query("", max_length=16), identity_id: str = Query("", max_length=64),
                           stage: str = Query("", max_length=16), limit: int = Query(200, ge=1, le=1000)) -> list[dict]:
    return g.list_events(decision=decision, identity_id=identity_id, stage=stage, limit=limit)


@router.delete("/events", status_code=204)
async def clear_guardrail_events() -> None:
    db.execute("DELETE FROM ai_guardrail_events", ())
