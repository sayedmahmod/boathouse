"""Landing-zone file management for the Data Ingestion page.

Uploaded files land in a directory that every Spark container also sees (the
open-lakehouse repo's ./data is mounted at /data), so a statement such as
``CREATE TEMPORARY VIEW src USING csv OPTIONS (path 'file:///data/landing/x.csv')``
can read them straight away. Uploads are sent as the raw request body to keep
the API free of a multipart dependency.
"""
from __future__ import annotations

import os
import re
import tempfile
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from ..config import settings

router = APIRouter(prefix="/ingestion", tags=["ingestion"])

# Spark skips files whose names start with "_" or "." when it lists a
# directory, so such names would upload fine and then silently read as empty.
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")
_FORMATS = {
    "csv": "csv",
    "tsv": "csv",
    "txt": "text",
    "json": "json",
    "jsonl": "json",
    "ndjson": "json",
    "parquet": "parquet",
    "orc": "orc",
    "avro": "avro",
}
_CHUNK = 1 << 20


def _root() -> str:
    return os.path.abspath(settings.landing_dir)


def _check_name(name: str) -> str:
    if not _NAME.match(name) or ".." in name:
        raise HTTPException(
            400,
            "File names may contain letters, digits, '.', '_' and '-', and must start with a letter or digit "
            "(Spark ignores files that start with '_' or '.').",
        )
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in _FORMATS:
        raise HTTPException(400, f"Unsupported file type '.{ext}'. Supported: {', '.join(sorted(_FORMATS))}.")
    return os.path.join(_root(), name)


def _describe(name: str, path: str) -> dict[str, Any]:
    stat = os.stat(path)
    ext = name.rsplit(".", 1)[-1].lower()
    return {
        "name": name,
        "size": stat.st_size,
        "modified": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
        "format": _FORMATS.get(ext, "text"),
        "delimiter": "\t" if ext == "tsv" else None,
        "spark_path": f"{settings.landing_spark_path.rstrip('/')}/{name}",
    }


@router.get("/files")
def list_files() -> dict[str, Any]:
    root = _root()
    files: list[dict[str, Any]] = []
    exists = os.path.isdir(root)
    if exists:
        for entry in sorted(os.scandir(root), key=lambda e: e.name.lower()):
            if not entry.is_file() or entry.name.startswith((".", "_")):
                continue
            ext = entry.name.rsplit(".", 1)[-1].lower() if "." in entry.name else ""
            if ext not in _FORMATS:
                continue
            files.append(_describe(entry.name, entry.path))
    return {
        "directory": root,
        "spark_root": settings.landing_spark_path,
        "exists": exists,
        "max_upload_mb": settings.max_upload_mb,
        "files": files,
    }


@router.put("/files/{name}")
async def upload(name: str, request: Request, overwrite: bool = False) -> dict[str, Any]:
    target = _check_name(name)
    if os.path.exists(target) and not overwrite:
        raise HTTPException(409, f"{name} already exists in the landing zone.")
    root = _root()
    try:
        os.makedirs(root, exist_ok=True)
    except OSError as exc:
        raise HTTPException(500, f"Cannot create the landing directory {root}: {exc}") from exc
    limit = settings.max_upload_mb * 1024 * 1024
    written = 0
    # Write to a temp file in the same directory and rename, so Spark never
    # sees a half-written file.
    fd, tmp = tempfile.mkstemp(prefix=".upload-", dir=root)
    try:
        with os.fdopen(fd, "wb") as out:
            async for chunk in request.stream():
                written += len(chunk)
                if written > limit:
                    raise HTTPException(413, f"Upload exceeds {settings.max_upload_mb} MB.")
                out.write(chunk)
        if written == 0:
            raise HTTPException(400, "The uploaded file is empty.")
        os.replace(tmp, target)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return _describe(name, target)


@router.delete("/files/{name}")
def delete_file(name: str) -> dict[str, str]:
    target = _check_name(name)
    if not os.path.isfile(target):
        raise HTTPException(404, f"{name} is not in the landing zone.")
    os.unlink(target)
    # macOS writes AppleDouble companions on non-HFS volumes.
    companion = os.path.join(_root(), "._" + name)
    if os.path.exists(companion):
        try:
            os.unlink(companion)
        except OSError:
            pass
    return {"status": "deleted"}
