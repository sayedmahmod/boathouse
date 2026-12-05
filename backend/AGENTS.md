# AGENTS.md: backend

FastAPI gateway for Boathouse. It owns one long-lived Spark Connect session, proxies Unity Catalog, runs the scheduler and stores workspace objects in SQLite. The rules in the [root AGENTS.md](../AGENTS.md) also apply.

## Commands

Run all commands in `backend/`.

```bash
.venv/bin/python -m unittest discover -s tests -v                 # all tests
.venv/bin/python -m unittest tests.test_governance -v             # one module
uvx ruff@0.14.0 check .                                           # lint
.venv/bin/python -m compileall -q app                             # syntax check
LAKEHOUSE_STATE_DB=/tmp/boathouse-dev.db .venv/bin/uvicorn app.main:app --port 8095   # separate dev API
```

The tests need no Spark, Unity Catalog or network. Each test patches `db.settings` to a temporary database.

## Layout

| Path | Purpose |
| --- | --- |
| `app/main.py` | App factory, lifespan, global `governance.enforce` dependency, audit middleware, router registration |
| `app/config.py` | `Settings` dataclass. Every setting reads a `LAKEHOUSE_*` variable. |
| `app/db.py` | SQLite connection, schema, additive migrations, `query`, `query_one`, `transaction` |
| `app/governance.py` | Principals, sessions, tokens, grants, `enforce`, audit, admin command-line tool |
| `app/spark.py` | Shared Spark Connect session, reconnect and retry |
| `app/uc.py` | Unity Catalog REST client |
| `app/scheduler.py`, `app/orchestrator.py` | 10-second tick: schedules, run queue, alerts, task graphs |
| `app/kernel.py` | Python notebook kernels in the API process |
| `app/routers/` | One module per area. Every router is mounted under `/api`. |
| `tests/` | `unittest` tests with `fastapi.testclient.TestClient` |

## Patterns

Add a route to the module of its area:

```python
class AlertIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)

@router.post("/alerts")
async def create_alert(body: AlertIn) -> dict:
    alert_id = db.new_id()
    db.execute("INSERT INTO alerts (id, name, created_at) VALUES (?, ?, ?)", (alert_id, body.name, db.now()))
    return {"id": alert_id}
```

Add a column with an additive migration in `app/db.py`, never by editing the base schema of an existing table:

```python
"ALTER TABLE alerts ADD COLUMN description TEXT NOT NULL DEFAULT ''",
```

Run blocking Spark or file work off the event loop with `await asyncio.to_thread(...)`. Get the shared session with `spark.get_session()`.

## Governance rules

- `governance.enforce` runs on every route. When governance is on, non-admin access is denied unless a rule allows it.
- Catalog access is decided by the route function name (`_CATALOG_LIST`, `_CATALOG_BROWSE`, `_CATALOG_SELECT` in `app/governance.py`). Renaming such a function changes who can call it. Update the sets and the tests together.
- State-changing requests from a browser session must carry `x-open-lakehouse-request: workspace`. Keep this check.
- Never log or return passwords, tokens, credentials or decrypted provider secrets. Return them once, at creation, where the API already does.

## Boundaries

### ✅ Always

- Use SQLite parameters (`?`). Never build SQL from user input with string formatting.
- Quote Spark identifiers with backticks and validate names before you use them in Spark SQL.
- Add a test for each bug fix and each new route.
- Keep errors useful: `HTTPException(status, "Message that tells the user what to do")`.

### ⚠️ Ask first

- New dependencies in `requirements.txt`.
- Schema changes, new tables or changes to migrations.
- Changes to `app/governance.py`, `app/credentials.py` or session handling.
- Spark statements that write, drop or delete data in a live stack.

### 🚫 Never

- Never point tests or scripts at `backend/data/workspace.db`. Use a temporary path.
- Never start the scheduler against a copy of a user database without disabling it. It fires real jobs.
- Never run a shell command built from request data. Use argument vectors.
- Never remove the dead-session detection and recovery in `app/spark.py` (`is_dead_session`, `recover_session`).
