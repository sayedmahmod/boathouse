<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/banner-dark.png">
    <img alt="Boathouse: the open-source, self-hosted workspace for your lakehouse" src="docs/assets/brand/banner-light.png" width="840">
  </picture>
</p>

<h1 align="center">Boathouse</h1>

<p align="center">
  <strong>Open-source, self-hosted web UI for Unity Catalog OSS, Spark SQL and Delta Lake.</strong><br>
  Catalog explorer, SQL editor, notebooks, dashboards, jobs, pipelines, lineage and model serving in one browser workspace.
</p>

<p align="center">
  <a href="https://github.com/sayedmahmod/boathouse/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/sayedmahmod/boathouse/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-059669"></a>
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-Python%203.12-009688?logo=fastapi&logoColor=white">
  <img alt="Apache Spark 4.1" src="https://img.shields.io/badge/Apache%20Spark-4.1%20Connect-E25A1C?logo=apachespark&logoColor=white">
  <img alt="Unity Catalog OSS" src="https://img.shields.io/badge/Unity%20Catalog-OSS-059669">
  <img alt="Delta Lake" src="https://img.shields.io/badge/Delta%20Lake-tables-003366">
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-059669"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="docs/faq.md">FAQ</a> ·
  <a href="docs/roadmap.md">Roadmap</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

