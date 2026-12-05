# Configuration

The Boathouse API reads its configuration from environment variables when it starts. Every variable has a default that matches the local open-lakehouse Docker stack, so a standard local setup needs no configuration.

Set the variables in the shell that runs `./start.sh`, or in the process manager that runs `uvicorn app.main:app`.

## Data stack endpoints

| Variable | Default | Purpose |
| --- | --- | --- |
| `LAKEHOUSE_SPARK_REMOTE` | `sc://localhost:15002` | Spark Connect endpoint for SQL, notebooks, jobs and pipelines. |
| `LAKEHOUSE_UC_URL` | `http://localhost:8081` | Unity Catalog OSS REST endpoint. |
| `LAKEHOUSE_UC_TOKEN` | `not_used` | Bearer token for Unity Catalog. The local stack runs without authorization. |
| `LAKEHOUSE_S3_ENDPOINT` | `http://localhost:8333` | S3-compatible object storage endpoint (SeaweedFS in the local stack). |
| `LAKEHOUSE_S3_ACCESS_KEY` / `LAKEHOUSE_S3_SECRET_KEY` | unset | Credentials that model serving uses to read `s3://` models. Unset means anonymous reads. |
| `LAKEHOUSE_KAFKA` | `localhost:9092` | Kafka bootstrap server shown on the ingestion page. |
| `LAKEHOUSE_MLFLOW_URL` | `http://localhost:5000` | MLflow tracking server URL. |

## Compute monitoring

| Variable | Default | Purpose |
| --- | --- | --- |
| `LAKEHOUSE_SPARK_MASTER_UI` | `http://localhost:8082` | Spark standalone master UI, used for workers and applications. |
| `LAKEHOUSE_SPARK_WORKER_UI` | `http://localhost:8083` | Spark worker UI. |
| `LAKEHOUSE_SPARK_CONNECT_UI` | `http://localhost:4040` | Driver UI of the Spark Connect server, used for jobs and executors. |
| `LAKEHOUSE_SPARK_CONTAINERS` | `spark-connect-41,spark-master-41,spark-worker-41` | Docker containers that the compute monitor samples with `docker stats`. |
| `LAKEHOUSE_SPARK_DRIVER_CONTAINER` | `spark-connect-41` | Container whose `docker logs` output appears as driver output. |
| `LAKEHOUSE_SSH_CONFIG` | unset | Alternative OpenSSH config file for SSH compute targets. |

## Storage paths

| Variable | Default | Purpose |
| --- | --- | --- |
| `LAKEHOUSE_STATE_DB` | `backend/data/workspace.db` | SQLite database for workspace state: notebooks, queries, dashboards, jobs, alerts, history and governance. |
| `LAKEHOUSE_LANDING_DIR` | `../open-lakehouse/data/landing` | Host path of the upload landing zone. |
| `LAKEHOUSE_LANDING_SPARK_PATH` | `file:///data/landing` | The same landing zone as the Spark containers see it. |
| `LAKEHOUSE_WAREHOUSE_DIR` | `../open-lakehouse/data/warehouse` | Host path of the table warehouse. The Catalog Explorer scans it for unregistered Delta tables. |
| `LAKEHOUSE_PIPELINE_STORAGE` | `file:///data/warehouse` | The warehouse as the Spark containers see it. Pipelines write here. |
| `LAKEHOUSE_WAREHOUSE` | `s3://lakehouse/warehouse` | Object storage warehouse root. |
| `LAKEHOUSE_MODEL_STORAGE_ROOT` | `s3://lakehouse/models` | Managed location for schemas that the model registration dialog creates. |
| `LAKEHOUSE_ADAPTER_DIR` | `adapters/` next to the state database | Directory with trusted model adapter manifests. See [integrations](integrations.md). |

The `../open-lakehouse` defaults assume that the open-lakehouse repository sits next to this repository. `LAKEHOUSE_LANDING_DIR` and `LAKEHOUSE_LANDING_SPARK_PATH` must point to the same directory. The same applies to `LAKEHOUSE_WAREHOUSE_DIR` and `LAKEHOUSE_PIPELINE_STORAGE`. Boathouse deletes table files only inside `LAKEHOUSE_WAREHOUSE_DIR`, never outside it.

## Limits

| Variable | Default | Purpose |
| --- | --- | --- |
| `LAKEHOUSE_MAX_ROWS` | `10000` | Maximum number of result rows that the API returns for one statement. |
| `LAKEHOUSE_MAX_UPLOAD_MB` | `512` | Maximum upload size on the ingestion page. |

The frontend proxies `/api` with a 512 MB request-body limit (`experimental.proxyClientMaxBodySize` in `frontend/next.config.ts`). Raise both limits together for larger uploads.

## Identity and secrets

| Variable | Default | Purpose |
| --- | --- | --- |
| `LAKEHOUSE_USER` | login name of the API process | Name shown as the owner of objects when governance is off. |
| `LAKEHOUSE_INTEGRATION_KEY` | unset | Fernet key that encrypts stored provider credentials. Without it, Boathouse creates a private `.integration-key` file next to the state database. |
| `LAKEHOUSE_CRED_*` | unset | Server-side secrets that a provider connection can reference by name instead of storing a value. |

Back up the integration key together with the state database. Without the key, stored credentials cannot be decrypted.

## AI assistant

| Variable | Default | Purpose |
| --- | --- | --- |
| `LAKEHOUSE_AI_PROVIDER` | `codex` | Default local CLI for AI-assisted cell edits: `codex` or `claude`. |
| `LAKEHOUSE_AI_CODEX_BIN` | `codex` | Path of the Codex CLI. |
| `LAKEHOUSE_AI_CLAUDE_BIN` | `claude` | Path of the Claude Code CLI. |
| `LAKEHOUSE_AI_TIMEOUT` | `180` | Timeout in seconds for one AI request. |

## Frontend and launcher

| Variable | Default | Purpose |
| --- | --- | --- |
| `API_PORT` | `8090` | Port of the API that `start.sh` starts. |
| `UI_PORT` | `3002` | Port of the UI that `start.sh` starts. |
| `LAKEHOUSE_API_URL` | `http://127.0.0.1:8090` | API address that Next.js rewrites `/api/*` to. |
| `LAKEHOUSE_NEXT_DIST_DIR` | `.next` | Next.js output directory. Use a separate directory to build next to a running instance. |

## Related documents

- [Getting started](getting-started.md)
- [Integrations](integrations.md)
- [Governance and security](governance-and-security.md)
