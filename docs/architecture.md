# Architecture

Boathouse has two parts: a Next.js web UI and a FastAPI gateway. The gateway talks to the data stack. The browser talks only to the gateway.

```mermaid
flowchart LR
    browser["Browser"] -->|"same-origin /api/*"| next["Next.js UI<br/>(frontend/)"]
    next -->|"rewrite"| api["FastAPI gateway<br/>(backend/)"]
    api -->|"gRPC"| spark["Spark Connect 4.1"]
    api -->|"REST"| uc["Unity Catalog OSS"]
    api -->|"HTTP"| ui["Spark master and driver UIs"]
    api --> state[("SQLite<br/>workspace state")]
    spark --> delta[("Delta Lake tables")]
    uc --> delta
    delta --> storage[("Local files or<br/>S3-compatible storage")]
```

## Why a gateway

The browser cannot talk to the data stack directly:

- **Spark Connect uses gRPC, not HTTP.** No usable browser client exists, and running SQL needs the Python Spark Connect client.
- **Unity Catalog OSS sends no CORS headers.** Browser-side REST calls to it fail.

The FastAPI gateway solves both problems. Next.js rewrites `/api/*` to the gateway, so the browser stays on one origin and needs no CORS configuration.

## Components

| Component | Path | Responsibility |
| --- | --- | --- |
| Web UI | `frontend/src/app/` | Next.js App Router pages: catalog, SQL editor, notebooks, dashboards, jobs, alerts, compute, models, serving, governance and settings. |
| UI components | `frontend/src/components/` | Shell, tables, charts, task graphs, editors and dialogs. |
| API client | `frontend/src/lib/api.ts` | Typed client for every gateway route. |
| HTTP routes | `backend/app/routers/` | One router per domain, mounted under `/api`. |
| Spark session | `backend/app/spark.py` | One long-lived Spark Connect session, query execution, cancellation through job tags and session recovery. |
| Unity Catalog client | `backend/app/uc.py` | REST calls to catalogs, schemas, tables, volumes, functions and models. |
| Notebook kernel | `backend/app/kernel.py` | One Python namespace per notebook, with `spark`, `display()` and `sql()` preloaded. |
| Job orchestrator | `backend/app/orchestrator.py` | Runs task graphs in topological order and records runs. |
| Scheduler | `backend/app/scheduler.py` | Ticks every 10 seconds: fires job and pipeline schedules, drains the run queue and evaluates due alerts. |
| Pipelines | `backend/app/pipelines.py` | Declarative SQL pipelines with expectations and update history. |
| Model serving | `backend/app/serving.py` | Loads MLflow models with `mlflow.pyfunc` and answers scoring requests. |
| Governance | `backend/app/governance.py` | Local identities, sessions, tokens, grants and audit events. |
| State | `backend/app/db.py` | SQLite schema and access helpers. |

## Request flow

1. The browser sends a request to `/api/...` on the Next.js origin.
2. Next.js rewrites the request to the gateway at `LAKEHOUSE_API_URL`.
3. When governance is on, the gateway authenticates the session or bearer token. It checks API scopes and applicable resource grants.
4. The router calls Spark Connect, Unity Catalog or the state database.
5. Long statements run asynchronously. The UI polls their state and can cancel them. Cancel interrupts the Spark job through its job tag.

## Workspace state

Unity Catalog OSS stores catalog metadata only. Boathouse keeps everything else in SQLite: notebooks, saved queries, query history, dashboards, jobs and runs, pipelines, alerts, lineage edges, model favorites, tags and aliases, serving endpoints, compute samples, governance data and AI guardrails with their decision log. The default file is `backend/data/workspace.db`. See [configuration](configuration.md).

## Resilience

When the Spark Connect server restarts, the gateway detects the unknown session, creates a new one and retries the statement once. Notebook kernels reconnect before the next cell and keep their Python variables. DataFrames created before the restart must be created again.

## Related documents

- [Configuration](configuration.md)
- [Limitations](limitations.md)
- [Development](development.md)
