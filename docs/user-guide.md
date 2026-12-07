# User guide

This guide describes each area of Boathouse. The sidebar groups the areas into **Workspace**, **Analysis**, **Workflows** and **Models**.

- [Catalog Explorer](#catalog-explorer)
- [SQL editor](#sql-editor)
- [Saved queries and query history](#saved-queries-and-query-history)
- [Notebooks](#notebooks)
- [Dashboards](#dashboards)
- [Alerts](#alerts)
- [Jobs and pipelines](#jobs-and-pipelines)
- [Job runs](#job-runs)
- [Data ingestion](#data-ingestion)
- [Compute](#compute)
- [Model registry](#model-registry)
- [Serving endpoints](#serving-endpoints)
- [Lineage](#lineage)
- [Workspace files and search](#workspace-files-and-search)
- [AI guardrails](#ai-guardrails)

## Catalog Explorer

![Catalog Explorer showing sample data of a Delta table in Unity Catalog OSS](assets/screenshots/catalog-explorer.png)

The left panel lists catalogs, schemas, tables, views, volumes, functions and models from Unity Catalog. Child objects load when you expand a node. The panel has a filter, a refresh button and collapse-all.

Each table has these tabs:

| Tab | Content |
| --- | --- |
| Overview | Editable description and a filterable column list with partition and `NOT NULL` markers. |
| Sample Data | A real `SELECT` through Spark Connect. |
| Details | `DESCRIBE DETAIL`: file count, size, partition columns and Delta protocol versions. |
| History | The Delta transaction log. Each version has a one-click time-travel query. |
| Lineage | Upstream and downstream tables. See [lineage](#lineage). |
| Insights | Null counts, distinct counts and min, max and mean for each column, from one aggregate scan. |

You can create and drop catalogs, schemas and tables. Dropping a table can also delete its Delta files. A new catalog is registered with the Spark session at once, so SQL can use it immediately.

The explorer also finds Delta tables that exist on disk but are missing from Unity Catalog, for example after the Unity Catalog container was recreated. Select them to register them as external tables. Boathouse reads their schema from the Delta log.

## SQL editor

![Spark SQL editor with catalog-aware autocomplete and a result grid](assets/screenshots/sql-editor.png)

The editor uses CodeMirror with a Spark SQL dialect. Autocomplete suggests catalogs, schemas, tables, columns and functions from Unity Catalog. Each editor tab keeps its own SQL, catalog and schema context, compute target and result.

- Press `⌘↵` to run. Select text to run only that statement.
- Statements run asynchronously. **Cancel** interrupts the Spark job.
- The result grid sorts, filters and exports to CSV.
- The catalog tree next to the editor inserts names into the query.

## Saved queries and query history

Save, tag and reopen statements. The list has a filter, Favorites, Owner and Last modified filters, sortable columns and a star on each row.

Query History records every execution with status, duration, row count, source and referenced tables. Filter by date range, status, source, statement type, duration and text. Open a row to see the statement, metrics, timing and links.

## Notebooks

![Notebook with SQL cells and result tables](assets/screenshots/notebook.png)

Cells are SQL, Python or Markdown. Changes save automatically one second after the last edit.

- **Python kernel:** each notebook has its own namespace. Variables persist between cells. `spark` (the shared Spark Connect session), `display(df)` and `sql("...")` are preloaded. Spark and pandas DataFrames render as result grids.
- **Cell tools:** a hover toolbar for language, delete, focus mode, titles, collapse, hide code or result, move, insert, clear output and copy link. Drag cells to reorder them.
- **Run controls:** run cell, run all above, run all below, **Run all** and **Interrupt**.
- **Schedule:** creates a job with one notebook task on a cron schedule.
- **Export:** IPython (`.ipynb`) or a source file in the Databricks notebook source format, for file compatibility.
- **Outputs** are stored, so they survive a reload.

### Notebook parameters

Jobs can pass parameters to notebooks:

```python
region = dbutils.widgets.get("region")           # Python cell
dbutils.widgets.text("region", "EMEA")           # interactive default
```

```sql
SELECT * FROM unity.gold.revenue_by_region WHERE region = :region
```

Job parameters, including **Run now** overrides, take precedence over task parameters. Each notebook attempt of a job starts with its own parameter values and a fresh kernel.

## Dashboards

![Dashboard with counter, bar, pie, line and table widgets](assets/screenshots/dashboard.png)

The dashboard list shows publication status, owner and last modification time. The All, Favorites and Popular views search names, widgets and datasets.

The draft editor has a **Data** tab for SQL datasets and a **Canvas** with bar, line, area, pie, counter, table, text and filter widgets. Filter widgets apply to every dataset that has the filtered field.

- **Save draft** keeps work in progress.
- **Publish** promotes the draft to the shared view that dashboard jobs use.
- **Export dashboard** downloads the version on screen as `.lakehouse-dashboard.json`.
- **Import dashboard from file** creates a new draft from an export.

## Alerts

An alert runs a query on a schedule and compares a value with a threshold.

- **SQL & results:** preview the query.
- **Rule & delivery:** first row, sum, average, min, max, count or count distinct of a column, an operator, and a static value or a second column. **Test condition** checks live data.
- **Notifications:** webhook destinations. Notify once, or on every evaluation until the state is OK.
- **Advanced:** notify on OK, the state for an empty result, and a description.

States are OK, Triggered, Error and Not run. The alert page shows the evaluation history and every webhook delivery.

## Jobs and pipelines

![Job task graph with two dependent SQL tasks](assets/screenshots/job.png)

**Jobs** are task graphs. Tasks run SQL, a saved query or a notebook and can depend on other tasks through `depends_on`. Boathouse runs tasks in topological order. A failed task skips its downstream tasks.

- Schedules: every N minutes or hours, daily, or a cron expression with a timezone.
- The details panel configures schedules, parameters, notifications, queueing and concurrency.
- The **Runs** tab shows duration bars and a task matrix above the run list.

**Pipelines** define materialized views, streaming tables and views in Spark SQL, with expectations (`warn`, `drop` or `fail`). The editor shows the transformation files on the left. The bottom panel shows output tables, the dependency graph, update history and validation issues. An update creates its target schema when it does not exist.

## Job runs

**Runs** lists every job run with its task status graph, durations, row counts and error output.

## Data ingestion

Upload CSV, TSV, JSON, Parquet, ORC, Avro or text files to a landing zone that every Spark container can read. Preview the first 50 rows, then load the file into an external Delta table: create, replace or append. Options include header, delimiter, multi-line records and schema creation. The generated script opens in the SQL editor. The page also reports Kafka reachability.

## Compute

![Compute page with the Spark cluster, runtime, memory, cores and workers](assets/screenshots/compute.png)

The compute page shows the Spark cluster with state, runtime, memory, cores, workers and attached notebooks. The cluster page groups:

- **Connection:** runtime, driver, worker type, services, tags and advanced settings.
- **Notebook sessions**, including Detach.
- **Cluster events:** monitor start, session restarts and driver and worker changes.
- **Spark activity:** jobs, executors and workers.
- **Driver output:** the Spark Connect container log, with level filter, search and download.
- **Resource usage:** CPU, memory, active tasks, task throughput and storage memory, sampled every 15 seconds and kept for 24 hours.

**Compute targets** add more Spark Connect endpoints. See [integrations](integrations.md).

## Model registry

Register models in Unity Catalog and browse them:

- **Model page:** description, versions, activity log, an About panel, details, rename and delete.
- **Version page:** description, artifacts, delete, and copy into another model.
- **Favorites, tags and aliases** such as `@champion`. Unity Catalog OSS has no API for these, so Boathouse stores them in its own database.
- **Deployment job:** a job with the parameters `model_name` and `model_version`. It starts for every new version. The version page can start it again.

Unity Catalog OSS registers models only in a schema with a managed location. When the registration dialog creates a schema, it uses `LAKEHOUSE_MODEL_STORAGE_ROOT`.

## Serving endpoints

Serve registered MLflow models over HTTP:

- An endpoint table with status, routes, tags, creator and last modification.
- A traffic split between models and versions.
- An endpoint page with the active configuration, **Metrics** (requests, errors, p50 and max latency per minute) and **Events**.
- Query the endpoint, copy its URL or a `curl` command, edit, start, stop or delete it.

Score a model:

```bash
curl -X POST http://localhost:3002/api/serving-endpoints/my-endpoint/invocations \
  -H 'Content-Type: application/json' \
  -d '{"dataframe_records": [{"feature_a": 1.0, "feature_b": 2.0}]}'
```

The answer is `{"predictions": ...}`. The `served-model-name` header names the version that answered. A version's source must be an MLflow model directory on `s3://`, on `file:///data/...` or at an absolute path. See [limitations](limitations.md).

## Lineage

Lineage shows which tables feed which other tables. Unity Catalog OSS records no lineage, so Boathouse derives it from the statements it runs: each write target is linked to the tables that the statement read. SQL that runs outside Boathouse does not appear. See [limitations](limitations.md).

## Workspace files and search

**Files** shows a folder tree with Favorites and nested folders of notebooks, queries and dashboards. Create, rename, move and delete folders. Drag items onto folders or the breadcrumb to move them. Deleting a folder moves its contents up one level.

Press `⌘K` to search across workspace objects and Unity Catalog assets. **Recent items** lists what you opened last. The theme follows the system or is set to light or dark. **Settings → Colours** changes the accent colour.

![Dashboard in dark mode](assets/screenshots/dashboard-dark.png)

## AI guardrails

![AI guardrails playground with redacted credentials and an email address](assets/screenshots/ai-guardrails-playground.png)

**AI guardrails** in the **Workspace** group checks everything that goes to an AI model and everything that comes back. When governance is on, only administrators can open it.

- **Overview:** the edit pipeline, decision counts of the last 24 hours and the effective policy of a surface and AI identity.
- **Rulesets:** named lists of rules. Edit a ruleset as a form or as JSON. **Test these rules** runs unsaved rules on sample text. **From template** adds a ready-made ruleset.
- **AI roles:** the mode (**Enforce** or **Monitor**), rulesets, extra instructions and repair attempts.
- **AI identities:** the role, default surfaces, bound users and service accounts, allowed models and a rate limit.
- **Playground:** runs text against the policy of an identity or against chosen rulesets. **Samples** loads example input.
- **Decisions:** what the guardrails did for each request. The log stores rules and offsets, never the text.

In the **SQL editor** and in **Notebooks**, **Edit with AI** has an **AI identity** picker when more than one identity is enabled. The dialog shows the guardrail progress and a summary of findings. A user bound to an AI identity always runs as that identity, whatever the picker shows.

See [AI guardrails](ai-guardrails.md) for rule types, the default setup and limits.

## Access and API tokens

Open **Access → Service accounts** to issue an API token. Choose a scope template for the integration, then customize permissions if needed.

For CI and schedulers, choose **Job runner**. Use **Permissions** to grant `RUN` for the intended jobs. The token can start approved jobs and poll run status. See the [workspace API](api.md) for request examples and the other templates.

## Related documents

- [Feature coverage](feature-coverage.md)
- [Limitations](limitations.md)
- [Integrations](integrations.md)
- [AI guardrails](ai-guardrails.md)
