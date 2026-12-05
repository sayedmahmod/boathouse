"""Unity Catalog OSS REST client.

UC is the source of truth for catalogs, schemas, tables, volumes, functions
and registered models. Everything here maps 1:1 onto its /api/2.1 surface.
"""
from __future__ import annotations

import logging
from typing import Any

import httpx

from . import compute_connections

log = logging.getLogger("lakehouse.uc")

API = "/api/2.1/unity-catalog"


class UCError(RuntimeError):
    def __init__(self, message: str, status: int = 500):
        super().__init__(message)
        self.status = status


def _client(config: dict) -> httpx.AsyncClient:
    headers = {"Accept": "application/json"}
    token = compute_connections.catalog_token(config)
    if token and token != "not_used":
        headers["Authorization"] = f"Bearer {token}"
    return httpx.AsyncClient(base_url=config["url"].rstrip("/"), headers=headers, timeout=15.0)


async def request(method: str, path: str, *, params: dict | None = None, json: Any = None, config: dict | None = None) -> Any:
    config = config or compute_connections.catalog_config()
    async with _client(config) as client:
        try:
            resp = await client.request(method, f"{API}{path}", params=params, json=json)
        except httpx.RequestError as exc:
            raise UCError("Unity Catalog is unreachable from the workspace API", 503) from exc
    if resp.status_code >= 400:
        detail = resp.text
        try:
            body = resp.json()
            detail = body.get("message") or body.get("error_code") or detail
        except Exception:
            pass
        raise UCError(detail, resp.status_code)
    if not resp.content:
        return None
    try:
        return resp.json()
    except ValueError:
        # Some successful UC responses (DELETE of a table or schema) carry a
        # body that is not a single JSON document; the status code is what
        # matters there.
        return None


async def _paged(path: str, key: str, params: dict | None = None) -> list[dict]:
    """Follow UC's next_page_token until the collection is exhausted."""
    out: list[dict] = []
    token: str | None = None
    for _ in range(50):  # hard stop; UC pages are large
        merged = dict(params or {})
        if token:
            merged["page_token"] = token
        body = await request("GET", path, params=merged) or {}
        out.extend(body.get(key) or [])
        token = body.get("next_page_token")
        if not token:
            break
    return out


async def list_catalogs() -> list[dict]:
    return await _paged("/catalogs", "catalogs")


async def probe_connection(config: dict) -> None:
    result = await request("GET", "/catalogs", config=config)
    if not isinstance(result, dict):
        raise UCError("The endpoint did not return a Unity Catalog catalog list.", 502)


async def get_catalog(name: str) -> dict:
    return await request("GET", f"/catalogs/{name}")


async def create_catalog(name: str, comment: str = "", storage_root: str | None = None) -> dict:
    payload: dict[str, Any] = {"name": name, "comment": comment}
    if storage_root:
        payload["storage_root"] = storage_root
    return await request("POST", "/catalogs", json=payload)


async def delete_catalog(name: str, force: bool = False) -> None:
    await request("DELETE", f"/catalogs/{name}", params={"force": str(force).lower()})


async def list_schemas(catalog: str) -> list[dict]:
    return await _paged("/schemas", "schemas", {"catalog_name": catalog})


async def get_schema(full_name: str) -> dict:
    return await request("GET", f"/schemas/{full_name}")


async def create_schema(catalog: str, name: str, comment: str = "", storage_root: str | None = None) -> dict:
    body: dict[str, Any] = {"catalog_name": catalog, "name": name, "comment": comment}
    if storage_root:
        body["storage_root"] = storage_root
    return await request("POST", "/schemas", json=body)


async def delete_schema(full_name: str, force: bool = False) -> None:
    await request("DELETE", f"/schemas/{full_name}", params={"force": str(force).lower()})


async def list_tables(catalog: str, schema: str) -> list[dict]:
    return await _paged("/tables", "tables", {"catalog_name": catalog, "schema_name": schema})


async def get_table(full_name: str) -> dict:
    return await request("GET", f"/tables/{full_name}")


async def delete_table(full_name: str) -> None:
    await request("DELETE", f"/tables/{full_name}")


async def list_volumes(catalog: str, schema: str) -> list[dict]:
    return await _paged("/volumes", "volumes", {"catalog_name": catalog, "schema_name": schema})


async def get_volume(full_name: str) -> dict:
    return await request("GET", f"/volumes/{full_name}")


async def list_functions(catalog: str, schema: str) -> list[dict]:
    return await _paged("/functions", "functions", {"catalog_name": catalog, "schema_name": schema})


async def get_function(full_name: str) -> dict:
    return await request("GET", f"/functions/{full_name}")


async def list_models(catalog: str, schema: str) -> list[dict]:
    return await _paged("/models", "registered_models", {"catalog_name": catalog, "schema_name": schema})


async def get_model(full_name: str) -> dict:
    return await request("GET", f"/models/{full_name}")


async def create_model(catalog: str, schema: str, name: str, comment: str = "") -> dict:
    return await request(
        "POST", "/models", json={"catalog_name": catalog, "schema_name": schema, "name": name, "comment": comment}
    )


async def delete_model(full_name: str) -> None:
    await request("DELETE", f"/models/{full_name}", params={"force": "true"})


async def list_model_versions(full_name: str) -> list[dict]:
    return await _paged(f"/models/{full_name}/versions", "model_versions")


async def create_model_version(
    catalog: str, schema: str, model: str, source: str, run_id: str = "", comment: str = ""
) -> dict:
    """Register a version and mark it READY.

    UC OSS creates versions as PENDING_REGISTRATION (the client is expected to
    upload artifacts first); the workspace only records where they live, so the
    version is finalized straight away."""
    version = await request(
        "POST",
        "/models/versions",
        json={
            "catalog_name": catalog,
            "schema_name": schema,
            "model_name": model,
            "source": source,
            "run_id": run_id or None,
            "comment": comment,
        },
    )
    full_name = f"{catalog}.{schema}.{model}"
    return await request(
        "PATCH",
        f"/models/{full_name}/versions/{version['version']}/finalize",
        json={"full_name": full_name, "version": version["version"]},
    )


async def update_model(full_name: str, comment: str | None = None, new_name: str | None = None) -> dict:
    body: dict[str, Any] = {"full_name": full_name}
    if comment is not None:
        body["comment"] = comment
    if new_name:
        body["new_name"] = new_name
    return await request("PATCH", f"/models/{full_name}", json=body)


async def get_model_version(full_name: str, version: int) -> dict:
    return await request("GET", f"/models/{full_name}/versions/{version}")


async def update_model_version(full_name: str, version: int, comment: str) -> dict:
    return await request(
        "PATCH", f"/models/{full_name}/versions/{version}", json={"full_name": full_name, "version": version, "comment": comment}
    )


async def delete_model_version(full_name: str, version: int) -> None:
    await request("DELETE", f"/models/{full_name}/versions/{version}")


async def list_external_locations() -> list[dict]:
    return await _paged("/external-locations", "external_locations")


async def list_credentials() -> list[dict]:
    return await _paged("/credentials", "credentials")


async def health() -> dict:
    url = compute_connections.catalog_config()["url"]
    try:
        catalogs = await list_catalogs()
        return {"reachable": True, "url": url, "catalog_count": len(catalogs)}
    except (UCError, ValueError) as exc:
        return {"reachable": False, "url": url, "error": str(exc)}
