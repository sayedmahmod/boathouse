"""Model serving: load registered model versions and answer scoring requests.

Each serving endpoint serves one or more Unity Catalog model versions with a
traffic split. A version's ``source`` must hold
an MLflow model (an ``MLmodel`` file plus artifacts). It is copied into a local
cache and loaded with ``mlflow.pyfunc`` inside the API process; requests to
``/api/serving-endpoints/<name>/invocations`` are scored against it.

Sources can be ``s3://bucket/prefix`` (read from the S3 gateway, signed when
``LAKEHOUSE_S3_ACCESS_KEY`` / ``LAKEHOUSE_S3_SECRET_KEY`` are set, otherwise
anonymously), ``file:///data/...`` (the open-lakehouse ``data`` directory that
the Spark containers mount at ``/data``) or an absolute local path.
"""
from __future__ import annotations

import hashlib
import logging
import math
import os
import random
import shutil
import threading
import time
from typing import Any

from . import db
from .config import settings

log = logging.getLogger("lakehouse.serving")

CACHE_DIR = os.path.join(os.path.dirname(settings.state_db), "serving-cache")
REQUEST_RETENTION_DAYS = 7

_lock = threading.Lock()
# endpoint name -> {"<entity>:<version>": loaded pyfunc model}
_models: dict[str, dict[str, Any]] = {}


class ServingError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


# ------------------------------------------------------------------ storage


def _data_root() -> str:
    """Host directory that the Spark containers see as /data."""
    return os.path.dirname(os.path.normpath(settings.warehouse_dir))


def local_path_for(source: str) -> str | None:
    """Host path for a file:// or absolute source, or None for remote sources."""
    if source.startswith("file://"):
        path = source[len("file://"):]
        if path.startswith("/data/") or path == "/data":
            return os.path.join(_data_root(), path[len("/data"):].lstrip("/"))
        return path
    if source.startswith("/"):
        return source
    return None


def _s3_client():
    import boto3
    from botocore import UNSIGNED
    from botocore.config import Config

    access = os.environ.get("LAKEHOUSE_S3_ACCESS_KEY", "")
    secret = os.environ.get("LAKEHOUSE_S3_SECRET_KEY", "")
    cfg = dict(
        request_checksum_calculation="when_required",
        response_checksum_validation="when_required",
        s3={"addressing_style": "path"},
    )
    if access and secret:
        return boto3.client(
            "s3", endpoint_url=settings.s3_endpoint, aws_access_key_id=access,
            aws_secret_access_key=secret, region_name="us-east-1", config=Config(**cfg),
        )
    return boto3.client("s3", endpoint_url=settings.s3_endpoint, region_name="us-east-1", config=Config(signature_version=UNSIGNED, **cfg))


def _download(source: str) -> str:
    """Copy an s3:// model directory into the cache; returns the local directory."""
    rest = source.split("://", 1)[1]
    bucket, _, prefix = rest.partition("/")
    prefix = prefix.rstrip("/") + "/"
    target = os.path.join(CACHE_DIR, hashlib.sha1(source.encode()).hexdigest()[:16])
    if os.path.exists(os.path.join(target, "MLmodel")):
        return target
    client = _s3_client()
    tmp = target + ".partial"
    shutil.rmtree(tmp, ignore_errors=True)
    count = 0
    for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
        for obj in page.get("Contents", []):
            rel = obj["Key"][len(prefix):]
            if not rel or rel.endswith("/"):
                continue
            dest = os.path.join(tmp, rel)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            client.download_file(bucket, obj["Key"], dest)
            count += 1
    if not count:
        raise ServingError(f"No files found under {source}.")
    shutil.rmtree(target, ignore_errors=True)
    os.replace(tmp, target)
    return target


