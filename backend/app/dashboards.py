"""Read the published version of a dashboard from its stored definition."""
from __future__ import annotations

from typing import Any

from . import db


def published_definition(row: dict[str, Any]) -> dict[str, Any] | None:
    if not row["is_published"]:
        return None
    if row["publication"] is not None:
        return db.loads(row["publication"], None)
    return {
        "name": row["name"],
        "description": row["description"],
        "widgets": db.loads(row["widgets"], []),
        "datasets": db.loads(row["datasets"], []),
    }
