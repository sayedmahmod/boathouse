# Workspace API

Use scoped service account tokens to automate Boathouse over HTTP. The API uses JSON unless the operation specifies a stream, upload or download. See `/docs` on the gateway (port 8090 by default) for interactive OpenAPI documentation. Download `/openapi.json` from the same gateway for client generation. Each scoped operation includes its required permission in `x-boathouse-scope`.

## Issue a token

1. Enable [governance](governance-and-security.md#turn-on-governance) and sign in as an administrator.
2. Open **Access → Service accounts**, create an account or pick an existing one, and choose **Issue API token**.
3. Pick a scope template. Open **Customize** to add or remove individual scopes.
4. For approved job scopes, choose all jobs with a current `RUN` grant or narrow the token to selected approved jobs.
5. Copy the secret when it appears. Use **Manage API tokens** to inspect scopes, check expiration and revoke tokens.

Send requests to the frontend proxy or the gateway with `Authorization: Bearer TOKEN`. Use HTTPS for requests that leave the host.

| Template | Use it to |
| --- | --- |
| Job runner | Start approved jobs from CI or a scheduler and poll their status. |
| Job monitor | List approved jobs and read run history. |
| Job operator | Start and monitor approved jobs, cancel or repair service runs. |
| Job administration | Manage job definitions and all runs, including parameter overrides. |
| Catalog reader | Browse objects covered by Unity Catalog grants. |
| Table data reader | Browse and read granted table samples and profiles. |
| SQL client | Execute Spark SQL, retrieve results and manage saved queries. |
| Compute monitor | Read Spark health, metrics and streaming status. |
| Pipeline operator | Monitor pipeline runs and start or stop updates. |
| Model serving client | Invoke deployed inference endpoints. |
| Guarded AI service | Submit AI edits under a bound AI identity. |
| Workspace reporting | Read workspace and operational data for reporting. |
| Workspace automation | Manage workspace features from trusted automation. |

The template is expanded when the token is issued. Expiration, revocation and newly issued tokens are independent for each credential. Rotate a token by issuing its replacement and revoking the old credential. Users, roles, grants and token management require an administrator's workspace session.

### Token management over HTTP

Use an administrator session to call `GET /api/governance/api-scopes`. The response lists the templates, each scope's routes and the scopes that require a trusted caller. Issue a token with `POST /api/governance/principals/{principal_id}/tokens`. Include `X-Open-Lakehouse-Request: workspace` for this session-based write.

```json
{
  "label": "Daily import",
  "days": 30,
  "template_id": "job-runner",
  "job_ids": ["JOB_ID"]
}
```

Set `scopes` to an explicit list to use individual permissions or customize a template. An explicit list replaces the template's scopes. Omit `job_ids` to use the service account's current job grants. Use `GET /api/automation/token` with the issued token to read its own policy and, for AI edits, discover its enabled bound AI identities. Use `DELETE /api/governance/tokens/{token_id}` from the administrator session to revoke it.

Omitting both `scopes` and `template_id` issues a legacy grant-based token for compatibility with existing clients. New integrations should choose scopes or a template.

## Run and monitor a job

Give the service account a direct or role-based `RUN` grant under **Access → Permissions**. The job API checks the live grant and the token's optional job list on every request.

```bash
BOATHOUSE_URL=http://localhost:3002

curl -fsS "$BOATHOUSE_URL/api/automation/jobs" \
  -H "Authorization: Bearer $BOATHOUSE_TOKEN"

curl -fsSi -X POST "$BOATHOUSE_URL/api/automation/jobs/JOB_ID/run" \
  -H "Authorization: Bearer $BOATHOUSE_TOKEN"

curl -fsS "$BOATHOUSE_URL/api/automation/jobs/JOB_ID/runs/RUN_ID" \
  -H "Authorization: Bearer $BOATHOUSE_TOKEN"
```

The start request uses saved job parameters. It returns HTTP 202 with the run ID and status. A token with `jobs:status` also receives a `Location` header for polling. A run can enter `QUEUED` when the job has reached its concurrency limit and queueing is enabled.

| Method and path | Scope |
| --- | --- |
| `GET /api/automation/jobs` | `jobs:status` |
| `POST /api/automation/jobs/{job_id}/run` | `jobs:run` |
| `GET /api/automation/jobs/{job_id}/runs` | `jobs:status` |
| `GET /api/automation/jobs/{job_id}/runs/{run_id}` | `jobs:status` |
| `POST /api/automation/jobs/{job_id}/runs/{run_id}/cancel` | `jobs:cancel` |
| `POST /api/automation/jobs/{job_id}/runs/{run_id}/repair` | `jobs:repair` |

Poll until the run leaves `QUEUED` or `RUNNING`. The history endpoint accepts `limit` and an optional `status` filter. Status responses include run and task state, timestamps and durations. Cancel and repair apply to runs started by the same service account. Repair retains the run ID and uses its stored parameters. It returns HTTP 409 if the run has no repairable tasks or the job is busy.

Use the `/api/jobs` operations with **Job administration** for workspace-wide job definitions, run details, task values, parameter overrides and run control.

## Permissions and errors

- HTTP 401 means the token is missing, invalid, expired or revoked.
- HTTP 403 means the token lacks a scope, the resource grant is missing, or the operation requires an administrator session.
- HTTP 404 means the requested resource or run is absent from the authorized job.
- HTTP 409 means the operation conflicts with the current resource or run state.
- HTTP 422 means the request failed input validation.

Catalog reader scopes check `BROWSE` and `SELECT` grants. The separate `catalog:all` scope authorizes metadata and data across the catalog. Other workspace-wide scopes can expose workspace data or use its shared Spark and Python runtime. Issue those scopes only to trusted automation.

For `ai:edit`, bind an enabled AI identity to the service account and allow the requested surface. The request uses that identity's input and output rules, model limits and rate limits. The AI edit endpoint streams events. A policy rejection is reported as an error event. See [AI guardrails](ai-guardrails.md).
