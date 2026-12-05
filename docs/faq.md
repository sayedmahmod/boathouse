# Frequently asked questions

## What is Boathouse?

Boathouse is an open-source, self-hosted web UI for a data lakehouse. It connects to Unity Catalog OSS, Apache Spark (through Spark Connect) and Delta Lake. It gives you a catalog explorer, a Spark SQL editor, notebooks, dashboards, alerts, jobs, declarative pipelines, lineage, a model registry and model serving in one browser workspace.

## Is there a web UI for Unity Catalog OSS?

Yes. Boathouse is a web UI for Unity Catalog OSS. It lists catalogs, schemas, tables, volumes, functions and models through the Unity Catalog REST API. It adds sample data, Delta history, data profiles and permissions on top. See the [user guide](user-guide.md#catalog-explorer).

## Can I run Spark SQL in the browser?

Yes. The SQL editor sends Spark SQL to a Spark Connect server through the Boathouse API. It has autocomplete from Unity Catalog, query cancellation, query history, saved queries and charts. See the [user guide](user-guide.md#sql-editor).

## Is Boathouse a Delta Lake UI?

Boathouse shows Delta table details, files, size, history and time travel with `VERSION AS OF`. It is not a separate Delta Lake viewer. It works on tables that Unity Catalog and Spark can read.

## How is Boathouse different from a managed lakehouse platform?

Boathouse is a self-hosted alternative: it runs on your own machines and uses only open-source services. It has no managed clusters, no autoscaling and no natural-language SQL assistant. See [feature coverage](feature-coverage.md) and [limitations](limitations.md).

## Is Boathouse affiliated with Databricks or the Linux Foundation?

No. Boathouse is an independent project. It is not affiliated with, endorsed by or sponsored by Databricks, Inc., the Linux Foundation, LF AI & Data, the Delta Lake project or the Apache Software Foundation. See [Trademarks and affiliation](../README.md#trademarks-and-affiliation).

## Which data stack do I need?

You need Unity Catalog OSS, a Spark Connect server with the Delta Lake and Unity Catalog connectors, and storage that Spark can read. The quickest way is the separate [open-lakehouse Docker stack](https://github.com/open-lakehouse/open-lakehouse). Boathouse does not include the data stack.

## Does Boathouse support Apache Iceberg?

Boathouse sends SQL to Spark. If your Spark session has the Iceberg runtime and catalog configured, you can query Iceberg tables from the SQL editor and notebooks. The catalog explorer shows what Unity Catalog reports.

## Can several users share one Boathouse?

Yes, with governance turned on: local users, roles, grants, service accounts and an audit log. All users share one Spark session and one API process, so give notebook and SQL access only to trusted users. See [governance and security](governance-and-security.md).

## Can I use an AI model to write SQL?

The AI assistant edits SQL and Python cells through a local Codex or Claude Code CLI, or through a registered model provider such as OpenAI, Anthropic, Gemini, Mistral or Ollama. See [integrations](integrations.md).

## Can I run Spark on another machine or in the cloud?

Yes. Add a compute target for an SSH host, a cloud VM or a Spark Connect gateway. The [Compute Kit](../compute-kit/README.md) deploys Spark Connect on a Linux host. See [integrations](integrations.md#compute-targets).

## What does Boathouse cost?

Nothing. Boathouse is free software under the [MIT License](../LICENSE). You pay only for the machines you run it on.
