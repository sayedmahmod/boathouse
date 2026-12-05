"""Workspace integration settings and external model registry."""
from __future__ import annotations

import asyncio
import io
import tarfile
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .. import compute_connections as compute, db, provider_connections as models, spark, uc

router = APIRouter(prefix="/integrations", tags=["integrations"])


class CredentialIn(BaseModel):
    secret: str | None = Field(default=None, max_length=8192, repr=False)
    credential_env: str | None = Field(default=None, max_length=128)
    clear_credential: bool = False


class ProviderIn(CredentialIn):
    name: str = Field(default="", max_length=100)
    preset: Literal["openrouter", "openai", "anthropic", "gemini", "groq", "mistral",
                    "ollama", "custom-openai", "custom-anthropic", "cli"]
    base_url: str = Field(default="", max_length=1200)
    adapter: str = Field(default="", max_length=64)


class ModelIn(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=100)]
    provider_id: Annotated[str, Field(min_length=1, max_length=64)]
    model: Annotated[str, Field(min_length=1, max_length=250)]
    description: str = Field(default="", max_length=2000)


class PromptIn(BaseModel):
    prompt: Annotated[str, Field(min_length=1, max_length=32768)]


class ComputeIn(CredentialIn):
    name: Annotated[str, Field(min_length=1, max_length=100)]
    kind: Literal["local", "ssh", "aws", "azure", "gcp"]
    transport: Literal["connect", "ssh"]
    endpoint: str = Field(default="", max_length=1000)
    ssh_target: str = Field(default="", max_length=256)
    ssh_port: int | None = Field(default=None, ge=1, le=65535)
    remote_port: int = Field(default=15002, ge=1, le=65535)


class CatalogIn(CredentialIn):
    url: Annotated[str, Field(min_length=1, max_length=1000)]
    spark_url: str = Field(default="", max_length=1000)


def _operate(fn, *args):
    try:
        return fn(*args)
    except KeyError as exc:
        raise HTTPException(404, "Connection not found") from exc
    except (ValueError, OSError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/providers")
async def providers():
    return {"providers": models.list_connections(), "adapters": [
        {"id": key, "name": item["name"]} for key, item in models.adapter_manifests().items()
    ]}


@router.post("/providers", status_code=201)
async def add_provider(body: ProviderIn):
    return _operate(models.save_connection, body.model_dump())


@router.put("/providers/{provider_id}")
async def edit_provider(provider_id: str, body: ProviderIn):
    return _operate(models.save_connection, body.model_dump(), provider_id)


@router.delete("/providers/{provider_id}", status_code=204)
async def delete_provider(provider_id: str):
    _operate(models.remove_connection, provider_id)
    return Response(status_code=204)


@router.get("/providers/{provider_id}/models")
async def provider_models(provider_id: str):
    try:
        return await models.discover(provider_id)
    except KeyError as exc:
        raise HTTPException(404, "Connection not found") from exc
    except ValueError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/models")
async def external_models():
    return models.models()


@router.post("/models", status_code=201)
async def add_external_model(body: ModelIn):
    return _operate(models.register_model, body.model_dump())


@router.delete("/models/{model_id}", status_code=204)
async def remove_external_model(model_id: str):
    with db.transaction() as conn:
        if not conn.execute("DELETE FROM external_models WHERE id = ?", (model_id,)).rowcount:
            raise HTTPException(404, "Model not found")
    return Response(status_code=204)


@router.post("/models/{model_id}/generate")
async def generate_external_model(model_id: str, body: PromptIn):
    entry = models.model(model_id)
    provider = models.connection(entry["provider_id"]) if entry else None
    if not entry or not provider:
        raise HTTPException(404, "Model not found")
    try:
        from .. import ai
        async for event in models.generate(provider, entry["model"], body.prompt):
            if event["type"] in {"done", "error"}:
                ok = event["type"] == "done"
                ai.record_usage(provider=provider["id"], model=entry["model"], surface="model-registry",
                                ok=ok, usage=event.get("usage") or {}, duration_ms=event.get("duration_ms") or 0)
                if ok:
                    return {key: event[key] for key in ("output", "usage", "duration_ms") if key in event}
                raise HTTPException(502, event["message"])
    except (ValueError, OSError) as exc:
        raise HTTPException(502, str(exc)) from exc
    raise HTTPException(502, "The model returned no result")


@router.get("/compute")
async def compute_targets():
    return compute.list_targets()


@router.post("/compute", status_code=201)
async def create_compute(body: ComputeIn):
    return _operate(compute.save_target, body.model_dump())


@router.put("/compute/{target_id}")
async def edit_compute(target_id: str, body: ComputeIn):
    return _operate(compute.save_target, body.model_dump(), target_id)


@router.delete("/compute/{target_id}", status_code=204)
async def remove_compute(target_id: str):
    _operate(compute.delete, target_id)
    return Response(status_code=204)


@router.post("/compute/{target_id}/test")
async def test_compute(target_id: str):
    target = _operate(compute.get, target_id)
    with compute.using(target):
        return await asyncio.to_thread(spark.health, 15, True)


@router.put("/compute/{target_id}/default")
async def choose_compute(target_id: str):
    target = _operate(compute.get, target_id)
    with compute.using(target):
        probe = await asyncio.to_thread(spark.health, 15, True)
    if not probe["reachable"]:
        raise HTTPException(502, probe["error"])
    _operate(compute.set_default, target_id)
    return compute.list_targets()


@router.get("/catalog")
async def catalog_connection():
    return compute.public_catalog()


@router.put("/catalog")
async def update_catalog_connection(body: CatalogIn):
    config = _operate(compute.prepare_catalog, body.model_dump())
    try:
        await uc.probe_connection(config)
    except (uc.UCError, ValueError) as exc:
        raise HTTPException(502, str(exc)) from exc
    return compute.save_catalog(config)


@router.delete("/catalog")
async def reset_catalog_connection():
    return compute.reset_catalog()


_KIT_FILES = {
    "compose.yaml", "spark-connect", "deploy.sh", "README.md", "env.example",
}
_ROOT = Path(__file__).resolve().parents[3]


@router.get("/kit/{filename}")
async def download_compute_kit(filename: str):
    if filename not in _KIT_FILES:
        raise HTTPException(404, "Compute kit file not found")
    path = _ROOT / "compute-kit" / filename
    return FileResponse(path, filename=filename, media_type="application/octet-stream")


@router.get("/compute-kit.tar.gz")
async def compute_kit_archive():
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name in sorted(_KIT_FILES):
            archive.add(_ROOT / "compute-kit" / name, arcname=f"compute-kit/{name}")
    return Response(buffer.getvalue(), media_type="application/gzip",
                    headers={"Content-Disposition": 'attachment; filename="boathouse-compute-kit.tar.gz"'})


@router.get("/adapter-docs/{filename}")
async def adapter_docs(filename: str):
    if filename not in {"PROTOCOL.md", "AGENTS.md", "example.py", "protocol.schema.json"}:
        raise HTTPException(404, "Adapter file not found")
    return FileResponse(_ROOT / "model-adapters" / filename, filename=filename, media_type="application/octet-stream")
