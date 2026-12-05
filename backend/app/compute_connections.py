"""Spark Connect targets and the workspace Unity Catalog connection."""
from __future__ import annotations

import os
import re
import socket
import subprocess
import threading
import time
from contextlib import contextmanager
from contextvars import ContextVar
from urllib.parse import quote, urlsplit

from . import credentials, db
from .config import settings
from .provider_connections import validate_base

CATALOG_KEY = "unity-catalog.connection"
DEFAULT_KEY = "compute.default"
ENV_TARGET = "workspace"
_target: ContextVar[dict | None] = ContextVar("compute_target", default=None)
_tunnels: dict[tuple[str, str], tuple[subprocess.Popen, int]] = {}
_lock = threading.Lock()
_LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def _setting(key: str) -> dict:
    row = db.query_one("SELECT value FROM app_settings WHERE key = ?", (key,))
    return db.loads(row["value"], {}) if row else {}


def _set(key: str, value: dict) -> None:
    db.execute("INSERT INTO app_settings VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE "
               "SET value = excluded.value, updated_at = excluded.updated_at",
               (key, db.dumps(value), db.now()))


def catalog_config() -> dict:
    config = _setting(CATALOG_KEY)
    if not config:
        return {"source": "environment", "url": settings.uc_url, "spark_url": "", "revision": ""}
    return {"source": "settings", **config}


def catalog_token(config: dict) -> str:
    return settings.uc_token if config["source"] == "environment" else credentials.resolve(config.get("credential"))


def public_catalog(config: dict | None = None) -> dict:
    config = config or catalog_config()
    return {**{k: v for k, v in config.items() if k != "credential"}, **credentials.public(config.get("credential"))}


def prepare_catalog(body: dict) -> dict:
    old = catalog_config()
    url = validate_base(body["url"], local_http_only=False)
    spark_url = validate_base(body["spark_url"] or url, local_http_only=False)
    if old.get("credential") and (url, spark_url) != (old["url"], old["spark_url"]):
        if not any((body.get("secret"), body.get("credential_env"), body.get("clear_credential"))):
            raise ValueError("Replace or clear the credential when changing catalog URLs")
    secret = credentials.update(old.get("credential"), body.get("secret"), body.get("credential_env"), body.get("clear_credential", False))
    if secret:
        validate_base(url)
        validate_base(spark_url)
    return {"source": "settings", "url": url, "spark_url": spark_url, "credential": secret, "revision": db.new_id()}


def save_catalog(config: dict) -> dict:
    _set(CATALOG_KEY, config)
    return public_catalog(config)


def reset_catalog() -> dict:
    db.execute("DELETE FROM app_settings WHERE key = ?", (CATALOG_KEY,))
    return public_catalog()


def _endpoint_label(endpoint: str) -> str:
    # Spark URLs can include bearer credentials as semicolon parameters.
    return endpoint.split(";", 1)[0].split("?", 1)[0].rstrip("/")


def get(target_id: str) -> dict:
    if target_id == ENV_TARGET:
        return {"id": ENV_TARGET, "name": "Local workspace Spark", "kind": "local", "transport": "connect",
                "endpoint": _endpoint_label(settings.spark_remote), "revision": ""}
    row = db.query_one("SELECT config FROM compute_targets WHERE id = ?", (target_id,))
    if not row:
        raise KeyError(target_id)
    return {"id": target_id, **db.loads(row["config"], {})}


def public(target: dict) -> dict:
    return {**{k: v for k, v in target.items() if k != "credential"}, **credentials.public(target.get("credential"))}


def default_id() -> str:
    return _setting(DEFAULT_KEY).get("id", ENV_TARGET)


def list_targets() -> dict:
    targets = [public(get(ENV_TARGET))] + [
        public({"id": row["id"], **db.loads(row["config"], {})})
        for row in db.query("SELECT id, config FROM compute_targets ORDER BY created_at, id")
    ]
    chosen = default_id()
    if not any(target["id"] == chosen for target in targets):
        chosen = ENV_TARGET
    return {"targets": targets, "default_id": chosen}


def set_default(target_id: str) -> None:
    get(target_id)
    _set(DEFAULT_KEY, {"id": target_id})


def active() -> dict:
    selected = _target.get()
    if selected:
        return selected
    try:
        return get(default_id())
    except KeyError:
        return get(ENV_TARGET)


@contextmanager
def using(target: dict):
    token = _target.set(target)
    try:
        yield
    finally:
        _target.reset(token)


