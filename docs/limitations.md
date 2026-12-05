# Limitations

These limits come from the open-source components or from design decisions. Each entry says what happens and what to do.

## Lineage is derived, not recorded

Unity Catalog OSS stores no lineage. Boathouse builds the graph from the statements it runs: it links each write target to the tables that the statement read.

- Files loaded through a temporary view, as on the ingestion page, appear as the file path that fed the table.
- Tables that no longer exist in Unity Catalog are hidden.
- SQL that runs outside Boathouse does not appear.

## Unity Catalog has no column metadata for Spark-created tables

Unity Catalog returns an empty `columns` list for tables that the Spark connector creates, even for an explicit `CREATE TABLE (...)`. The API falls back to `DESCRIBE TABLE` in Spark, so the UI shows the real schema.

## Managed tables use local paths, not S3

The Unity Catalog Spark connector always requests temporary path credentials. Unity Catalog OSS returns a static placeholder session token, and SeaweedFS rejects it with HTTP 403. Catalog-managed tables on `s3://` therefore cannot be written.

Direct path writes such as `spark.write.save("s3a://...")` work. Boathouse stores catalog tables under `file:///data/warehouse`, a host directory mounted into every Spark container.

## Python cells run inside the API process

The notebook kernel is a namespace in the FastAPI process, not a separate Jupyter kernel.

- A cell can use every package installed in `backend/.venv`.
- A cell can affect the API, for example by using all memory.
- **Interrupt** raises an exception in the cell thread and cancels its Spark jobs. A cell blocked in native code stops only when that call returns.

Give notebook access only to trusted users. See [governance and security](governance-and-security.md).

## Model serving runs inside the API process

Served models load with `mlflow.pyfunc` into the FastAPI process, on CPU, with the packages of `backend/.venv`. `mlflow-skinny`, `scikit-learn`, `cloudpickle` and `skops` come with `requirements.txt`. A model that needs other libraries fails to load, and its endpoint shows **Not ready (Update failed)** with the error under **Events**. Boathouse has no scale-to-zero, GPU serving or AI gateway.

## Compute is observable, not controllable

Spark standalone reports workers, cores and memory, but has no API to create or resize clusters. Boathouse shows this state and restarts the Spark Connect session. To run Spark on other machines, use [compute targets](integrations.md#compute-targets).

## File names that start with `_` or `.`

Spark ignores files whose names start with `_` or `.`. The upload endpoint rejects such names, because Spark would read them as empty.

## Dropping a catalog can restart the Spark session

Spark keeps a loaded catalog plugin for the whole session, so a dropped catalog stays in `SHOW CATALOGS`. When nothing runs, Boathouse starts a new session at once. Notebook variables survive, and DataFrames are rebuilt on the next run. When work is running, Boathouse tells you, and **Compute → Restart** clears the catalog later.

## Single-tenant execution

All users share one Spark Connect session and one API process. Grants control what the Boathouse API returns. They do not isolate Spark, Unity Catalog or object storage. Row filters, column masks and per-user Spark isolation are not available.