def resolve_model_dir(source: str) -> str:
    if not source:
        raise ServingError("The model version has no source location.")
    local = local_path_for(source)
    if local is None:
        if not source.startswith(("s3://", "s3a://")):
            raise ServingError(f"Unsupported source '{source}': use s3://, file:// or an absolute path.")
        local = _download(source.replace("s3a://", "s3://", 1))
    if not os.path.isfile(os.path.join(local, "MLmodel")):
        raise ServingError(f"{source} is not an MLflow model: it has no MLmodel file.")
    return local


# ------------------------------------------------------------------- events


def record_event(endpoint: str, kind: str, message: str) -> None:
    db.execute(
        "INSERT INTO serving_events (id, endpoint, time, type, message) VALUES (?,?,?,?,?)",
        (db.new_id(), endpoint, db.now(), kind, message),
    )


def events(endpoint: str, limit: int = 200) -> list[dict[str, Any]]:
    return db.query("SELECT * FROM serving_events WHERE endpoint = ? ORDER BY time DESC LIMIT ?", (endpoint, limit))


def _set_state(endpoint: str, state: str, message: str = "") -> None:
    db.execute(
        "UPDATE serving_endpoints SET state = ?, state_message = ?, updated_at = ? WHERE name = ?",
        (state, message, db.now(), endpoint),
    )


# ------------------------------------------------------------------ loading


def _key(entity: dict[str, Any]) -> str:
    return f"{entity['entity_name']}:{entity['entity_version']}"


def _load(endpoint: str, entities: list[dict[str, Any]]) -> None:
    os.environ.setdefault("MLFLOW_DISABLE_AGENT_HINT", "1")
    try:
        import mlflow.pyfunc
    except ImportError:
        _set_state(endpoint, "FAILED", "MLflow is not installed in the API environment (pip install -r requirements.txt).")
        record_event(endpoint, "FAILED", "MLflow is not installed in the API environment.")
        return
    loaded: dict[str, Any] = {}
    try:
        for entity in entities:
            record_event(endpoint, "LOADING", f"Loading {entity['entity_name']} version {entity['entity_version']} from {entity['source']}.")
            model_dir = resolve_model_dir(entity["source"])
            loaded[_key(entity)] = mlflow.pyfunc.load_model(model_dir)
    except Exception as exc:  # noqa: BLE001 - any load failure marks the endpoint failed
        message = str(exc).splitlines()[0][:500] if str(exc) else exc.__class__.__name__
        _set_state(endpoint, "FAILED", message)
        record_event(endpoint, "FAILED", f"Model load failed: {message}")
        log.warning("serving endpoint %s failed to load: %s", endpoint, message)
        return
    row = db.query_one("SELECT state FROM serving_endpoints WHERE name = ?", (endpoint,))
    if not row or row["state"] == "STOPPED":
        return  # deleted or stopped while loading
    with _lock:
        _models[endpoint] = loaded
    _set_state(endpoint, "READY")
    record_event(endpoint, "READY", "The endpoint is ready to serve requests.")


def start_loading(endpoint: str, entities: list[dict[str, Any]]) -> None:
    _set_state(endpoint, "NOT_READY", "Loading served entities")
    threading.Thread(target=_load, args=(endpoint, entities), name=f"serving-{endpoint}", daemon=True).start()


def unload(endpoint: str) -> None:
    with _lock:
        _models.pop(endpoint, None)


def restore() -> None:
    """Load every endpoint that was not stopped (API start)."""
    for row in db.query("SELECT name, entities FROM serving_endpoints WHERE state != 'STOPPED'"):
        start_loading(row["name"], db.loads(row["entities"], []))
    cutoff = time.time() - REQUEST_RETENTION_DAYS * 86400
    db.execute("DELETE FROM serving_requests WHERE ts < ?", (cutoff,))


# ------------------------------------------------------------------ scoring


