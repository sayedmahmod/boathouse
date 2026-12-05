# Roadmap

These are the next milestones, from platform foundations to ecosystem integrations. Nothing on this page is implemented yet. For what works today, see [feature coverage](feature-coverage.md).

Ideas and votes are welcome in [GitHub Discussions](https://github.com/sayedmahmod/boathouse/discussions) or as feature requests.

## Notebook experience

- Per-notebook Python dependencies in isolated environments.
- An out-of-process kernel, so a failing cell cannot affect the API.
- Interactive controls for notebook parameter values.
- Python result sets as dashboard datasets.

## Compute and infrastructure

- Connect external VMs as Spark clusters, with worker discovery, health, credentials, lifecycle state and secure network configuration.
- Create, configure, resize and terminate clusters on AWS, Azure and Google Cloud through a CLI and Terraform modules.
- Provider-neutral cluster profiles, secret handling, cost visibility, autoscaling policies and audit events.

## Engineering workflow

- Git integration for notebooks, SQL, jobs, dashboards and workspace configuration: branches, diffs, commits and pull requests.
- Deployment environments with safe configuration and secret management for local, staging and production installations.

## Ecosystem and model workflows

- Marketplace integration to discover and import external datasets, tables and data products.
- Hugging Face integration for datasets and models: authenticated downloads, catalog registration, caching, version tracking and license metadata.
- Dataset and model provenance in lineage.

## Platform hardening

- External identity providers (OpenID Connect).
- Tenant isolation and end-to-end authorization across Spark, Unity Catalog and object storage.
- Production observability, structured audit logs, notifications and health checks.
- End-to-end tests for SQL execution, jobs, notebooks, cluster lifecycle, Git operations and cloud provisioning.
