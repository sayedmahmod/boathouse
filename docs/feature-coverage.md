# Feature coverage

This table compares common capabilities of commercial lakehouse platforms with what Boathouse supports on an open-source stack. It states what works today. Planned work is in the [roadmap](roadmap.md).

| Capability | Status | Notes |
| --- | --- | --- |
| Catalog explorer | **Full** | Unity Catalog OSS REST API. |
| Table overview and columns | **Full** | Falls back to Spark `DESCRIBE` when Unity Catalog has no column metadata. |
| Sample data | **Full** | Real `SELECT` through Spark Connect. |
| Table details, size and files | **Full** | `DESCRIBE DETAIL`. |
| Delta history and time travel | **Full** | `DESCRIBE HISTORY` and `VERSION AS OF`. |
| Data profiling (Insights) | **Full** | Computed live with one aggregate scan. |
| SQL editor with autocomplete | **Full** | Spark SQL dialect, completion from Unity Catalog. |
| Query cancellation | **Full** | Spark job tags interrupt the running job. |
| Query history and saved queries | **Full** | Stored in the Boathouse database. |
| Dashboards | **Full** (charts) | Bar, line, area, pie, counter, table, text and filter widgets. No natural-language authoring. |
| Alerts | **Full** | Aggregations, column thresholds and webhooks. No email or Slack transport. |
| Notebooks | **Full** | SQL, Python and Markdown cells. One Python kernel per notebook on Spark Connect. |
| Workspace folders and favorites | **Full** | Nested folders, move and star. |
| File upload and ingestion | **Full** | Landing zone on the shared `/data` mount, preview and load into Delta. |
| Kafka and Structured Streaming | **Full** (Python) | `readStream` and `writeStream` in Python cells. Needs the Kafka jars on `spark.jars`. |
| Jobs with task graphs | **Full** | Topological execution, schedules, parameters and run history. |
| Job run graph and logs | **Full** | Status, timing and errors for each task. |
| Declarative pipelines | **Full** (SQL) | SQL datasets, expectations, dependency graph and update history. |
| Compute monitoring | **Read-only** | Spark standalone reports state but offers no provisioning API. |
| Cluster creation and autoscaling | **No** | No open-source counterpart in the default stack. |
| Lineage | **Derived** | Built from executed SQL, because Unity Catalog OSS records none. |
| Workspace governance | **Available** | Local users, roles, service accounts, scoped grants and audit events. |
| Data and job permissions | **Workspace API** | `BROWSE` and `SELECT` on catalogs, schemas and tables. `RUN` on approved jobs. |
| Scoped automation API | **Available** | Scope templates, per-token permissions, OpenAPI and approved job start, status, history, cancel and repair. |
| Volumes and functions | **Read** | Listed and inspectable. |
| Model registry | **Full** | Register, rename, describe, versions, copy and delete. Favorites, tags, aliases and deployment jobs. |
| Model serving | **Partial** | MLflow pyfunc models on CPU in the API process. Traffic split, metrics and events. No GPU, scale-to-zero or gateway. |
| AI-assisted cell editing | **Partial** | Edits SQL and Python cells through a local Codex or Claude Code CLI, or a registered model provider. |
| AI guardrails | **Available** | Typed rulesets for AI input and output, AI roles, AI identities, repair loop, playground and decision log. See [AI guardrails](ai-guardrails.md). |
| Natural-language SQL | **No** | No conversational data assistant. |
| Data marketplace and partner integrations | **No** | No open-source equivalent. |

## Related documents

- [Limitations](limitations.md)
- [Roadmap](roadmap.md)
