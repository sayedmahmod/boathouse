"""Model connections and the external model registry."""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import signal
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from . import credentials, db
from .config import settings

PROTOCOL = "lakehouse.model.v1"
PRESETS = {
    "openrouter": ("OpenRouter", "openai", "https://openrouter.ai/api/v1"),
    "openai": ("OpenAI", "openai", "https://api.openai.com/v1"),
    "anthropic": ("Anthropic", "anthropic", "https://api.anthropic.com/v1"),
    "gemini": ("Google Gemini", "openai", "https://generativelanguage.googleapis.com/v1beta/openai"),
    "groq": ("Groq", "openai", "https://api.groq.com/openai/v1"),
    "mistral": ("Mistral", "openai", "https://api.mistral.ai/openai/v1"),
    "ollama": ("Ollama", "openai", "http://127.0.0.1:11434/v1"),
    "custom-openai": ("OpenAI compatible", "openai", ""),
    "custom-anthropic": ("Anthropic compatible", "anthropic", ""),
    "cli": ("Local CLI adapter", "cli", ""),
}
BUILTINS = {"codex": "Codex CLI", "claude": "Claude Code"}
_LIMIT = 1024 * 1024


def adapter_manifests() -> dict[str, dict]:
    directory = Path(os.getenv("LAKEHOUSE_ADAPTER_DIR") or Path(settings.state_db).parent / "adapters")
    adapters = {}
    for path in sorted(directory.glob("*.json")):
        try:
            if path.stat().st_size > 32768 or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,62}", path.stem):
                continue
            manifest = json.loads(path.read_text())
            argv = manifest["argv"]
            env = manifest.get("env", [])
            if (manifest["protocol"] != PROTOCOL or not isinstance(manifest["name"], str)
                    or not isinstance(argv, list) or not argv or not all(isinstance(arg, str) for arg in argv)
                    or not Path(argv[0]).is_absolute() or not Path(argv[0]).is_file() or not os.access(argv[0], os.X_OK)
                    or not isinstance(env, list) or not all(isinstance(key, str) for key in env)):
                continue
            adapters[path.stem] = manifest
        except (OSError, ValueError, TypeError, KeyError):
            continue
    return adapters


def connection(provider_id: str) -> dict | None:
    if provider_id in BUILTINS:
        return {"id": provider_id, "name": BUILTINS[provider_id], "preset": provider_id, "protocol": "builtin"}
    row = db.query_one("SELECT id, config FROM model_providers WHERE id = ?", (provider_id,))
    return {"id": row["id"], **db.loads(row["config"], {})} if row else None


def _public(provider: dict) -> dict:
    return {**{k: v for k, v in provider.items() if k != "credential"}, **credentials.public(provider.get("credential"))}


def list_connections() -> list[dict]:
    configured = [_public({"id": row["id"], **db.loads(row["config"], {})})
                  for row in db.query("SELECT id, config FROM model_providers ORDER BY created_at, id")]
    return [_public(connection(key)) for key in BUILTINS] + configured


def validate_base(value: str, *, local_http_only: bool = True) -> str:
    try:
        url = urlsplit(value.strip())
        port = url.port
    except ValueError as exc:
        raise ValueError("Enter a valid HTTP service URL") from exc
    if (url.scheme not in {"https", "http"} or not url.hostname or url.username or url.password
            or url.query or url.fragment or port == 0 or any(c.isspace() for c in value.strip())):
        raise ValueError("Enter a service URL without credentials, query parameters or fragments")
    if local_http_only and url.scheme == "http" and url.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Use HTTPS for remote providers")
    return url.geturl().rstrip("/")


def save_connection(body: dict, provider_id: str | None = None) -> dict:
    preset = body["preset"]
    name, protocol, default_url = PRESETS[preset]
    old = connection(provider_id) if provider_id else None
    if provider_id and (not old or provider_id in BUILTINS):
        raise KeyError(provider_id)
    if old and preset != old["preset"]:
        raise ValueError("Create a new connection to change the provider protocol")
    if protocol == "cli":
        if body["adapter"] not in adapter_manifests():
            raise ValueError("Install a trusted server-side adapter manifest first")
        if old and old.get("adapter") != body["adapter"]:
            raise ValueError("Create a new connection to select another adapter")
        config = {"adapter": body["adapter"]}
    else:
        endpoint = validate_base(body["base_url"] or default_url)
        if old and old.get("base_url") != endpoint:
            prior_secret = old.get("credential")
            if prior_secret and not any((body.get("secret"), body.get("credential_env"), body.get("clear_credential"))):
                raise ValueError("Replace or clear the credential when changing the endpoint")
        secret = credentials.update((old or {}).get("credential"), body.get("secret"), body.get("credential_env"), body.get("clear_credential", False))
        config = {"base_url": endpoint, "credential": secret}
    config.update(name=body["name"].strip() or name, preset=preset, protocol=protocol)
    provider_id = provider_id or db.new_id()
    db.execute("INSERT INTO model_providers (id, config, created_at) VALUES (?, ?, ?) "
               "ON CONFLICT(id) DO UPDATE SET config = excluded.config", (provider_id, db.dumps(config), db.now()))
    return _public({"id": provider_id, **config})


