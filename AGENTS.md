# AGENTS.md

Boathouse is an open-source, self-hosted web workspace for a data lakehouse. A Next.js UI talks only to a FastAPI gateway. The gateway talks to Spark Connect, Unity Catalog OSS and a SQLite workspace database. The data stack itself is a separate project and is not in this repository.

This file covers the whole repository. A nested `AGENTS.md` adds rules for its directory, and the nearest file wins. A direct instruction from the user wins over every file.

## Commands

Run checks only for the parts you changed. All of them must pass before you say a task is done.

```bash
# Frontend (run in frontend/)
npm ci                                   # install exactly from package-lock.json
npm run lint                             # ESLint
npx tsc --noEmit                         # type check
npm run build                            # production build

# Backend (run in backend/)
.venv/bin/python -m unittest discover -s tests -v   # tests, no data stack needed
uvx ruff@0.14.0 check .                              # lint

# Whole app (repository root): API :8090, UI :3002
./start.sh
```

If `backend/.venv` is missing: `cd backend && uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r requirements.txt`.

## Stack

| Part | Versions |
| --- | --- |
| Frontend | Next.js 16.3 (App Router, webpack in dev), React 19.2, TypeScript 5, Tailwind CSS 4, CodeMirror 6, `lucide-react` |
| Backend | Python 3.12, FastAPI, `pyspark-client` 4.1 (Spark Connect), `httpx`, SQLite, `mlflow-skinny` |
| External | Unity Catalog OSS on `:8081`, Spark Connect on `sc://localhost:15002`, Delta Lake, SeaweedFS |

## Map

| Path | Purpose | Rules |
| --- | --- | --- |
| `frontend/` | Browser UI | [frontend/AGENTS.md](frontend/AGENTS.md) |
| `backend/` | API gateway, scheduler, workspace state | [backend/AGENTS.md](backend/AGENTS.md) |
| `compute-kit/` | Deploys Spark Connect on a host | [compute-kit/AGENTS.md](compute-kit/AGENTS.md) |
| `model-adapters/` | Protocol for custom model adapters | [model-adapters/AGENTS.md](model-adapters/AGENTS.md) |
| `docs/` | User and contributor documentation | [docs/AGENTS.md](docs/AGENTS.md) |

Architecture and request flow: [docs/architecture.md](docs/architecture.md). Environment variables: [docs/configuration.md](docs/configuration.md).

## Workflow for a change

1. Read the nearest `AGENTS.md` and the files you will change. Find an existing pattern and follow it.
2. Make the smallest change that solves the task. Do not refactor unrelated code.
3. Add or update a test in `backend/tests/` for backend behaviour.
4. Run the checks for every part you touched.
5. Update `docs/` when user-visible behaviour, configuration or limits change.
6. Report what you changed, which checks ran and their result. Name any check you could not run.

## Boundaries

### ✅ Always

- Keep the browser on same-origin `/api/*` calls. Next.js rewrites them to the API.
- Keep governance checks working. Run `backend/tests/test_governance.py` after any change to routes, authentication or catalog access.
- Validate input with Pydantic models at the API edge.
- Use parameters for SQLite. Quote Spark identifiers with backticks.
- Write code comments, docs and commit messages in plain English.

### ⚠️ Ask first

- Adding or upgrading a dependency in `package.json` or `requirements.txt`.
- Changing the SQLite schema. If approved, add an additive `ALTER TABLE ... ADD COLUMN` to the migration list in `backend/app/db.py`.
- Changing authentication, sessions, grants or the audit log.
- Renaming a FastAPI route function. Authorization looks up some routes by function name.
- Running SQL that writes, drops or deletes in a live Spark or Unity Catalog.
- Changing CI workflows, `start.sh` or the default ports `8090` and `3002`.
- Anything that sends data to a network service other than the configured stack.

### 🚫 Never

- Never commit secrets, `.env` files, `*.db` files, `.integration-key` files or tokens. Use `LAKEHOUSE_*` environment variables and `docs/configuration.md` instead.
- Never delete or overwrite `backend/data/` or a user's workspace database. Tests use a temporary database.
- Never stop, restart or reconfigure the user's running instance or Docker stack. Start a separate instance on other ports instead.
- Never rename the compatibility identifiers: the `x-open-lakehouse-request` header, the `open-lakehouse-dashboard` export format, the `lakehouse.model.v1` adapter protocol and the `LAKEHOUSE_*` variable names. Existing installations depend on them.
- Never add third-party logos, screenshots, fonts or brand assets. Never mention other vendors' products in code comments. Boathouse uses its own design and logo. See [Trademarks and affiliation](README.md#trademarks-and-affiliation).
- Never call Spark or Unity Catalog from the browser.
- Never weaken a test or a lint rule to make a check pass. Fix the cause.
- Never push, tag or publish a release unless the user asks.

## Git

- Branch from `main`. One topic per branch and pull request.
- Commit subjects use the imperative mood: `Add table profile cache`, `Fix alert threshold parsing`.
- Before a commit, run `git status` and check that no secrets, databases or build output are staged.

## Where to learn more

- [CONTRIBUTING.md](CONTRIBUTING.md): pull request rules
- [docs/development.md](docs/development.md): setup and conventions
- [docs/governance-and-security.md](docs/governance-and-security.md): trust boundary
- [docs/limitations.md](docs/limitations.md): known limits of the open-source stack
- [SECURITY.md](SECURITY.md): vulnerability reports
