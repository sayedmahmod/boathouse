"""Write-only workspace credentials. The encryption key lives outside SQLite."""
from __future__ import annotations

import fcntl
import os
import re
import stat
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from . import db


def _cipher() -> Fernet:
    configured = os.environ.get("LAKEHOUSE_INTEGRATION_KEY")
    if configured:
        try:
            return Fernet(configured.encode())
        except ValueError as exc:
            raise ValueError("LAKEHOUSE_INTEGRATION_KEY must be a Fernet key") from exc

    path = Path(db.settings.state_db).with_suffix(".integration-key")
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r+b") as key_file:
        if stat.S_IMODE(os.fstat(key_file.fileno()).st_mode) & 0o077:
            raise ValueError("Restrict the workspace integration key file to mode 0600")
        fcntl.flock(key_file, fcntl.LOCK_EX)
        key = key_file.read()
        if not key:
            key = Fernet.generate_key()
            key_file.write(key)
            key_file.flush()
            os.fsync(key_file.fileno())
    return Fernet(key)


def update(existing: dict | None, value: str | None, env: str | None, clear: bool = False) -> dict:
    if sum((bool(value), bool(env), clear)) > 1:
        raise ValueError("Choose one credential source")
    if clear:
        return {}
    if env:
        if not re.fullmatch(r"LAKEHOUSE_CRED_[A-Za-z0-9_]+", env):
            raise ValueError("Use a server environment variable beginning with LAKEHOUSE_CRED_")
        return {"env": env}
    if value:
        if any(c in value for c in ("\r", "\n", "\0")):
            raise ValueError("Credentials must fit on one line")
        return {"encrypted": _cipher().encrypt(value.encode()).decode()}
    return existing or {}


def resolve(credential: dict | None) -> str:
    if not credential:
        return ""
    if name := credential.get("env"):
        value = os.environ.get(name)
        if not value:
            raise ValueError(f"Set {name} on the workspace API host")
        return value
    try:
        return _cipher().decrypt(credential["encrypted"].encode()).decode()
    except (InvalidToken, KeyError) as exc:
        raise ValueError("The workspace integration key cannot open this credential") from exc


def public(credential: dict | None) -> dict:
    credential = credential or {}
    return {"has_credential": bool(credential), "credential_env": credential.get("env", "")}
