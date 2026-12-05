# Getting started

This guide starts Boathouse on your machine against a local lakehouse stack. It takes about ten minutes when Docker is already installed.

## Prerequisites

- macOS or Linux
- Docker with Docker Compose
- Python 3.12 and [`uv`](https://docs.astral.sh/uv/)
- Node.js 20 or later with npm
- A running [open-lakehouse](https://github.com/open-lakehouse/open-lakehouse) Docker stack. The stack provides Unity Catalog OSS, Spark Connect, a Spark standalone cluster, SeaweedFS and Kafka.

Boathouse does not include the data stack. The open-lakehouse stack is a separate project with its own license. Any stack works if it exposes compatible Spark Connect and Unity Catalog OSS endpoints. See [configuration](configuration.md).

## 1. Start the data stack

Follow the open-lakehouse instructions to start the stack. Check that these endpoints answer:

| Service | Default endpoint |
| --- | --- |
| Spark Connect | `sc://localhost:15002` |
| Unity Catalog OSS | `http://localhost:8081` |
| Spark master UI | `http://localhost:8082` |
| SeaweedFS S3 gateway | `http://localhost:8333` |

```bash
curl -s http://localhost:8081/api/2.1/unity-catalog/catalogs
```

If the stack needs fixes on your machine, see [troubleshooting](troubleshooting.md).

## 2. Clone and start Boathouse

```bash
git clone https://github.com/sayedmahmod/boathouse.git
cd boathouse
./start.sh
```

On the first run, `start.sh` creates `backend/.venv` with `uv` and runs `npm ci` in `frontend/`. Then it starts:

- the API on `http://127.0.0.1:8090`
- the UI on `http://127.0.0.1:3002`

Open <http://localhost:3002>. The home page shows the health of Spark Connect, the Spark master, Unity Catalog and object storage.

Use other ports with `API_PORT` and `UI_PORT`:

```bash
API_PORT=9090 UI_PORT=4000 ./start.sh
```

## 3. Create the first administrator (recommended)

Without an administrator, every visitor has full access. Create one before other people can reach the UI:

```bash
cd backend
.venv/bin/python -m app.governance admin
```

The command asks for a password with 12 to 256 characters. Governance is active as soon as the command finishes. Sign in, then open **Access** to add users, roles and grants. See [governance and security](governance-and-security.md).

## 4. First steps

1. Open **Catalog** and select a table. Look at **Sample Data**, **History** and **Insights**.
2. Open **SQL editor**, write a query and press `⌘↵` (or `Ctrl+Enter`).
3. Create a **Notebook** with a SQL cell and a Python cell. The variable `spark` is the shared Spark Connect session.
4. Save a query, add it to a **Dashboard** and publish the dashboard.
5. Create a **Job** with two dependent tasks and run it.

The [user guide](user-guide.md) describes every area.

## Run only the frontend

```bash
cd frontend
npm ci
npm run dev        # http://localhost:3000
```

The UI expects the API at `http://127.0.0.1:8090`. Set `LAKEHOUSE_API_URL` to use another address.

## Next steps

- [User guide](user-guide.md)
- [Configuration](configuration.md)
- [Integrations](integrations.md)
- [Troubleshooting](troubleshooting.md)
