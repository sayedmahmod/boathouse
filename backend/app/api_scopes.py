"""API token policies and the explicit map from HTTP operations to scopes."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

# Use matched route templates, so a new endpoint or HTTP method needs a decision.
_OPERATIONS = {
    "ai:edit": (
        "POST /api/ai/edit",
    ),
    "ai:manage": (
        "POST /api/ai/install",
        "POST /api/ai/usage/reset",
        "PUT /api/ai/settings",
    ),
    "ai:read": (
        "GET /api/ai/status",
    ),
    "alerts:execute": (
        "POST /api/alerts/test-condition",
        "POST /api/alerts/{aid}/evaluate",
    ),
    "alerts:manage": (
        "DELETE /api/alerts/{aid}",
        "PATCH /api/alerts/{aid}",
        "POST /api/alerts",
        "POST /api/alerts/{aid}/clone",
    ),
    "alerts:read": (
        "GET /api/alerts",
        "GET /api/alerts/{aid}",
        "GET /api/alerts/{aid}/events",
        "GET /api/alerts/{aid}/notifications",
    ),
    "catalog:browse": (
        "GET /api/catalog/catalogs",
        "GET /api/catalog/catalogs/{catalog}/schemas",
        "GET /api/catalog/catalogs/{catalog}/schemas/{schema}/objects",
        "GET /api/catalog/tables/{full_name}",
        "GET /api/catalog/tree",
    ),
    "catalog:inspect": (
        "GET /api/catalog/external-locations",
        "GET /api/catalog/functions/{full_name}",
        "GET /api/catalog/tables/{full_name}/detail",
        "GET /api/catalog/tables/{full_name}/history",
        "GET /api/catalog/unregistered-tables",
        "GET /api/catalog/volumes/{full_name}",
        "GET /api/sql/completion",
    ),
    "catalog:manage": (
        "DELETE /api/catalog/catalogs/{name}",
        "DELETE /api/catalog/schemas/{full_name}",
        "DELETE /api/catalog/tables/{full_name}",
        "POST /api/catalog/catalogs",
        "POST /api/catalog/catalogs/{catalog}/schemas",
        "POST /api/catalog/register-tables",
        "PUT /api/catalog/tables/{full_name}/comment",
    ),
    "catalog:select": (
        "GET /api/catalog/tables/{full_name}/profile",
        "GET /api/catalog/tables/{full_name}/sample",
    ),
    "compute:logs": (
        "GET /api/compute/driver-logs",
    ),
    "compute:manage": (
        "POST /api/compute/connect/restart-session",
    ),
    "compute:read": (
        "GET /api/compute/cluster",
        "GET /api/compute/events",
        "GET /api/compute/executors",
        "GET /api/compute/health",
        "GET /api/compute/metrics",
        "GET /api/compute/notebooks",
        "GET /api/compute/spark-jobs",
    ),
    "dashboards:manage": (
        "DELETE /api/dashboards/{did}",
        "PATCH /api/dashboards/{did}",
        "POST /api/dashboards",
        "POST /api/dashboards/{did}/publish",
        "PUT /api/dashboards/{did}/draft",
    ),
    "dashboards:read": (
        "GET /api/dashboards",
        "GET /api/dashboards/{did}",
    ),
    "dashboards:refresh": (
        "POST /api/dashboards/{did}/refresh",
    ),
    "files:manage": (
        "DELETE /api/ingestion/files/{name}",
        "PUT /api/ingestion/files/{name}",
    ),
    "files:read": (
        "GET /api/ingestion/files",
    ),
    "guardrails:evaluate": (
        "POST /api/guardrails/evaluate",
    ),
    "guardrails:manage": (
        "DELETE /api/guardrails/events",
        "DELETE /api/guardrails/identities/{identity_id}",
        "DELETE /api/guardrails/roles/{role_id}",
        "DELETE /api/guardrails/rulesets/{ruleset_id}",
        "POST /api/guardrails/identities",
        "POST /api/guardrails/roles",
        "POST /api/guardrails/rulesets",
        "PUT /api/guardrails/identities/{identity_id}",
        "PUT /api/guardrails/roles/{role_id}",
        "PUT /api/guardrails/rulesets/{ruleset_id}",
    ),
    "guardrails:read": (
        "GET /api/guardrails/catalog",
        "GET /api/guardrails/defaults",
        "GET /api/guardrails/events",
        "GET /api/guardrails/identities",
        "GET /api/guardrails/overview",
        "GET /api/guardrails/policy",
        "GET /api/guardrails/roles",
        "GET /api/guardrails/rulesets",
    ),
    "integrations:manage": (
        "DELETE /api/integrations/catalog",
        "DELETE /api/integrations/compute/{target_id}",
        "DELETE /api/integrations/models/{model_id}",
        "DELETE /api/integrations/providers/{provider_id}",
        "POST /api/integrations/compute",
        "POST /api/integrations/compute/{target_id}/test",
        "POST /api/integrations/models",
        "POST /api/integrations/providers",
        "PUT /api/integrations/catalog",
        "PUT /api/integrations/compute/{target_id}",
        "PUT /api/integrations/compute/{target_id}/default",
        "PUT /api/integrations/providers/{provider_id}",
    ),
    "integrations:read": (
        "GET /api/integrations/adapter-docs/{filename}",
        "GET /api/integrations/catalog",
        "GET /api/integrations/compute",
        "GET /api/integrations/compute-kit.tar.gz",
        "GET /api/integrations/kit/{filename}",
        "GET /api/integrations/models",
        "GET /api/integrations/providers",
        "GET /api/integrations/providers/{provider_id}/models",
    ),
    "jobs:cancel": (
        "POST /api/automation/jobs/{job_id}/runs/{run_id}/cancel",
    ),
    "jobs:execute": (
        "POST /api/jobs/runs/{run_id}/cancel",
        "POST /api/jobs/runs/{run_id}/repair",
        "POST /api/jobs/{jid}/run",
    ),
    "jobs:manage": (
        "DELETE /api/jobs/{jid}",
        "PATCH /api/jobs/{jid}",
        "POST /api/jobs",
        "POST /api/jobs/{jid}/notifications/test",
        "POST /api/jobs/{jid}/validate",
    ),
    "jobs:read": (
        "GET /api/jobs",
        "GET /api/jobs/runs/all",
        "GET /api/jobs/runs/detail/{run_id}",
        "GET /api/jobs/{jid}",
        "GET /api/jobs/{jid}/matrix",
        "GET /api/jobs/{jid}/notifications/log",
        "GET /api/jobs/{jid}/runs",
    ),
    "jobs:repair": (
        "POST /api/automation/jobs/{job_id}/runs/{run_id}/repair",
    ),
    "jobs:run": (
        "POST /api/automation/jobs/{job_id}/run",
    ),
    "jobs:status": (
        "GET /api/automation/jobs",
        "GET /api/automation/jobs/{job_id}/runs",
        "GET /api/automation/jobs/{job_id}/runs/{run_id}",
    ),
    "lineage:read": (
        "GET /api/lineage/graph",
        "GET /api/lineage/table/{full_name}",
    ),
    "models:deploy": (
        "POST /api/catalog/models/{full_name}/versions/{version}/deployment",
        "PUT /api/catalog/models/{full_name}/deployment-job",
    ),
    "models:generate": (
        "POST /api/integrations/models/{model_id}/generate",
    ),
    "models:manage": (
        "DELETE /api/catalog/models/{full_name}",
        "DELETE /api/catalog/models/{full_name}/aliases/{alias}",
        "DELETE /api/catalog/models/{full_name}/versions/{version}",
        "PATCH /api/catalog/models/{full_name}",
        "PATCH /api/catalog/models/{full_name}/versions/{version}",
        "POST /api/catalog/models",
        "POST /api/catalog/models/{full_name}/versions",
        "PUT /api/catalog/models/{full_name}/aliases/{alias}",
    ),
    "models:read": (
        "GET /api/catalog/models",
        "GET /api/catalog/models/{full_name}",
        "GET /api/catalog/models/{full_name}/versions/{version}",
    ),
    "notebooks:execute": (
        "POST /api/notebooks/{nid}/cells/{cell_id}/run",
        "POST /api/notebooks/{nid}/kernel/interrupt",
        "POST /api/notebooks/{nid}/kernel/restart",
        "POST /api/notebooks/{nid}/run",
    ),
    "notebooks:manage": (
        "DELETE /api/notebooks/{nid}",
        "DELETE /api/notebooks/{nid}/outputs",
        "PATCH /api/notebooks/{nid}",
        "POST /api/notebooks",
    ),
    "notebooks:read": (
        "GET /api/notebooks",
        "GET /api/notebooks/{nid}",
        "GET /api/notebooks/{nid}/kernel",
        "GET /api/notebooks/{nid}/outputs",
    ),
    "pipelines:data": (
        "GET /api/pipelines/{pid}/datasets/{name}/preview",
    ),
    "pipelines:manage": (
        "DELETE /api/pipelines/{pid}",
        "PATCH /api/pipelines/{pid}",
        "POST /api/pipelines",
        "POST /api/pipelines/{pid}/validate",
    ),
    "pipelines:read": (
        "GET /api/pipelines",
        "GET /api/pipelines/updates/detail/{update_id}",
        "GET /api/pipelines/{pid}",
        "GET /api/pipelines/{pid}/graph",
        "GET /api/pipelines/{pid}/updates",
    ),
    "pipelines:run": (
        "POST /api/pipelines/updates/{update_id}/stop",
        "POST /api/pipelines/{pid}/start",
    ),
    "queries:manage": (
        "DELETE /api/sql/saved/{qid}",
        "PATCH /api/sql/saved/{qid}",
        "POST /api/sql/saved",
    ),
    "queries:read": (
        "GET /api/sql/saved",
        "GET /api/sql/saved/{qid}",
    ),
    "serving:invoke": (
        "POST /api/serving-endpoints/{name}/invocations",
    ),
    "serving:manage": (
        "DELETE /api/serving-endpoints/{name}",
        "PATCH /api/serving-endpoints/{name}",
        "POST /api/serving-endpoints",
        "POST /api/serving-endpoints/{name}/start",
        "POST /api/serving-endpoints/{name}/stop",
        "PUT /api/serving-endpoints/{name}/config",
    ),
    "serving:read": (
        "GET /api/serving-endpoints",
        "GET /api/serving-endpoints/{name}",
        "GET /api/serving-endpoints/{name}/events",
        "GET /api/serving-endpoints/{name}/example",
        "GET /api/serving-endpoints/{name}/metrics",
    ),
    "sql:execute": (
        "POST /api/sql/execute",
        "POST /api/sql/queries/{query_id}/cancel",
    ),
    "sql:history": (
        "GET /api/sql/history",
        "GET /api/sql/history/stats",
        "GET /api/sql/queries/{query_id}",
        "GET /api/sql/queries/{query_id}/export",
    ),
    "streaming:read": (
        "GET /api/streaming/status",
    ),
    "workspace:manage": (
        "DELETE /api/workspace/folders/{fid}",
        "PATCH /api/workspace/folders/{fid}",
        "PATCH /api/workspace/objects/{kind}/{oid}",
        "POST /api/workspace/folders",
        "POST /api/workspace/recents",
    ),
    "workspace:read": (
        "GET /api/config",
        "GET /api/workspace/favorites",
        "GET /api/workspace/folders",
        "GET /api/workspace/objects",
        "GET /api/workspace/recents",
        "GET /api/workspace/search",
        "GET /api/workspace/summary",
        "GET /api/workspace/views",
    ),
}

ROUTE_SCOPES = {operation: scope for scope, operations in _OPERATIONS.items() for operation in operations}
JOB_SCOPES = frozenset({"jobs:run", "jobs:status", "jobs:cancel", "jobs:repair"})
CATALOG_GRANT_SCOPES = frozenset({"catalog:browse", "catalog:select"})
PUBLIC_OPERATIONS = frozenset({"GET /api/health", "GET /api/auth/status", "POST /api/auth/login"})
SESSION_OPERATIONS = frozenset({
    "POST /api/auth/logout",
    "POST /api/auth/password",
    "GET /api/governance",
    "GET /api/governance/audit",
    "GET /api/governance/api-scopes",
    "POST /api/governance/principals",
    "PATCH /api/governance/principals/{principal_id}",
    "PUT /api/governance/principals/{principal_id}/roles",
    "POST /api/governance/principals/{principal_id}/tokens",
    "DELETE /api/governance/tokens/{token_id}",
    "POST /api/governance/roles",
    "DELETE /api/governance/roles/{role_id}",
    "POST /api/governance/grants",
    "DELETE /api/governance/grants/{grant_id}",
})
TOKEN_INFO = "GET /api/automation/token"


@dataclass(frozen=True)
class Scope:
    label: str
    description: str
    trusted: bool = False


SCOPES = {
    "jobs:status": Scope("Approved job status", "List approved jobs, their runs and task statuses."),
    "jobs:run": Scope("Start approved jobs", "Run jobs with saved parameters."),
    "jobs:cancel": Scope("Cancel approved job runs", "Cancel runs started by this service account."),
    "jobs:repair": Scope("Repair approved job runs", "Retry failed tasks in runs started by this service account."),
    "jobs:read": Scope("Job definitions and results", "Read all job definitions, run history, task output and notifications.", True),
    "jobs:execute": Scope("Run any job", "Start, repair and cancel any job run, with parameter overrides.", True),
    "jobs:manage": Scope("Manage jobs", "Create, update, delete and validate jobs, or test a notification.", True),
    "catalog:browse": Scope("Granted catalog metadata", "Browse Unity Catalog objects covered by workspace grants."),
    "catalog:select": Scope("Granted table data", "Read samples and profiles for tables with a SELECT grant."),
    "catalog:all": Scope("All catalog data", "Browse and sample all catalog tables.", True),
    "catalog:inspect": Scope("Catalog internals", "Read storage and object details, table history and SQL completions.", True),
    "catalog:manage": Scope("Manage catalog", "Create, register, update and delete Unity Catalog objects.", True),
    "sql:history": Scope("SQL history and results", "Read and export workspace SQL history and results.", True),
    "sql:execute": Scope("Execute SQL", "Submit and cancel SQL with the gateway's Spark identity.", True),
    "queries:read": Scope("Read saved queries", "Read workspace SQL assets.", True),
    "queries:manage": Scope("Manage saved queries", "Create, edit and delete saved queries.", True),
    "notebooks:read": Scope("Read notebooks", "Read notebook source, outputs and kernel state.", True),
    "notebooks:manage": Scope("Manage notebooks", "Create, edit and delete notebooks and outputs.", True),
    "notebooks:execute": Scope("Execute notebooks", "Run cells and control kernels with the gateway's privileges.", True),
    "dashboards:read": Scope("Read dashboards", "Read dashboard definitions and published layouts.", True),
    "dashboards:manage": Scope("Manage dashboards", "Create, edit, publish and delete dashboards.", True),
    "dashboards:refresh": Scope("Refresh dashboards", "Execute queries for a dashboard refresh.", True),
    "pipelines:read": Scope("Read pipelines", "Read definitions, graphs and update history.", True),
    "pipelines:data": Scope("Preview pipeline data", "Read data from pipeline tables.", True),
    "pipelines:manage": Scope("Manage pipelines", "Create, edit, validate and delete pipeline definitions.", True),
    "pipelines:run": Scope("Operate pipelines", "Start pipeline updates and stop active updates.", True),
    "alerts:read": Scope("Read alerts", "Read rules, events and notification history.", True),
    "alerts:manage": Scope("Manage alerts", "Create, edit, clone and delete alerts.", True),
    "alerts:execute": Scope("Evaluate alerts", "Test conditions or evaluate saved alerts.", True),
    "compute:read": Scope("Monitor compute", "Read cluster health, executors, Spark jobs and metrics.", True),
    "compute:logs": Scope("Read driver logs", "Read Spark driver logs.", True),
    "compute:manage": Scope("Manage compute", "Restart the Spark Connect session.", True),
    "files:read": Scope("List staged files", "Read staged file names and metadata.", True),
    "files:manage": Scope("Manage staged files", "Upload and delete staged files.", True),
    "lineage:read": Scope("Read lineage", "Read the workspace lineage graph.", True),
    "streaming:read": Scope("Monitor streaming", "Read streaming status.", True),
    "workspace:read": Scope("Read workspace", "Read configuration, search results and workspace objects.", True),
    "workspace:manage": Scope("Manage workspace objects", "Organize folders and objects and register recent activity.", True),
    "models:read": Scope("Read registered models", "Read models, aliases and version metadata.", True),
    "models:manage": Scope("Manage registered models", "Create, update and delete models, aliases and versions.", True),
    "models:deploy": Scope("Deploy registered models", "Configure and launch model deployment jobs.", True),
    "models:generate": Scope("Use external models", "Generate text through a configured external model.", True),
    "serving:read": Scope("Read serving endpoints", "Read endpoint configuration, examples, events and metrics.", True),
    "serving:invoke": Scope("Invoke serving endpoints", "Send inference requests to any deployed endpoint.", True),
    "serving:manage": Scope("Manage serving endpoints", "Create, update, start, stop and delete endpoints.", True),
    "integrations:read": Scope("Read integrations", "Read provider and compute configuration and download adapter resources.", True),
    "integrations:manage": Scope("Manage integrations", "Change providers, external models and connections.", True),
    "ai:read": Scope("Read AI configuration", "Read provider availability and workspace AI usage.", True),
    "ai:edit": Scope("Use guarded AI editing", "Edit text or code with the service account's assigned AI identity."),
    "ai:manage": Scope("Manage AI settings", "Set the active model, install providers or reset usage.", True),
    "guardrails:read": Scope("Read AI guardrails", "Read rules, roles, AI identities, policies and guardrail events.", True),
    "guardrails:evaluate": Scope("Test AI guardrails", "Evaluate submitted text against an AI policy.", True),
    "guardrails:manage": Scope("Manage AI guardrails", "Change AI rulesets, roles and identities or clear events.", True),
}


@dataclass(frozen=True)
class Template:
    label: str
    description: str
    scopes: tuple[str, ...]


TEMPLATES = {
    "job-runner": Template("Job runner", "Start approved jobs and poll their status from a CI pipeline or scheduler.",
                           ("jobs:run", "jobs:status")),
    "job-monitor": Template("Job monitor", "Read approved jobs and run history.", ("jobs:status",)),
    "job-operator": Template("Job operator", "Start and monitor approved jobs, and cancel or repair service runs.",
                             ("jobs:run", "jobs:status", "jobs:cancel", "jobs:repair")),
    "job-admin": Template("Job administration", "Manage all jobs and runs, including parameter overrides.",
                          ("jobs:read", "jobs:manage", "jobs:execute")),
    "catalog-reader": Template("Catalog reader", "Browse objects allowed by catalog grants.", ("catalog:browse",)),
    "data-reader": Template("Table data reader", "Browse the catalog and read samples covered by SELECT grants.",
                            ("catalog:browse", "catalog:select")),
    "sql-client": Template("SQL client", "Run Spark SQL, read results and manage saved queries.",
                           ("sql:execute", "sql:history", "catalog:inspect", "queries:read", "queries:manage")),
    "compute-monitor": Template("Compute monitor", "Read Spark and streaming metrics.",
                                ("compute:read", "streaming:read")),
    "pipeline-operator": Template("Pipeline operator", "Monitor, start and stop pipeline updates.",
                                  ("pipelines:read", "pipelines:run")),
    "model-client": Template("Model serving client", "Call deployed inference endpoints.", ("serving:invoke",)),
    "ai-service": Template("Guarded AI service", "Use AI editing with a bound AI identity.", ("ai:edit",)),
    "workspace-read": Template("Workspace reporting", "Read workspace objects and operational metadata.",
                               ("workspace:read", "jobs:read", "pipelines:read", "dashboards:read",
                                "compute:read", "streaming:read", "lineage:read", "alerts:read")),
    "workspace-admin": Template("Workspace automation", "Manage workspace features with trusted automation.", tuple(SCOPES)),
}

TokenRef = Annotated[str, Field(min_length=1, max_length=128)]


class Policy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scopes: frozenset[str] = Field(min_length=1, max_length=len(SCOPES))
    template_id: str | None = None
    job_ids: frozenset[TokenRef] | None = Field(default=None, min_length=1, max_length=200)


def catalog() -> dict:
    return {
        "scopes": [
            {"id": key, "label": scope.label, "description": scope.description, "trusted": scope.trusted,
             "operations": _OPERATIONS.get(key, (*_OPERATIONS["catalog:browse"], *_OPERATIONS["catalog:select"]))}
            for key, scope in SCOPES.items()
        ],
        "templates": [
            {"id": key, "label": template.label, "description": template.description, "scopes": template.scopes}
            for key, template in TEMPLATES.items()
        ],
        "job_scopes": sorted(JOB_SCOPES),
    }


def policy_info(policy: Policy | None) -> dict:
    return {
        "scopes": sorted(policy.scopes) if policy else None,
        "template_id": policy.template_id if policy else None,
        "job_ids": sorted(policy.job_ids) if policy and policy.job_ids else None,
    }


def permitted(policy: Policy, scope: str) -> bool:
    return scope in policy.scopes or (scope in CATALOG_GRANT_SCOPES and "catalog:all" in policy.scopes)


def annotate_openapi(schema: dict) -> None:
    schemes = schema.setdefault("components", {}).setdefault("securitySchemes", {})
    if "BoathouseToken" in schemes:
        return
    schemes.update({
        "BoathouseToken": {"type": "http", "scheme": "bearer", "description": "A Boathouse service account API token."},
        "WorkspaceSession": {"type": "apiKey", "in": "cookie", "name": "open_lakehouse_session"},
    })
    for path, methods in schema["paths"].items():
        for method, operation in methods.items():
            action = f"{method.upper()} {path}"
            if action in PUBLIC_OPERATIONS:
                continue
            scope = ROUTE_SCOPES.get(action)
            session = [{"WorkspaceSession": []}]
            if scope:
                operation["x-boathouse-scope"] = scope
                operation["security"] = [{"BoathouseToken": []}]
                if scope not in JOB_SCOPES:
                    operation["security"].extend(session)
                if scope in CATALOG_GRANT_SCOPES:
                    operation["x-boathouse-alternative-scopes"] = ["catalog:all"]
            else:
                operation["security"] = [{"BoathouseToken": []}] if action == TOKEN_INFO else session
