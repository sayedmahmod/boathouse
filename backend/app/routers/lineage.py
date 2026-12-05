"""Table lineage derived from executed SQL.

Unity Catalog OSS records no lineage, so we build it from query history: every
statement that reads from one table and writes to another contributes an edge.
"""
from __future__ import annotations

import asyncio
import re
from typing import Any

from fastapi import APIRouter

from .. import db, spark, uc

router = APIRouter(prefix="/lineage", tags=["lineage"])

_WRITE = re.compile(
    r"\b(?:insert\s+into|insert\s+overwrite(?:\s+table)?|create\s+(?:or\s+replace\s+)?"
    r"(?:table|view)(?:\s+if\s+not\s+exists)?|merge\s+into|update)\s+"
    r"([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*){0,2})",
    re.I,
)


# Temporary views over files, as the Data Ingestion page writes them:
#   CREATE OR REPLACE TEMPORARY VIEW v USING csv OPTIONS (path '...', ...)
_TEMP_VIEW = re.compile(
    r"\bcreate\s+(?:or\s+replace\s+)?(?:global\s+)?temp(?:orary)?\s+view\s+`?([A-Za-z_][\w]*)`?"
    r"(?:\s+using\s+\w+\s+options\s*\((?P<options>[^)]*)\))?",
    re.I,
)
_PATH_OPTION = re.compile(r"\bpath\s*=?\s*'((?:[^'\\]|\\.)*)'", re.I)


def _temp_views(sql: str) -> dict[str, str | None]:
    """Temporary views a statement defines, mapped to the file path they read
    (None for views over a query)."""
    views: dict[str, str | None] = {}
    for match in _TEMP_VIEW.finditer(sql):
        path = None
        if match.group("options"):
            found = _PATH_OPTION.search(match.group("options"))
            path = found.group(1) if found else None
        views[match.group(1).lower()] = path
    return views


def _edges() -> tuple[list[dict[str, Any]], set[str]]:
    edges: dict[tuple[str, str], dict[str, Any]] = {}
    nodes: set[str] = set()

    rows = db.query(
        "SELECT id, sql, started_at, status FROM query_history WHERE status = 'FINISHED'"
        " AND COALESCE(statement_type, '') != 'PYTHON'"
        " ORDER BY started_at DESC LIMIT 2000"
    )
    # Oldest first, so each statement sees the temporary views defined before
    # it (scripts are recorded one statement per row).
    views: dict[str, str | None] = {}
    for row in reversed(rows):
        sql = row["sql"]
        views.update(_temp_views(sql))
        target_match = _WRITE.search(spark.strip_comments(sql))
        if not target_match:
            continue
        target = target_match.group(1)
        sources = []
        for name in spark.referenced_tables(sql):
            if name.lower() == target.lower():
                continue
            if name.lower() in views:
                # A view over files becomes its file path; a view over a
                # query is an implementation detail with no lineage of its own.
                if views[name.lower()]:
                    sources.append(views[name.lower()])
                continue
            sources.append(name)
        nodes.add(target)
        for source in sources:
            nodes.add(source)
            key = (source, target)
            entry = edges.setdefault(
                key,
                {"source": source, "target": target, "count": 0, "last_seen": row["started_at"], "query_id": row["id"]},
            )
            entry["count"] += 1
            if row["started_at"] > entry["last_seen"]:
                entry["last_seen"] = row["started_at"]
                entry["query_id"] = row["id"]
    return list(edges.values()), nodes


async def _existing_tables() -> set[str] | None:
    """Lower-cased full names of every table and view in Unity Catalog, or
    None when the catalog cannot be listed (then nothing is filtered)."""
    try:
        catalogs = await uc.list_catalogs()
        schema_lists = await asyncio.gather(*(uc.list_schemas(c["name"]) for c in catalogs))
        pairs = [(c["name"], s["name"]) for c, schemas in zip(catalogs, schema_lists) for s in schemas]
        table_lists = await asyncio.gather(*(uc.list_tables(c, s) for c, s in pairs))
    except uc.UCError:
        return None
    return {
        f"{c}.{s}.{t['name']}".lower()
        for (c, s), tables in zip(pairs, table_lists)
        for t in tables
    }


def _alive(name: str, existing: set[str] | None) -> bool:
    # Only fully qualified names can be checked; history may also hold
    # unqualified names and temporary views, which are kept as they are.
    if existing is None or "://" in name or name.count(".") != 2:
        return True
    return name.lower() in existing


async def _live_edges() -> tuple[list[dict[str, Any]], set[str]]:
    """Edges whose tables still exist: lineage of dropped tables is history,
    not the current data flow."""
    edges, nodes = _edges()
    existing = await _existing_tables()
    edges = [e for e in edges if _alive(e["source"], existing) and _alive(e["target"], existing)]
    linked = {e["source"] for e in edges} | {e["target"] for e in edges}
    # A file is only interesting as the source of a table that still exists.
    nodes = {n for n in nodes if _alive(n, existing) and ("://" not in n or n in linked)}
    return edges, nodes


@router.get("/graph")
async def graph() -> dict[str, Any]:
    edges, nodes = await _live_edges()
    return {
        "nodes": [{"id": n, "name": n.split(".")[-1], "full_name": n} for n in sorted(nodes)],
        "edges": edges,
    }


@router.get("/table/{full_name}")
async def table_lineage(full_name: str) -> dict[str, Any]:
    """Upstream and downstream neighbours of one table."""
    edges, _ = await _live_edges()
    full = full_name.lower()

    def matches(name: str) -> bool:
        # A qualified name must match exactly; tables in other schemas often
        # share a short name (bronze.orders vs. silver.orders). Statements
        # that used a bare or schema-only name match by suffix.
        name = name.lower()
        if name.count(".") == 2:
            return name == full
        return full.endswith("." + name)

    upstream = [e for e in edges if matches(e["target"])]
    downstream = [e for e in edges if matches(e["source"])]
    return {
        "table": full_name,
        "upstream": upstream,
        "downstream": downstream,
        "has_lineage": bool(upstream or downstream),
    }
