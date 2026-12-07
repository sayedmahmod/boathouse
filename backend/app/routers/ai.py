"""AI cell editing — provider status, settings and a streamed edit endpoint."""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from .. import ai, ai_graph, guardrails, provider_connections
from ..config import settings

router = APIRouter(prefix="/ai", tags=["ai"])


def _status_payload() -> dict[str, Any]:
    providers = ai.detect()
    registered = provider_connections.models()
    for connection in provider_connections.list_connections():
        if connection["protocol"] == "builtin":
            continue
        models = [{"id": row["model"], "name": row["name"], "reasoning_efforts": [], "default_reasoning_effort": ""}
                  for row in registered if row["provider_id"] == connection["id"]]
        if models:
            providers.append({"id": connection["id"], "name": connection["name"], "bin": "", "available": True,
                              "version": connection["protocol"], "models": models, "reasoning_efforts": []})
    identities = [
        {"id": row["id"], "name": row["name"], "kind": row["kind"], "surfaces": row["surfaces"], "description": row["description"]}
        for row in guardrails.list_identities() if row["enabled"] and not row["principal_ids"]
    ]
    return {"providers": providers, "active": ai.active(), "usage": ai.usage_summary(), "identities": identities}


@router.get("/status")
async def status() -> dict[str, Any]:
    return _status_payload()


class SettingsIn(BaseModel):
    provider: str
    model: str = ""
    reasoning_effort: str = ""


@router.put("/settings")
async def save_settings(body: SettingsIn) -> dict[str, Any]:
    try:
        ai.set_active(body.provider, body.model, body.reasoning_effort)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return _status_payload()


@router.post("/usage/reset")
async def usage_reset() -> dict[str, Any]:
    return ai.reset_usage()


class InstallIn(BaseModel):
    provider: str


@router.post("/install")
async def install(body: InstallIn) -> dict[str, Any]:
    try:
        result = await ai.install(body.provider)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {**result, "status": _status_payload()}


class Selection(BaseModel):
    start: int
    end: int


class EditContext(BaseModel):
    tables: list[str] = Field(default_factory=list)


class EditIn(BaseModel):
    source: str = Field(max_length=guardrails.MAX_TEXT)
    language: str = Field(default="sql", max_length=32)
    instruction: str = Field(default="", max_length=20000)
    selection: Selection | None = None
    context: EditContext | None = None
    surface: str = Field(default="", max_length=48)
    # Empty picks the AI identity bound to the caller or to the surface.
    identity_id: str = Field(default="", max_length=64)


@router.post("/edit")
async def edit(body: EditIn, request: Request) -> StreamingResponse:
    active = ai.active()
    provider, model = active["provider"], active["model"]
    principal = getattr(request.state, "principal", None)
    state = {
        "request": {
            "source": body.source,
            "language": body.language,
            "instruction": body.instruction,
            "selection": body.selection.model_dump() if body.selection else None,
            "tables": body.context.tables if body.context else [],
            "surface": body.surface or "editor",
            "identity_id": body.identity_id,
        },
        "principal": dict(principal) if principal else None,
        "require_bound_identity": getattr(request.state, "api_token_policy", None) is not None,
        "actor": principal["name"] if principal else settings.workspace_user,
        "provider": provider,
        "model": model,
        "reasoning_effort": active["reasoning_effort"],
    }

    async def gen():
        final: dict[str, Any] | None = None
        try:
            async for event in ai_graph.run_edit(state):
                if event.get("type") in ("done", "error"):
                    final = event
                yield f"data: {json.dumps(event)}\n\n"
        except Exception as exc:  # noqa: BLE001 — surface any spawn failure to the client
            final = {"type": "error", "message": str(exc)}
            yield f"data: {json.dumps(final)}\n\n"
        ai.record_usage(
            provider=provider,
            model=model,
            surface=body.surface,
            ok=bool(final and final.get("type") == "done"),
            usage=(final or {}).get("usage") or {},
            duration_ms=(final or {}).get("duration_ms") or 0,
        )

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