def remove_connection(provider_id: str) -> None:
    with db.transaction() as conn:
        if conn.execute("SELECT 1 FROM external_models WHERE provider_id = ?", (provider_id,)).fetchone():
            raise ValueError("Remove this connection’s registered models first")
        if not conn.execute("DELETE FROM model_providers WHERE id = ?", (provider_id,)).rowcount:
            raise KeyError(provider_id)


def models() -> list[dict]:
    return db.query("SELECT * FROM external_models ORDER BY name COLLATE NOCASE")


def model(model_id: str) -> dict | None:
    return db.query_one("SELECT * FROM external_models WHERE id = ?", (model_id,))


def register_model(body: dict) -> dict:
    name, upstream = body["name"].strip(), body["model"].strip()
    if not name or not upstream or any(c in upstream for c in ("\0", "\n", "\r")) or upstream.startswith("-"):
        raise ValueError("Enter a model name and a valid upstream model identifier")
    model_id = db.new_id()
    with db.transaction() as conn:
        if not connection(body["provider_id"]):
            raise ValueError("Choose an existing provider connection")
        if conn.execute("SELECT 1 FROM external_models WHERE provider_id = ? AND model = ?",
                        (body["provider_id"], upstream)).fetchone():
            raise ValueError("This model is already registered for the connection")
        conn.execute("INSERT INTO external_models VALUES (?, ?, ?, ?, ?, ?)",
                     (model_id, name, body["provider_id"], upstream, body["description"], db.now()))
    return model(model_id)


def _auth(provider: dict) -> dict[str, str]:
    secret = credentials.resolve(provider.get("credential"))
    if provider["protocol"] == "anthropic":
        return {"anthropic-version": "2023-06-01", **({"x-api-key": secret} if secret else {})}
    return {"Authorization": f"Bearer {secret}"} if secret else {}


async def _http(provider: dict, method: str, path: str, payload: dict | None = None) -> dict:
    async with httpx.AsyncClient(timeout=30, follow_redirects=False, trust_env=False) as client:
        try:
            async with client.stream(method, provider["base_url"] + path, headers=_auth(provider), json=payload) as response:
                if not response.is_success:
                    raise ValueError(f"The provider returned HTTP {response.status_code}")
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                    if len(data) > 4 * _LIMIT:
                        raise ValueError("The provider response exceeded 4 MiB")
                body = json.loads(data)
                if not isinstance(body, dict):
                    raise ValueError("The provider returned an unsupported response")
                return body
        except httpx.RequestError as exc:
            raise ValueError("Could not reach the model provider") from exc


async def discover(provider_id: str) -> list[dict]:
    provider = connection(provider_id)
    if not provider:
        raise KeyError(provider_id)
    if provider["protocol"] in {"openai", "anthropic"}:
        response = await _http(provider, "GET", "/models")
        return [{"id": item["id"], "name": item.get("display_name") or item.get("name") or item["id"]}
                for item in (response.get("data") or []) if isinstance(item, dict) and isinstance(item.get("id"), str)]
    if provider["protocol"] == "cli":
        adapter = adapter_manifests().get(provider["adapter"], {})
        return [{"id": item, "name": item} for item in adapter.get("models", []) if isinstance(item, str)]
    from .ai import KNOWN_MODELS
    return KNOWN_MODELS.get(provider_id, [])


def _count(value: Any) -> int:
    return max(0, min(value, 2**63 - 1)) if type(value) is int else 0


