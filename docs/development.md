# Development

This guide is for contributors who change Boathouse. For setup as a user, see [getting started](getting-started.md).

## Repository layout

| Path | Contents |
| --- | --- |
| `frontend/` | Next.js 16, React 19, TypeScript and Tailwind 4. The browser UI. |
| `frontend/src/app/` | Routes and page-level views. |
| `frontend/src/components/` | Shell, editor, chart, graph and shared UI components. |
| `frontend/src/lib/` | API clients, types, formatting and helpers. |
| `backend/` | FastAPI gateway. Talks to Spark Connect, Unity Catalog and the SQLite workspace state. |
| `backend/app/routers/` | HTTP routes, one module per workspace area. |
| `backend/tests/` | Regression tests. They run without Spark or Unity Catalog. |
| `compute-kit/` | Scripts that deploy Spark Connect on a remote host. |
| `model-adapters/` | Protocol, schema and example for custom model adapters. |
| `docs/` | Project documentation. |
| `start.sh` | Local launcher for the API and the UI. |

Every area has its own `AGENTS.md` with commands and rules for that area.

## Set up

```bash
./start.sh            # creates backend/.venv, installs npm packages, starts API :8090 and UI :3002
```

Or set up each part on its own:

```bash
cd backend
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements.txt

cd ../frontend
npm ci
npm run dev           # http://localhost:3000
```

## Checks

Run these checks before you open a pull request. Continuous integration runs the same checks.

```bash
# Frontend
cd frontend
npm run lint
npx tsc --noEmit
npm run build

# Backend
cd backend
.venv/bin/python -m unittest discover -s tests -v
uvx ruff@0.14.0 check .
```

The backend tests use a temporary SQLite database. They need no running data stack.

## Conventions

- **Styling.** Use the semantic tokens in `frontend/src/app/globals.css` through `var(--token)`. Do not hard-code colours. Every change must work in the light and the dark theme.
- **Icons.** Use `lucide-react`.
- **API calls.** The browser calls only same-origin `/api/*` routes. Next.js rewrites them to the API. Never call Spark or Unity Catalog from the browser.
- **State.** Workspace objects live in the SQLite database. Schema changes must be additive and must migrate existing databases on startup.
- **Compatibility identifiers.** Keep the request header `x-open-lakehouse-request`, the dashboard export format `open-lakehouse-dashboard` and the `LAKEHOUSE_*` environment variable names. Existing installations and exported files depend on them.
- **Trademarks.** Do not add third-party logos, screenshots or product names to the UI, to assets or to code comments. See [Trademarks and affiliation](../README.md#trademarks-and-affiliation).

## Build next to a running instance

```bash
LAKEHOUSE_NEXT_DIST_DIR=.next/release npm run build
LAKEHOUSE_NEXT_DIST_DIR=.next/release npm run start -- --hostname 127.0.0.1
```

## Development server

`npm run dev` uses webpack, not Turbopack, because the Turbopack cache can break on exFAT volumes. See [troubleshooting](troubleshooting.md#development-server-errors-on-exfat-drives).

## Screenshots

The screenshots in `docs/assets/screenshots/` are 1600 × 1000 pixels in the light theme. Take them from an instance with sample data only. Never show real data, user names or tokens.

## Release checklist

1. All checks pass.
2. Release notes describe user-visible changes.
3. Documentation in `docs/` matches the behaviour.
4. No secrets, database files or local paths are in the diff.