def _host(target: str) -> str:
    if not re.fullmatch(r"(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9._-]{0,253}", target):
        raise ValueError("Enter an SSH host alias or user@hostname from the workspace API host")
    return target


def _direct(endpoint: str, secret: dict) -> str:
    try:
        url = urlsplit(endpoint.strip())
        port = url.port
    except ValueError as exc:
        raise ValueError("Enter a valid Spark Connect endpoint") from exc
    if (url.scheme != "sc" or not url.hostname or not port or url.username or url.password or url.query or url.fragment
            or url.path not in {"", "/", "/;use_ssl=true"} or any(c.isspace() for c in endpoint.strip())):
        raise ValueError("Use sc://hostname:port with optional /;use_ssl=true")
    tls = url.path.endswith(";use_ssl=true")
    if (url.hostname not in _LOOPBACK or secret) and not tls:
        raise ValueError("Remote endpoints and bearer credentials require /;use_ssl=true")
    return url.geturl()


def save_target(body: dict, target_id: str | None = None) -> dict:
    if target_id == ENV_TARGET:
        raise KeyError(target_id)
    old = get(target_id) if target_id else {}
    if not body["name"].strip():
        raise ValueError("Enter a name for this compute target")
    config = {"name": body["name"].strip(), "kind": body["kind"], "transport": body["transport"], "revision": db.new_id()}
    if body["transport"] == "ssh":
        config.update(ssh_target=_host(body["ssh_target"].strip()), ssh_port=body["ssh_port"], remote_port=body["remote_port"])
    else:
        endpoint = body["endpoint"].strip()
        if old.get("credential") and old.get("endpoint") != endpoint:
            if not any((body.get("secret"), body.get("credential_env"), body.get("clear_credential"))):
                raise ValueError("Replace or clear the credential when changing the endpoint")
        secret = credentials.update(old.get("credential"), body.get("secret"), body.get("credential_env"), body.get("clear_credential", False))
        config.update(endpoint=_direct(endpoint, secret), credential=secret)
    target_id = target_id or db.new_id()
    db.execute("INSERT INTO compute_targets (id, config, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config",
               (target_id, db.dumps(config), db.now()))
    return public({"id": target_id, **config})


def delete(target_id: str) -> None:
    with db.transaction() as conn:
        if target_id == default_id():
            raise ValueError("Set a different workspace default first")
        if not conn.execute("DELETE FROM compute_targets WHERE id = ?", (target_id,)).rowcount:
            raise KeyError(target_id)


def _ssh_endpoint(target: dict) -> str:
    key = target["id"], target["revision"]
    with _lock:
        prior = _tunnels.get(key)
        if prior and prior[0].poll() is None:
            return f"sc://127.0.0.1:{prior[1]}"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        args = [
            "ssh", "-N", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", "ExitOnForwardFailure=yes", "-o", "PermitLocalCommand=no", "-o", "ConnectTimeout=5",
            "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3",
            "-L", f"127.0.0.1:{port}:127.0.0.1:{target['remote_port']}",
        ]
        if target.get("ssh_port"):
            args.extend(["-p", str(target["ssh_port"])])
        if ssh_config := os.environ.get("LAKEHOUSE_SSH_CONFIG"):
            args[1:1] = ["-F", ssh_config]
        proc = subprocess.Popen([*args, target["ssh_target"]], stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            until = time.monotonic() + 8
            while time.monotonic() < until and proc.poll() is None:
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                        _tunnels[key] = (proc, port)
                        return f"sc://127.0.0.1:{port}"
                except OSError:
                    time.sleep(0.1)
        except BaseException:
            _stop(proc)
            raise
        _stop(proc)
    raise ValueError("SSH tunnel unavailable. Check the host key, SSH agent, host alias and port forwarding.")


def _stop(proc: subprocess.Popen) -> None:
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def stop_tunnels() -> None:
    with _lock:
        for proc, _ in _tunnels.values():
            _stop(proc)
        _tunnels.clear()


def endpoint(target: dict) -> str:
    if target["id"] == ENV_TARGET:
        return settings.spark_remote
    if target["transport"] == "ssh":
        return _ssh_endpoint(target)
    base = target["endpoint"]
    if secret := credentials.resolve(target.get("credential")):
        return f"{base};token={quote(secret, safe='')}"
    return base


def label(target: dict) -> str:
    return target["ssh_target"] if target["transport"] == "ssh" else _endpoint_label(target["endpoint"])