def _usage(data: dict, *, anthropic: bool = False) -> dict:
    data = data if isinstance(data, dict) else {}
    details = data.get("prompt_tokens_details")
    details = details if isinstance(details, dict) else {}
    cost = data.get("cost")
    return {
        "input_tokens": _count(data.get("input_tokens" if anthropic else "prompt_tokens")),
        "output_tokens": _count(data.get("output_tokens" if anthropic else "completion_tokens")),
        "cached_input_tokens": _count(data.get("cache_read_input_tokens") if anthropic else
                                      details.get("cached_tokens")),
        "cost_usd": cost if type(cost) in {int, float} and 0 <= cost < 1e12 and math.isfinite(cost) else None,
    }


async def _cli(adapter: dict, model_id: str, prompt: str) -> AsyncIterator[dict]:
    env = {key: os.environ[key] for key in {"PATH", "LANG", "LC_ALL", *adapter.get("env", [])} if key in os.environ}
    proc = await asyncio.create_subprocess_exec(
        *adapter["argv"], cwd=Path(adapter["argv"][0]).parent, env=env, start_new_session=True,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        limit=_LIMIT,
    )
    terminal = None
    output_size = 0
    events = 0
    try:
        async with asyncio.timeout(settings.ai_timeout_seconds):
            try:
                request = {"protocol": PROTOCOL, "type": "generate", "model": model_id, "prompt": prompt}
                proc.stdin.write((json.dumps(request) + "\n").encode())
                await proc.stdin.drain()
            finally:
                proc.stdin.close()
            async for line in proc.stdout:
                events += 1
                event = json.loads(line)
                if (events > 4096 or terminal is not None or not isinstance(event, dict)
                        or event.get("protocol") != PROTOCOL):
                    raise ValueError("Invalid CLI adapter event sequence")
                kind = event.get("type")
                if kind not in ("delta", "done", "error"):
                    raise ValueError("Invalid CLI adapter event type")
                field = {"delta": "text", "done": "output", "error": "message"}[kind]
                content = event.get(field)
                if not isinstance(content, str) or not content:
                    raise ValueError("Invalid CLI adapter event")
                if kind == "delta":
                    output_size += len(content.encode())
                    if output_size > _LIMIT:
                        raise ValueError("The CLI adapter output exceeded 1 MiB")
                    yield {"type": "delta", "text": content}
                else:
                    terminal = {"type": kind, field: content}
                    if kind == "done":
                        raw = event.get("usage")
                        raw = raw if isinstance(raw, dict) else {}
                        terminal["usage"] = {key: _count(raw.get(key)) for key in ("input_tokens", "output_tokens", "cached_input_tokens")}
            if await proc.wait() and (not terminal or terminal["type"] != "error"):
                raise ValueError("The CLI adapter exited unsuccessfully")
    except TimeoutError as exc:
        raise ValueError("The CLI adapter timed out") from exc
    finally:
        if proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await proc.wait()
    if not terminal:
        raise ValueError("The CLI adapter exited without a result")
    yield terminal


async def generate(provider: dict, model_id: str, prompt: str, reasoning_effort: str = "") -> AsyncIterator[dict]:
    started = time.monotonic()
    if provider["protocol"] == "builtin":
        from . import ai
        async for event in ai.stream_edit(provider=provider["id"], model=model_id, prompt=prompt,
                                          reasoning_effort=reasoning_effort):
            yield event
        return
    if provider["protocol"] == "cli":
        adapter = adapter_manifests().get(provider["adapter"])
        if not adapter:
            raise ValueError("The configured CLI adapter is unavailable")
        async for event in _cli(adapter, model_id, prompt):
            yield {**event, "duration_ms": int((time.monotonic() - started) * 1000)}
        return
    payload = {"model": model_id, "messages": [{"role": "user", "content": prompt}]}
    anthropic = provider["protocol"] == "anthropic"
    if anthropic:
        response = await _http(provider, "POST", "/messages", {**payload, "max_tokens": 4096})
        output = "".join(part["text"] for part in response.get("content") or []
                         if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str))
    else:
        response = await _http(provider, "POST", "/chat/completions", payload)
        choices = response.get("choices") or []
        message = choices[0].get("message") if isinstance(choices, list) and choices and isinstance(choices[0], dict) else None
        output = message.get("content") if isinstance(message, dict) else None
    if not isinstance(output, str) or not output.strip():
        raise ValueError("The model returned no text")
    yield {"type": "done", "output": output, "usage": _usage(response.get("usage") or {}, anthropic=anthropic),
           "duration_ms": int((time.monotonic() - started) * 1000)}
