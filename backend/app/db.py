"""SQLite-backed workspace state.

Everything the lakehouse itself cannot store — saved queries, query history,
notebooks, dashboards, jobs and their runs, alerts — lives here. Unity Catalog
and Spark remain the source of truth for data; this is workspace metadata only.
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterable

from .config import settings

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS saved_queries (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sql TEXT NOT NULL,
    folder_id TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS query_history (
    id TEXT PRIMARY KEY,
    sql TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    duration_ms INTEGER,
    row_count INTEGER,
    error TEXT,
    source TEXT NOT NULL DEFAULT 'editor',
    source_id TEXT,
    statement_type TEXT,
    referenced_tables TEXT NOT NULL DEFAULT '[]',
    spark_job_ids TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_history_started ON query_history(started_at DESC);

CREATE TABLE IF NOT EXISTS notebooks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    folder_id TEXT,
    cells TEXT NOT NULL DEFAULT '[]',
    default_language TEXT NOT NULL DEFAULT 'sql',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS dashboards (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    folder_id TEXT,
    widgets TEXT NOT NULL DEFAULT '[]',
    datasets TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0,
    is_published INTEGER NOT NULL DEFAULT 1,
    publication TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tasks TEXT NOT NULL DEFAULT '[]',
    schedule TEXT,
    paused INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_run_at TEXT,
    next_run_at TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    parameters TEXT NOT NULL DEFAULT '[]',
    max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
    timeout_seconds INTEGER NOT NULL DEFAULT 0,
    queue_enabled INTEGER NOT NULL DEFAULT 1,
    continuous INTEGER NOT NULL DEFAULT 0,
    notifications TEXT NOT NULL DEFAULT '{}',
    health TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS job_runs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    run_number INTEGER NOT NULL,
    status TEXT NOT NULL,
    trigger TEXT NOT NULL DEFAULT 'manual',
    started_at TEXT NOT NULL,
    ended_at TEXT,
    duration_ms INTEGER,
    task_runs TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    trigger_params TEXT NOT NULL DEFAULT '{}',
    repair_count INTEGER NOT NULL DEFAULT 0,
    queued_at TEXT,
    end_state_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_job ON job_runs(job_id, run_number DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status ON job_runs(status, started_at DESC);

CREATE TABLE IF NOT EXISTS task_values (
    run_id TEXT NOT NULL,
    task_key TEXT NOT NULL,
    name TEXT NOT NULL,
    value TEXT,
    set_at TEXT NOT NULL,
    PRIMARY KEY (run_id, task_key, name)
);

CREATE TABLE IF NOT EXISTS pipelines (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    target_catalog TEXT NOT NULL DEFAULT '',
    target_schema TEXT NOT NULL DEFAULT '',
    datasets TEXT NOT NULL DEFAULT '[]',
    configuration TEXT NOT NULL DEFAULT '{}',
    development INTEGER NOT NULL DEFAULT 1,
    continuous INTEGER NOT NULL DEFAULT 0,
    schedule TEXT,
    paused INTEGER NOT NULL DEFAULT 1,
    notifications TEXT NOT NULL DEFAULT '{}',
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_update_at TEXT,
    next_run_at TEXT
);

CREATE TABLE IF NOT EXISTS pipeline_updates (
    id TEXT PRIMARY KEY,
    pipeline_id TEXT NOT NULL,
    update_number INTEGER NOT NULL,
    status TEXT NOT NULL,
    cause TEXT NOT NULL DEFAULT 'manual',
    full_refresh INTEGER NOT NULL DEFAULT 0,
    refresh_selection TEXT NOT NULL DEFAULT '[]',
    development INTEGER NOT NULL DEFAULT 1,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    duration_ms INTEGER,
    datasets TEXT NOT NULL DEFAULT '[]',
    events TEXT NOT NULL DEFAULT '[]',
    error TEXT
);
CREATE INDEX IF NOT EXISTS idx_pipeline_updates ON pipeline_updates(pipeline_id, update_number DESC);

CREATE TABLE IF NOT EXISTS notification_log (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    event TEXT NOT NULL,
    subject_kind TEXT NOT NULL DEFAULT '',
    subject_id TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    payload TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_notification_log ON notification_log(created_at DESC);

CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sql TEXT NOT NULL,
    column_name TEXT NOT NULL DEFAULT '',
    operator TEXT NOT NULL DEFAULT '>',
    threshold TEXT NOT NULL DEFAULT '0',
    schedule TEXT,
    paused INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'unknown',
    last_checked_at TEXT,
    last_triggered_at TEXT,
    last_value TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
    id TEXT PRIMARY KEY,
    alert_id TEXT NOT NULL,
    state TEXT NOT NULL,
    value TEXT,
    checked_at TEXT NOT NULL,
    error TEXT
);
CREATE INDEX IF NOT EXISTS idx_alert_events ON alert_events(alert_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS table_comments (
    full_name TEXT PRIMARY KEY,
    comment TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recents (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    name TEXT NOT NULL,
    href TEXT NOT NULL,
    visited_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recents ON recents(visited_at DESC);

-- View counts per workspace object (the "Popular" filter of listing pages).
CREATE TABLE IF NOT EXISTS object_views (
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    views INTEGER NOT NULL DEFAULT 0,
    last_viewed TEXT NOT NULL,
    PRIMARY KEY (kind, object_id)
);

CREATE TABLE IF NOT EXISTS notebook_outputs (
    notebook_id TEXT NOT NULL,
    cell_id TEXT NOT NULL,
    result TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (notebook_id, cell_id)
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_providers (
    id TEXT PRIMARY KEY,
    config TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS external_models (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (provider_id, model)
);

CREATE TABLE IF NOT EXISTS compute_targets (
    id TEXT PRIMARY KEY,
    config TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_usage (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    surface TEXT NOT NULL DEFAULT '',
    ok INTEGER NOT NULL DEFAULT 1,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL,
    duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ai_usage ON ai_usage(created_at DESC);

CREATE TABLE IF NOT EXISTS compute_events (
    id TEXT PRIMARY KEY,
    time TEXT NOT NULL,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_compute_events ON compute_events(time DESC);

-- Model metadata Unity Catalog OSS has no API for: favorites, tags, aliases.
CREATE TABLE IF NOT EXISTS model_meta (
    full_name TEXT PRIMARY KEY,
    favorite INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '{}'
);

-- Runs of a model's deployment job, one row per model version and run.
CREATE TABLE IF NOT EXISTS model_deployments (
    run_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    version INTEGER NOT NULL,
    job_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_deployments ON model_deployments(full_name, version, created_at DESC);

-- Model serving endpoints (see serving.py).
CREATE TABLE IF NOT EXISTS serving_endpoints (
    name TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '{}',
    entities TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL DEFAULT 'NOT_READY',
    state_message TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS serving_events (
    id TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL,
    time TEXT NOT NULL,
    type TEXT NOT NULL,
    message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_serving_events ON serving_events(endpoint, time DESC);

CREATE TABLE IF NOT EXISTS serving_requests (
    ts REAL NOT NULL,
    endpoint TEXT NOT NULL,
    entity TEXT NOT NULL,
    latency_ms REAL NOT NULL,
    status INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_serving_requests ON serving_requests(endpoint, ts);

CREATE TABLE IF NOT EXISTS model_aliases (
    full_name TEXT NOT NULL,
    alias TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (full_name, alias)
);

CREATE TABLE IF NOT EXISTS compute_samples (
    ts REAL PRIMARY KEY,
    data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS governance_principals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN ('user', 'service')),
    enabled INTEGER NOT NULL DEFAULT 1,
    is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin = 0 OR kind = 'user'),
    password_hash TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS governance_roles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    description TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS governance_members (
    principal_id TEXT REFERENCES governance_principals(id) ON DELETE CASCADE,
    role_id TEXT REFERENCES governance_roles(id) ON DELETE CASCADE,
    PRIMARY KEY (principal_id, role_id)
);
CREATE TABLE IF NOT EXISTS governance_credentials (
    id TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL REFERENCES governance_principals(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('session', 'token')),
    digest TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_governance_credentials_principal ON governance_credentials(principal_id);
CREATE TABLE IF NOT EXISTS governance_grants (
    id TEXT PRIMARY KEY,
    principal_id TEXT REFERENCES governance_principals(id) ON DELETE CASCADE,
    role_id TEXT REFERENCES governance_roles(id) ON DELETE CASCADE,
    level TEXT NOT NULL CHECK(level IN ('catalog', 'schema', 'table', 'job')),
    path TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    privilege TEXT NOT NULL CHECK(
        (level = 'job' AND privilege = 'run') OR (level != 'job' AND privilege IN ('browse', 'select'))
    ),
    created_at TEXT NOT NULL,
    CHECK((principal_id IS NULL) != (role_id IS NULL)),
    UNIQUE (principal_id, level, resource_id, privilege),
    UNIQUE (role_id, level, resource_id, privilege)
);
CREATE TABLE IF NOT EXISTS governance_audit (
    id TEXT PRIMARY KEY,
    time TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    resource TEXT NOT NULL,
    status INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_governance_audit_time ON governance_audit(time DESC);

-- AI guardrails: typed rulesets, AI roles, AI identities and their decisions.
CREATE TABLE IF NOT EXISTS ai_guardrail_rulesets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    is_global INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 100,
    rules TEXT NOT NULL DEFAULT '[]',
    builtin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_roles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'enforce' CHECK(mode IN ('enforce', 'monitor')),
    instructions TEXT NOT NULL DEFAULT '',
    ruleset_ids TEXT NOT NULL DEFAULT '[]',
    max_repairs INTEGER NOT NULL DEFAULT 1,
    restore_redactions INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_identities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'assistant' CHECK(kind IN ('assistant', 'service')),
    role_id TEXT NOT NULL REFERENCES ai_roles(id),
    enabled INTEGER NOT NULL DEFAULT 1,
    surfaces TEXT NOT NULL DEFAULT '[]',
    principal_ids TEXT NOT NULL DEFAULT '[]',
    ruleset_ids TEXT NOT NULL DEFAULT '[]',
    allowed_models TEXT NOT NULL DEFAULT '[]',
    max_requests_per_hour INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_guardrail_events (
    id TEXT PRIMARY KEY,
    time TEXT NOT NULL,
    actor TEXT NOT NULL,
    identity_id TEXT,
    identity_name TEXT NOT NULL DEFAULT '',
    role_name TEXT NOT NULL DEFAULT '',
    surface TEXT NOT NULL DEFAULT '',
    stage TEXT NOT NULL,
    decision TEXT NOT NULL,
    enforced INTEGER NOT NULL DEFAULT 1,
    findings TEXT NOT NULL DEFAULT '[]',
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    attempt INTEGER NOT NULL DEFAULT 0,
    duration_ms REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ai_guardrail_events_time ON ai_guardrail_events(time DESC);
CREATE INDEX IF NOT EXISTS idx_ai_guardrail_events_identity ON ai_guardrail_events(identity_id, time DESC);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_id() -> str:
    return uuid.uuid4().hex


def connect() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            os.makedirs(os.path.dirname(settings.state_db), exist_ok=True)
            _conn = sqlite3.connect(settings.state_db, check_same_thread=False)
            _conn.row_factory = sqlite3.Row
            _conn.execute("PRAGMA journal_mode=WAL")
            _conn.execute("PRAGMA foreign_keys=ON")
            _conn.executescript(SCHEMA)
            _migrate(_conn)
            _conn.commit()
        return _conn


# Columns added after the first release; ALTER TABLE ADD COLUMN is a no-op the
# second time round, so failures on "duplicate column" are swallowed.
_MIGRATIONS = [
    "ALTER TABLE jobs ADD COLUMN parameters TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE jobs ADD COLUMN max_concurrent_runs INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE jobs ADD COLUMN timeout_seconds INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE jobs ADD COLUMN queue_enabled INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE jobs ADD COLUMN continuous INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE jobs ADD COLUMN notifications TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE jobs ADD COLUMN health TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE job_runs ADD COLUMN trigger_params TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE job_runs ADD COLUMN repair_count INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE job_runs ADD COLUMN queued_at TEXT",
    "ALTER TABLE job_runs ADD COLUMN end_state_message TEXT",
    "ALTER TABLE alerts ADD COLUMN aggregation TEXT NOT NULL DEFAULT 'first'",
    "ALTER TABLE alerts ADD COLUMN threshold_type TEXT NOT NULL DEFAULT 'static'",
    "ALTER TABLE alerts ADD COLUMN notifications TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE alerts ADD COLUMN notify_mode TEXT NOT NULL DEFAULT 'once'",
    "ALTER TABLE alerts ADD COLUMN notify_on_ok INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE alerts ADD COLUMN empty_result_state TEXT NOT NULL DEFAULT 'error'",
    "ALTER TABLE alerts ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE alerts ADD COLUMN description TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE model_meta ADD COLUMN deployment_job_id TEXT",
    "ALTER TABLE dashboards ADD COLUMN is_published INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE dashboards ADD COLUMN publication TEXT",
    "ALTER TABLE query_history ADD COLUMN compute_id TEXT",
]


def _migrate(conn: sqlite3.Connection) -> None:
    for statement in _MIGRATIONS:
        try:
            conn.execute(statement)
        except sqlite3.OperationalError as exc:
            if "duplicate column" not in str(exc).lower():
                raise


def query(sql: str, params: Iterable[Any] = ()) -> list[dict[str, Any]]:
    with _lock:
        cur = connect().execute(sql, tuple(params))
        return [dict(r) for r in cur.fetchall()]


def query_one(sql: str, params: Iterable[Any] = ()) -> dict[str, Any] | None:
    rows = query(sql, params)
    return rows[0] if rows else None


def execute(sql: str, params: Iterable[Any] = ()) -> None:
    with _lock:
        conn = connect()
        conn.execute(sql, tuple(params))
        conn.commit()


@contextmanager
def transaction():
    with _lock:
        conn = connect()
        conn.execute("BEGIN IMMEDIATE")
        with conn:
            yield conn


def loads(value: Any, fallback: Any) -> Any:
    """Parse a JSON column, tolerating nulls and corrupt values."""
    if not value:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


def dumps(value: Any) -> str:
    return json.dumps(value, default=str)