> [!IMPORTANT]
> Boathouse is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Databricks, Inc., the Linux Foundation, LF AI & Data, the Delta Lake project or the Apache Software Foundation. See [Trademarks and affiliation](#trademarks-and-affiliation).

<p align="center">
  <img alt="Boathouse SQL editor running a Spark SQL aggregate query with a result grid" src="docs/assets/screenshots/sql-editor.png" width="900">
</p>

## Why Boathouse?

Open-source lakehouse components are powerful, but each one has its own interface, or none at all. Unity Catalog OSS has a REST API and a command-line tool. Spark Connect speaks gRPC. Delta Lake history lives in SQL commands.

Boathouse puts them behind one workspace that runs on your own machine:

- **One place for the whole workflow.** Browse the catalog, write Spark SQL, build a notebook, chart the result, schedule it as a job and watch the run.
- **Self-hosted and open source.** Your data stays on your infrastructure. No account, no telemetry, no vendor lock-in. MIT licensed.
- **Built on open standards.** Unity Catalog OSS for metadata, Apache Spark Connect for compute, Delta Lake for tables, MLflow for models.
- **Production-minded.** Local users, roles, grants, service accounts and an audit log. Query cancellation, retries after Spark restarts and safe defaults.

## Features

### Catalog explorer for Unity Catalog OSS

Browse catalogs, schemas, tables, views, volumes, functions and registered models. Each table has columns, sample data, Delta details, history with time travel, a live data profile, permissions and lineage.

<img alt="Catalog explorer showing sample data of a Delta table" src="docs/assets/screenshots/catalog-explorer.png" width="900">

### Spark SQL editor

Multiple tabs, autocomplete from Unity Catalog, cancellation of running Spark jobs, result charts, CSV download, query history and saved queries. Choose a compute target per tab.

### Notebooks with SQL, Python and Markdown

Cells run on Spark Connect with one Python kernel per notebook. Use widgets and parameters, run notebooks as job tasks, and let the AI assistant edit a cell. Export to `.ipynb`.

<img alt="Notebook with SQL and Python cells and their results" src="docs/assets/screenshots/notebook.png" width="900">

### Dashboards and alerts

Build dashboards from saved queries with bar, line, area, pie, counter, table, text and filter widgets. Export and import dashboards as files. Alerts check a query on a schedule and call a webhook when a threshold is crossed.

<img alt="Dashboard with KPI counters, a bar chart and a line chart" src="docs/assets/screenshots/dashboard.png" width="900">

### Jobs and declarative pipelines

Orchestrate notebooks, SQL and saved queries as task graphs with dependencies, schedules, parameters, retries and run history. Declarative SQL pipelines add datasets, expectations, a dependency graph and update history.

<img alt="Job task graph with dependent notebook and SQL tasks" src="docs/assets/screenshots/job.png" width="900">

### AI guardrails

Every AI edit runs through a state graph that checks the input and the output. Build rulesets from typed rules for credentials, personal data, prompt injection, SQL statements, Python imports and JSON schemas. Rules block, redact, warn or log. Attach rulesets to AI roles and AI identities, bind service accounts to an identity, and test everything in a playground.

<img alt="AI guardrails overview with the edit pipeline, the effective policy and decision counts" src="docs/assets/screenshots/ai-guardrails.png" width="900">

### More

| Area | What you get |
| --- | --- |
| Compute | Spark workers, cores, memory and running applications. Remote Spark Connect targets over SSH, cloud VMs or a gateway. |
| Lineage | A table graph derived from the SQL that Boathouse runs. |
| Ingestion | Upload CSV, JSON or Parquet, preview it and load it into a Delta table. |
| Model registry | MLflow models in Unity Catalog with versions, aliases, tags and deployment jobs. |
| Model serving | REST endpoints for MLflow pyfunc models, with traffic split, metrics and events. |
| AI assistant | Edits SQL and Python cells through OpenAI, Anthropic, Gemini, Mistral, Ollama and others, or a local Codex or Claude Code CLI. Every edit passes the [AI guardrails](docs/ai-guardrails.md). |
| Governance | Local users, roles, `BROWSE`/`SELECT`/`RUN` grants, scoped service-account tokens and an audit log. |
| Theming | Light and dark themes and a custom accent colour. |

<img alt="Compute page with Spark workers and running applications" src="docs/assets/screenshots/compute.png" width="900">

See the [user guide](docs/user-guide.md) for every area and the [feature coverage](docs/feature-coverage.md) for an honest status list.

## Quick start

### Prerequisites

- macOS or Linux
- Python 3.12 and [`uv`](https://docs.astral.sh/uv/)
- Node.js 20 or later and npm
- A running data stack with Unity Catalog OSS, Spark Connect and storage. The easiest option is the separate [open-lakehouse Docker stack](https://github.com/open-lakehouse/open-lakehouse).

### Run

```bash
git clone https://github.com/sayedmahmod/boathouse.git
cd boathouse
./start.sh                  # API on :8090, UI on :3002
```

Open <http://localhost:3002>. On the first run, `start.sh` creates the Python virtual environment and installs the npm packages.

### Turn on sign-in (recommended)

```bash
cd backend
.venv/bin/python -m app.governance admin
```

Until the first administrator exists, every visitor has full access. Read [governance and security](docs/governance-and-security.md) before you share Boathouse with other people.

Default endpoints are Unity Catalog on `localhost:8081` and Spark Connect on `sc://localhost:15002`. To change them, see [configuration](docs/configuration.md).

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|same-origin /api| N[Next.js UI]
  N -->|rewrite| A[FastAPI gateway]
  A -->|gRPC| S[Spark Connect]
  A -->|REST| U[Unity Catalog OSS]
  A --> D[(SQLite workspace state)]
  S --> L[(Delta Lake on object storage)]
  U --> L
```

The browser never talks to Spark or Unity Catalog directly. Spark Connect speaks gRPC and needs a Python client, and Unity Catalog sends no CORS headers. A small FastAPI gateway owns one long-lived Spark Connect session, proxies catalog calls and stores workspace objects in SQLite. Details are in [architecture](docs/architecture.md).

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, CodeMirror 6, Lucide icons |
| Backend | FastAPI, `pyspark-client` 4.1, SQLite, `mlflow-skinny` |
| Data stack (separate) | Unity Catalog OSS, Apache Spark 4.1 with Spark Connect, Delta Lake, SeaweedFS, Kafka |

## Documentation

| Topic | Link |
| --- | --- |
| Install and first steps | [Getting started](docs/getting-started.md) |
| Every screen explained | [User guide](docs/user-guide.md) |
| Environment variables | [Configuration](docs/configuration.md) |
| Model providers and remote compute | [Integrations](docs/integrations.md) |
| Users, grants and trust boundary | [Governance and security](docs/governance-and-security.md) |
| Scoped tokens, job automation and OpenAPI | [Workspace API](docs/api.md) |
| AI rulesets, roles and identities | [AI guardrails](docs/ai-guardrails.md) |
| Components and request flow | [Architecture](docs/architecture.md) |
| Known limits | [Limitations](docs/limitations.md) |
| Common problems | [Troubleshooting](docs/troubleshooting.md) |
| Contributor setup and checks | [Development](docs/development.md) |
| What comes next | [Roadmap](docs/roadmap.md) |
| Quick answers | [FAQ](docs/faq.md) |

## FAQ

<details>
<summary><strong>Is Boathouse a web UI for Unity Catalog OSS?</strong></summary>

Yes. It browses catalogs, schemas, tables, volumes, functions and models through the Unity Catalog REST API, and adds sample data, Delta history, profiles, permissions and lineage.
</details>

<details>
<summary><strong>Does Boathouse include Spark or Unity Catalog?</strong></summary>

No. Boathouse is the workspace UI and its API gateway. You run the data stack yourself, for example with the separate open-lakehouse Docker stack.
</details>

<details>
<summary><strong>Is it a replacement for a managed lakehouse platform?</strong></summary>

It is a self-hosted alternative for the daily workspace: catalog, SQL, notebooks, dashboards and jobs. It does not provision clusters or offer a natural-language assistant. See [limitations](docs/limitations.md).
</details>

<details>
<summary><strong>Can a team use it?</strong></summary>

Yes, with governance turned on. All users share one Spark session, so give SQL and notebook access only to people you trust.
</details>

More answers are in the [FAQ](docs/faq.md).

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [development guide](docs/development.md). Each area of the repository has an `AGENTS.md` file with exact commands and rules, for human contributors and AI coding agents alike.

```bash
cd frontend && npm run lint && npx tsc --noEmit && npm run build
cd backend && .venv/bin/python -m unittest discover -s tests -v
```

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## Trademarks and affiliation

Boathouse is an independent project. It is not affiliated with, endorsed by or sponsored by Databricks, Inc., the Linux Foundation, LF AI & Data, the Delta Lake project or the Apache Software Foundation.

Databricks is a trademark of Databricks, Inc. Unity Catalog and Delta Lake are trademarks of their respective owners. Apache, Apache Spark and Spark are trademarks of the Apache Software Foundation. All other names are trademarks of their respective owners. Boathouse uses these names only to identify the software it works with.

Boathouse contains no logos, icons, screenshots, fonts or source code from Databricks. The interface uses its own design, its own logo and the open-source Lucide icon set. Export to the Databricks notebook source format exists only for file compatibility.

This repository contains only the Boathouse frontend and its API gateway. The [open-lakehouse data stack](https://github.com/open-lakehouse/open-lakehouse) is a separate project by other authors, licensed under Apache 2.0, and is not part of this repository.

## License

Boathouse is released under the [MIT License](LICENSE). Third-party components keep their own licenses. See [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