def _parse_input(body: dict[str, Any]):
    import pandas as pd

    if not isinstance(body, dict):
        raise ServingError("The request body must be a JSON object.")
    params = body.get("params")
    if "dataframe_split" in body:
        split = body["dataframe_split"]
        if not isinstance(split, dict) or "data" not in split:
            raise ServingError("dataframe_split needs 'data' (and usually 'columns').")
        return pd.DataFrame(split["data"], columns=split.get("columns"), index=split.get("index")), params
    if "dataframe_records" in body:
        return pd.DataFrame(body["dataframe_records"]), params
    if "instances" in body:
        data = body["instances"]
        if isinstance(data, list) and data and isinstance(data[0], dict):
            return pd.DataFrame(data), params
        return data, params
    if "inputs" in body:
        data = body["inputs"]
        if isinstance(data, dict):
            return pd.DataFrame(data), params
        if isinstance(data, list) and data and isinstance(data[0], dict):
            return pd.DataFrame(data), params
        return data, params
    raise ServingError("Send one of dataframe_split, dataframe_records, instances or inputs.")


def _jsonable(value: Any) -> Any:
    import numpy as np
    import pandas as pd

    if isinstance(value, pd.DataFrame):
        return value.to_dict(orient="records")
    if isinstance(value, pd.Series):
        return [_jsonable(v) for v in value.tolist()]
    if isinstance(value, np.ndarray):
        return [_jsonable(v) for v in value.tolist()]
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    return value


def invoke(endpoint: str, body: dict[str, Any]) -> dict[str, Any]:
    row = db.query_one("SELECT * FROM serving_endpoints WHERE name = ?", (endpoint,))
    if not row:
        raise ServingError(f"Serving endpoint '{endpoint}' does not exist.", 404)
    if row["state"] != "READY":
        raise ServingError(f"Serving endpoint '{endpoint}' is not ready (state {row['state']}).", 503)
    entities = db.loads(row["entities"], [])
    with _lock:
        loaded = dict(_models.get(endpoint, {}))
    if not loaded:
        raise ServingError(f"Serving endpoint '{endpoint}' has no loaded model.", 503)
    weights = [max(0, int(e.get("traffic_percentage", 0))) for e in entities]
    entity = random.choices(entities, weights=weights if sum(weights) else None)[0]
    model = loaded.get(_key(entity))
    started = time.perf_counter()
    status = 200
    try:
        data, params = _parse_input(body)
        try:
            result = model.predict(data, params=params) if params else model.predict(data)
        except Exception as exc:  # noqa: BLE001 - model errors are the caller's input problem
            raise ServingError(f"Model prediction failed: {str(exc).splitlines()[0][:500]}") from exc
        return {
            "predictions": _jsonable(result),
            "served_entity": entity.get("name") or f"{entity['entity_name'].split('.')[-1]}-{entity['entity_version']}",
        }
    except ServingError as exc:
        status = exc.status
        raise
    finally:
        db.execute(
            "INSERT INTO serving_requests (ts, endpoint, entity, latency_ms, status) VALUES (?,?,?,?,?)",
            (time.time(), endpoint, _key(entity), round((time.perf_counter() - started) * 1000, 2), status),
        )


def metrics(endpoint: str, minutes: int = 60) -> dict[str, Any]:
    """Requests, errors and latency per minute for the endpoint's Metrics tab."""
    now = time.time()
    start = now - minutes * 60
    rows = db.query(
        "SELECT ts, latency_ms, status FROM serving_requests WHERE endpoint = ? AND ts >= ? ORDER BY ts",
        (endpoint, start),
    )
    buckets: dict[int, list[dict[str, Any]]] = {}
    for r in rows:
        buckets.setdefault(int(r["ts"] // 60), []).append(r)
    points = []
    for minute in range(int(start // 60) + 1, int(now // 60) + 1):
        items = buckets.get(minute, [])
        lat = sorted(i["latency_ms"] for i in items)
        points.append({
            "ts": minute * 60,
            "requests": len(items),
            "errors": sum(1 for i in items if i["status"] >= 400),
            "latency_p50": lat[len(lat) // 2] if lat else None,
            "latency_max": lat[-1] if lat else None,
        })
    total = len(rows)
    return {
        "minutes": minutes,
        "total_requests": total,
        "total_errors": sum(1 for r in rows if r["status"] >= 400),
        "points": points,
    }
