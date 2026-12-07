/** Typed client for the workspace API.
 *
 * Requests go to /api/*, which next.config.ts rewrites to the FastAPI gateway,
 * so the browser never needs CORS or a second origin.
 */
import type {
  AiStatus,
  AiUsageSummary,
  Alert,
  AlertEvent,
  ConditionResult,
  AppConfig,
  ClusterOverview,
  ColumnProfile,
  Dashboard,
  DashboardData,
  DashboardDefinition,
  DashboardDetail,
  Executor,
  HistoryEntry,
  Job,
  JobMatrix,
  JobRun,
  KernelInfo,
  LandingFile,
  LandingZone,
  LineageEdge,
  Notebook,
  NotebookCell,
  Pipeline,
  PipelineGraph,
  PipelineUpdate,
  QueryResult,
  SavedQuery,
  SchemaObjects,
  SearchResult,
  ServiceHealth,
  ComputeMetrics,
  ComputeEvent,
  DriverLogs,
  AttachedNotebook,
  SparkJob,
  UCCatalog,
  UCFunction,
  UCModel,
  UCModelVersion,
  ServedEntity,
  ServingEndpoint,
  ServingEvent,
  ServingMetrics,
  DeploymentJobRef,
  UCSchema,
  UCTable,
  UCVolume,
  WorkspaceFolder,
  WorkspaceObject,
  WorkspaceSummary,
} from "./types";
import type {
  AiIdentity, AiIdentityInput, AiRole, AiRoleInput, EffectivePolicy, EvaluationInput, EvaluationResult, GuardrailCatalog,
  GuardrailEvent, GuardrailOverview, GuardrailRule, GuardrailRuleset, GuardrailRulesetInput, GuardrailStreamEvent,
  GuardrailTrail, WorkspacePrincipalRef,
} from "./guardrails";
import type { ApiScopeCatalog, ApiTokenInput, GovernanceAudit, GovernanceGrant, GovernancePrincipal, GovernanceRole, GovernanceSnapshot, WorkspaceSession } from "./governance";

import type {
  CatalogConnection, ComputeInput, ComputeProbe, ComputeTarget, ComputeTargets, CredentialInput,
  ExternalModel, ExternalModelInput, ProviderConnection, ProviderConnections, ProviderInput, ProviderModel,
} from "./integrations";

const BASE = "/api";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Open-Lakehouse-Request": "workspace",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });

  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      detail = typeof body?.detail === "string" ? body.detail : JSON.stringify(body?.detail ?? body);
    } catch {
      /* response had no JSON body — keep the status line */
    }
    if (res.status === 401 && !path.startsWith("/auth/") && typeof window !== "undefined") {
      window.dispatchEvent(new Event("lakehouse:unauthorized"));
    }
    throw new ApiError(detail, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const get = <T>(path: string) => request<T>(path);
const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
const patch = <T>(path: string, body: unknown) =>
  request<T>(path, { method: "PATCH", body: JSON.stringify(body) });
const put = <T>(path: string, body: unknown) =>
  request<T>(path, { method: "PUT", body: JSON.stringify(body) });
const del = <T>(path: string) => request<T>(path, { method: "DELETE" });

/** URL-safe encoding for dotted Unity Catalog identifiers. */
const enc = (value: string) => encodeURIComponent(value);

export const api = {
  config: () => get<AppConfig>("/config"),

  integrations: {
    providers: () => get<ProviderConnections>("/integrations/providers"),
    addProvider: (body: ProviderInput) => post<ProviderConnection>("/integrations/providers", body),
    saveProvider: (id: string, body: ProviderInput) => put<ProviderConnection>(`/integrations/providers/${enc(id)}`, body),
    removeProvider: (id: string) => del<void>(`/integrations/providers/${enc(id)}`),
    providerModels: (id: string) => get<ProviderModel[]>(`/integrations/providers/${enc(id)}/models`),
    models: () => get<ExternalModel[]>("/integrations/models"),
    addModel: (body: ExternalModelInput) => post<ExternalModel>("/integrations/models", body),
    removeModel: (id: string) => del<void>(`/integrations/models/${enc(id)}`),
    generate: (id: string, prompt: string) =>
      post<{ output: string; duration_ms?: number }>(`/integrations/models/${enc(id)}/generate`, { prompt }),
    compute: () => get<ComputeTargets>("/integrations/compute"),
    addCompute: (body: ComputeInput) => post<ComputeTarget>("/integrations/compute", body),
    saveCompute: (id: string, body: ComputeInput) => put<ComputeTarget>(`/integrations/compute/${enc(id)}`, body),
    removeCompute: (id: string) => del<void>(`/integrations/compute/${enc(id)}`),
    testCompute: (id: string) => post<ComputeProbe>(`/integrations/compute/${enc(id)}/test`),
    defaultCompute: (id: string) => put<ComputeTargets>(`/integrations/compute/${enc(id)}/default`, {}),
    catalog: () => get<CatalogConnection>("/integrations/catalog"),
    saveCatalog: (body: CredentialInput & { url: string; spark_url: string }) =>
      put<CatalogConnection>("/integrations/catalog", body),
    resetCatalog: () => del<CatalogConnection>("/integrations/catalog"),
  },

  auth: {
    status: () => get<WorkspaceSession>("/auth/status"),
    login: (username: string, password: string) => post<WorkspaceSession>("/auth/login", { username, password }),
    logout: () => post<WorkspaceSession>("/auth/logout"),
    changePassword: (current: string, new_password: string) => post<{ status: string }>("/auth/password", { current, new_password }),
  },

  governance: {
    snapshot: () => get<GovernanceSnapshot>("/governance"),
    scopeCatalog: () => get<ApiScopeCatalog>("/governance/api-scopes"),
    audit: () => get<GovernanceAudit[]>("/governance/audit?limit=200"),
    createPrincipal: (body: { name: string; kind: "user" | "service"; is_admin?: boolean; password?: string }) =>
      post<GovernancePrincipal>("/governance/principals", body),
    updatePrincipal: (id: string, body: { enabled?: boolean; is_admin?: boolean; password?: string }) =>
      patch<GovernancePrincipal>(`/governance/principals/${enc(id)}`, body),
    setRoles: (id: string, role_ids: string[]) => put<void>(`/governance/principals/${enc(id)}/roles`, { role_ids }),
    createRole: (name: string, description: string) => post<GovernanceRole>("/governance/roles", { name, description }),
    deleteRole: (id: string) => del<void>(`/governance/roles/${enc(id)}`),
    grant: (body: { subject_type: "principal" | "role"; subject_id: string; level: GovernanceGrant["level"]; path: string; privilege: GovernanceGrant["privilege"] }) =>
      post<{ id: string }>("/governance/grants", body),
    revoke: (id: string) => del<void>(`/governance/grants/${enc(id)}`),
    issueToken: (id: string, body: ApiTokenInput) =>
      post<{ id: string; secret: string; expires_at: string }>(`/governance/principals/${enc(id)}/tokens`, body),
    revokeToken: (id: string) => del<void>(`/governance/tokens/${enc(id)}`),
  },

  guardrails: {
    overview: () => get<GuardrailOverview>("/guardrails/overview"),
    catalog: () => get<GuardrailCatalog>("/guardrails/catalog"),
    defaults: () => get<(GuardrailRulesetInput & { rules: GuardrailRule[] })[]>("/guardrails/defaults"),
    rulesets: () => get<GuardrailRuleset[]>("/guardrails/rulesets"),
    createRuleset: (body: GuardrailRulesetInput) => post<GuardrailRuleset>("/guardrails/rulesets", body),
    saveRuleset: (id: string, body: GuardrailRulesetInput) => put<GuardrailRuleset>(`/guardrails/rulesets/${enc(id)}`, body),
    deleteRuleset: (id: string) => del<void>(`/guardrails/rulesets/${enc(id)}`),
    roles: () => get<AiRole[]>("/guardrails/roles"),
    createRole: (body: AiRoleInput) => post<AiRole>("/guardrails/roles", body),
    saveRole: (id: string, body: AiRoleInput) => put<AiRole>(`/guardrails/roles/${enc(id)}`, body),
    deleteRole: (id: string) => del<void>(`/guardrails/roles/${enc(id)}`),
    identities: () => get<{ identities: AiIdentity[]; principals: WorkspacePrincipalRef[] }>("/guardrails/identities"),
    createIdentity: (body: AiIdentityInput) => post<AiIdentity>("/guardrails/identities", body),
    saveIdentity: (id: string, body: AiIdentityInput) => put<AiIdentity>(`/guardrails/identities/${enc(id)}`, body),
    deleteIdentity: (id: string) => del<void>(`/guardrails/identities/${enc(id)}`),
    policy: (surface: string, identityId = "") =>
      get<EffectivePolicy>(`/guardrails/policy?surface=${enc(surface)}&identity_id=${enc(identityId)}`),
    evaluate: (body: EvaluationInput) => post<EvaluationResult>("/guardrails/evaluate", body),
    events: (filters: { decision?: string; identity_id?: string; stage?: string } = {}) => {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value) as [string, string][]);
      return get<GuardrailEvent[]>(`/guardrails/events?${query}`);
    },
    clearEvents: () => del<void>("/guardrails/events"),
  },

  catalog: {
    catalogs: () => get<UCCatalog[]>("/catalog/catalogs"),
    createCatalog: (body: { name: string; comment?: string; storage_root?: string }) =>
      post<UCCatalog>("/catalog/catalogs", body),
    dropCatalog: (name: string, force = false) =>
      del<{ status: string; session_reset?: boolean; session_stale?: boolean }>(`/catalog/catalogs/${enc(name)}?force=${force}`),
    schemas: (catalog: string) => get<UCSchema[]>(`/catalog/catalogs/${enc(catalog)}/schemas`),
    createSchema: (catalog: string, body: { name: string; comment?: string; storage_root?: string }) =>
      post<UCSchema>(`/catalog/catalogs/${enc(catalog)}/schemas`, body),
    dropSchema: (fullName: string, force = false) =>
      del<{ status: string }>(`/catalog/schemas/${enc(fullName)}?force=${force}`),
    objects: (catalog: string, schema: string) =>
      get<SchemaObjects>(`/catalog/catalogs/${enc(catalog)}/schemas/${enc(schema)}/objects`),
    table: (fullName: string) => get<UCTable>(`/catalog/tables/${enc(fullName)}`),
    dropTable: (fullName: string, purge = false) =>
      del<{ status: string; files_deleted?: boolean }>(`/catalog/tables/${enc(fullName)}?purge=${purge}`),
    unregisteredTables: () =>
      get<{ tables: { full_name: string; location: string }[]; directory: string }>("/catalog/unregistered-tables"),
    registerTables: (tables: { full_name: string; location: string }[]) =>
      post<{ results: { full_name: string; status: string; error?: string }[] }>("/catalog/register-tables", { tables }),
    setTableComment: (fullName: string, comment: string) =>
      put<{ status: string }>(`/catalog/tables/${enc(fullName)}/comment`, { comment }),
    sample: (fullName: string, limit = 100) =>
      get<QueryResult>(`/catalog/tables/${enc(fullName)}/sample?limit=${limit}`),
    history: (fullName: string, limit = 50) =>
      get<QueryResult>(`/catalog/tables/${enc(fullName)}/history?limit=${limit}`),
    detail: (fullName: string) => get<QueryResult>(`/catalog/tables/${enc(fullName)}/detail`),
    profile: (fullName: string) =>
      get<{ row_count: number; columns: ColumnProfile[] }>(`/catalog/tables/${enc(fullName)}/profile`),
    volume: (fullName: string) => get<UCVolume>(`/catalog/volumes/${enc(fullName)}`),
    func: (fullName: string) => get<UCFunction>(`/catalog/functions/${enc(fullName)}`),
    externalLocations: () =>
      get<{ external_locations: unknown[]; credentials: unknown[]; storage_root: string }>(
        "/catalog/external-locations",
      ),
    tree: () => get<{ name: string; comment?: string; schemas: string[] }[]>("/catalog/tree"),
    models: () => get<UCModel[]>("/catalog/models"),
    model: (fullName: string) => get<UCModel>(`/catalog/models/${enc(fullName)}`),
    registerModel: (body: { catalog: string; schema_name: string; name: string; comment?: string }) =>
      post<UCModel>("/catalog/models", body),
    dropModel: (fullName: string) => del<{ status: string }>(`/catalog/models/${enc(fullName)}`),
    addModelVersion: (fullName: string, body: { source: string; run_id?: string; comment?: string }) =>
      post<UCModelVersion>(`/catalog/models/${enc(fullName)}/versions`, body),
    updateModel: (fullName: string, body: { comment?: string; new_name?: string; favorite?: boolean; tags?: Record<string, string> }) =>
      patch<UCModel>(`/catalog/models/${enc(fullName)}`, body),
    modelVersion: (fullName: string, version: number) =>
      get<UCModelVersion>(`/catalog/models/${enc(fullName)}/versions/${version}`),
    updateModelVersion: (fullName: string, version: number, comment: string) =>
      patch<UCModelVersion>(`/catalog/models/${enc(fullName)}/versions/${version}`, { comment }),
    dropModelVersion: (fullName: string, version: number) =>
      del<{ status: string }>(`/catalog/models/${enc(fullName)}/versions/${version}`),
    setModelAlias: (fullName: string, alias: string, version: number) =>
      put<{ alias: string; version: number }>(`/catalog/models/${enc(fullName)}/aliases/${enc(alias)}`, { version }),
    deleteModelAlias: (fullName: string, alias: string) =>
      del<{ status: string }>(`/catalog/models/${enc(fullName)}/aliases/${enc(alias)}`),
    setDeploymentJob: (fullName: string, jobId: string | null) =>
      put<{ deployment_job: DeploymentJobRef | null }>(`/catalog/models/${enc(fullName)}/deployment-job`, { job_id: jobId }),
    startDeployment: (fullName: string, version: number) =>
      post<{ run_id: string; status: string }>(`/catalog/models/${enc(fullName)}/versions/${version}/deployment`),
  },

  serving: {
    list: () => get<ServingEndpoint[]>("/serving-endpoints"),
    get: (name: string) => get<ServingEndpoint>(`/serving-endpoints/${enc(name)}`),
    create: (body: { name: string; description?: string; tags?: Record<string, string>; served_entities: Omit<ServedEntity, "name" | "source">[] }) =>
      post<ServingEndpoint>("/serving-endpoints", body),
    update: (name: string, body: { description?: string; tags?: Record<string, string> }) =>
      patch<ServingEndpoint>(`/serving-endpoints/${enc(name)}`, body),
    updateConfig: (name: string, served_entities: Omit<ServedEntity, "name" | "source">[]) =>
      put<ServingEndpoint>(`/serving-endpoints/${enc(name)}/config`, { served_entities }),
    stop: (name: string) => post<ServingEndpoint>(`/serving-endpoints/${enc(name)}/stop`),
    start: (name: string) => post<ServingEndpoint>(`/serving-endpoints/${enc(name)}/start`),
    remove: (name: string) => del<{ status: string }>(`/serving-endpoints/${enc(name)}`),
    events: (name: string) => get<ServingEvent[]>(`/serving-endpoints/${enc(name)}/events`),
    metrics: (name: string, minutes: number) => get<ServingMetrics>(`/serving-endpoints/${enc(name)}/metrics?minutes=${minutes}`),
    example: (name: string) => get<{ example: unknown }>(`/serving-endpoints/${enc(name)}/example`),
    /** Raw scoring call: returns status, body and timing for the Query dialog. */
    invoke: async (name: string, body: string) => {
      const started = performance.now();
      const res = await fetch(`${BASE}/serving-endpoints/${enc(name)}/invocations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Open-Lakehouse-Request": "workspace" },
        body,
        cache: "no-store",
      });
      const text = await res.text();
      return { status: res.status, text, ms: Math.round(performance.now() - started), servedBy: res.headers.get("served-model-name") };
    },
  },

  sql: {
    execute: (body: {
      sql: string;
      limit?: number;
      source?: string;
      source_id?: string;
      catalog?: string;
      schema_name?: string;
      compute_id?: string;
    }) =>
      post<QueryResult>("/sql/execute", body),
    status: (id: string) => get<QueryResult>(`/sql/queries/${id}`),
    cancel: (id: string) => post<{ cancelled: boolean }>(`/sql/queries/${id}/cancel`),
    history: (
      params: { limit?: number; status?: string; search?: string; source?: string; since?: string; minDurationMs?: number } = {},
    ) => {
      const qs = new URLSearchParams();
      if (params.limit) qs.set("limit", String(params.limit));
      if (params.status && params.status !== "all") qs.set("status", params.status);
      if (params.search) qs.set("search", params.search);
      if (params.source && params.source !== "all") qs.set("source", params.source);
      if (params.since) qs.set("since", params.since);
      if (params.minDurationMs) qs.set("min_duration_ms", String(params.minDurationMs));
      return get<HistoryEntry[]>(`/sql/history?${qs.toString()}`);
    },
    historyStats: () =>
      get<{
        total: number;
        by_status: Record<string, number>;
        avg_duration_ms: number;
        max_duration_ms: number;
        slowest: HistoryEntry[];
      }>("/sql/history/stats"),
    exportUrl: (id: string) => `${BASE}/sql/queries/${id}/export`,
    saved: () => get<SavedQuery[]>("/sql/saved"),
    getSaved: (id: string) => get<SavedQuery>(`/sql/saved/${id}`),
    createSaved: (body: { name: string; sql: string; description?: string; tags?: string[] }) =>
      post<SavedQuery>("/sql/saved", body),
    updateSaved: (id: string, body: Partial<SavedQuery>) => patch<SavedQuery>(`/sql/saved/${id}`, body),
    deleteSaved: (id: string) => del<{ status: string }>(`/sql/saved/${id}`),
    completion: (catalog?: string, schema?: string) => {
      const qs = new URLSearchParams();
      if (catalog) qs.set("catalog", catalog);
      if (schema) qs.set("schema", schema);
      return get<{
        catalogs: string[];
        schemas: string[];
        tables: string[];
        columns: Record<string, { name: string; type: string }[]>;
        functions: string[];
      }>(`/sql/completion?${qs.toString()}`);
    },
  },

  compute: {
    cluster: () => get<ClusterOverview>("/compute/cluster"),
    executors: () => get<Executor[]>("/compute/executors"),
    sparkJobs: (limit = 60) => get<SparkJob[]>(`/compute/spark-jobs?limit=${limit}`),
    restartSession: () => post<{ reachable: boolean; version?: string }>("/compute/connect/restart-session"),
    health: () => get<{ services: ServiceHealth[]; healthy: boolean }>("/compute/health"),
    metrics: (minutes = 60) => get<ComputeMetrics>(`/compute/metrics?minutes=${minutes}`),
    events: (limit = 200) => get<ComputeEvent[]>(`/compute/events?limit=${limit}`),
    driverLogs: (lines = 500) => get<DriverLogs>(`/compute/driver-logs?lines=${lines}`),
    notebooks: () => get<AttachedNotebook[]>("/compute/notebooks"),
  },

  jobs: {
    list: () => get<Job[]>("/jobs"),
    create: (body: Partial<Job>) => post<Job>("/jobs", body),
    get: (id: string) => get<Job>(`/jobs/${id}`),
    update: (id: string, body: Partial<Job>) => patch<Job>(`/jobs/${id}`, body),
    remove: (id: string) => del<{ status: string }>(`/jobs/${id}`),
    validate: (id: string) => post<{ errors: string[] }>(`/jobs/${id}/validate`),
    run: (id: string, parameters: Record<string, string> = {}) =>
      post<JobRun>(`/jobs/${id}/run`, { parameters }),
    repair: (runId: string, parameters: Record<string, string> = {}) =>
      post<JobRun>(`/jobs/runs/${runId}/repair`, { parameters }),
    cancelRun: (runId: string) => post<{ status: string }>(`/jobs/runs/${runId}/cancel`),
    runs: (id: string, limit = 50) => get<JobRun[]>(`/jobs/${id}/runs?limit=${limit}`),
    matrix: (id: string, limit = 20) => get<JobMatrix>(`/jobs/${id}/matrix?limit=${limit}`),
    allRuns: (limit = 100, status?: string, jobId?: string) => {
      const qs = new URLSearchParams({ limit: String(limit) });
      if (status && status !== "all") qs.set("status", status);
      if (jobId) qs.set("job_id", jobId);
      return get<JobRun[]>(`/jobs/runs/all?${qs.toString()}`);
    },
    runDetail: (runId: string) => get<JobRun>(`/jobs/runs/detail/${runId}`),
    notificationLog: (id: string, limit = 50) =>
      get<{ id: string; created_at: string; event: string; url: string; status: string; detail?: string }[]>(
        `/jobs/${id}/notifications/log?limit=${limit}`,
      ),
    testWebhook: (id: string, url: string) => post<{ status: string }>(`/jobs/${id}/notifications/test`, { url }),
  },

  pipelines: {
    list: () => get<Pipeline[]>("/pipelines"),
    create: (body: Partial<Pipeline>) => post<Pipeline>("/pipelines", body),
    get: (id: string) => get<Pipeline>(`/pipelines/${id}`),
    update: (id: string, body: Partial<Pipeline>) => patch<Pipeline>(`/pipelines/${id}`, body),
    remove: (id: string) => del<{ status: string }>(`/pipelines/${id}`),
    validate: (id: string) => post<{ errors: string[] }>(`/pipelines/${id}/validate`),
    start: (id: string, body: { full_refresh?: boolean; refresh_selection?: string[] } = {}) =>
      post<PipelineUpdate>(`/pipelines/${id}/start`, body),
    stopUpdate: (updateId: string) => post<{ status: string }>(`/pipelines/updates/${updateId}/stop`),
    updates: (id: string, limit = 50) => get<PipelineUpdate[]>(`/pipelines/${id}/updates?limit=${limit}`),
    updateDetail: (updateId: string) => get<PipelineUpdate>(`/pipelines/updates/detail/${updateId}`),
    graph: (id: string) => get<PipelineGraph>(`/pipelines/${id}/graph`),
    datasetPreview: (id: string, name: string, limit = 100) =>
      get<QueryResult>(`/pipelines/${id}/datasets/${enc(name)}/preview?limit=${limit}`),
  },

  dashboards: {
    list: () => get<Dashboard[]>("/dashboards"),
    create: (body: Pick<DashboardDefinition, "name"> & Partial<DashboardDefinition> & { draft_only?: boolean }) =>
      post<DashboardDetail>("/dashboards", body),
    get: (id: string) => get<DashboardDetail>(`/dashboards/${id}`),
    update: (id: string, body: Pick<Dashboard, "favorite">) => patch<DashboardDetail>(`/dashboards/${id}`, body),
    saveDraft: (id: string, body: DashboardDefinition) => put<DashboardDetail>(`/dashboards/${id}/draft`, body),
    publish: (id: string, body: DashboardDefinition) => post<DashboardDetail>(`/dashboards/${id}/publish`, body),
    remove: (id: string) => del<{ status: string }>(`/dashboards/${id}`),
    refresh: (id: string) => post<DashboardData>(`/dashboards/${id}/refresh`),
  },

  alerts: {
    list: () => get<Alert[]>("/alerts"),
    create: (body: Partial<Alert>) => post<Alert>("/alerts", body),
    get: (id: string) => get<Alert>(`/alerts/${id}`),
    update: (id: string, body: Partial<Alert> & { clear_schedule?: boolean }) => patch<Alert>(`/alerts/${id}`, body),
    remove: (id: string) => del<{ status: string }>(`/alerts/${id}`),
    clone: (id: string) => post<Alert>(`/alerts/${id}/clone`),
    evaluate: (id: string) =>
      post<{ state: string; value?: unknown; checked_at: string; error?: string; notified?: boolean }>(`/alerts/${id}/evaluate`),
    testCondition: (body: Pick<Alert, "sql" | "column_name" | "operator" | "threshold" | "aggregation" | "threshold_type" | "empty_result_state">) =>
      post<ConditionResult>("/alerts/test-condition", body),
    events: (id: string, limit = 50) => get<AlertEvent[]>(`/alerts/${id}/events?limit=${limit}`),
    notifications: (id: string, limit = 50) =>
      get<{ id: string; created_at: string; event: string; url: string; status: string; detail?: string | null }[]>(
        `/alerts/${id}/notifications?limit=${limit}`,
      ),
  },

  notebooks: {
    list: () => get<Notebook[]>("/notebooks"),
    create: (body: Partial<Notebook>) => post<Notebook>("/notebooks", body),
    get: (id: string) => get<Notebook>(`/notebooks/${id}`),
    update: (id: string, body: Partial<Notebook>) => patch<Notebook>(`/notebooks/${id}`, body),
    remove: (id: string) => del<{ status: string }>(`/notebooks/${id}`),
    runCell: (id: string, cellId: string, body: { source: string; language: string }) =>
      post<QueryResult>(`/notebooks/${id}/cells/${cellId}/run`, body),
    /** Runs the given cells (the editor's current state) or, without them, the saved notebook. */
    runAll: (id: string, cells?: NotebookCell[]) =>
      post<{ results: (QueryResult & { cell_id: string })[] }>(`/notebooks/${id}/run`, cells ? { cells } : {}),
    outputs: (id: string) => get<Record<string, QueryResult>>(`/notebooks/${id}/outputs`),
    clearOutputs: (id: string) => del<{ status: string }>(`/notebooks/${id}/outputs`),
    kernel: (id: string) => get<KernelInfo>(`/notebooks/${id}/kernel`),
    interruptKernel: (id: string) => post<{ interrupted: boolean }>(`/notebooks/${id}/kernel/interrupt`),
    restartKernel: (id: string) => post<{ status: string }>(`/notebooks/${id}/kernel/restart`),
  },

  lineage: {
    graph: () =>
      get<{ nodes: { id: string; name: string; full_name: string }[]; edges: LineageEdge[] }>("/lineage/graph"),
    table: (fullName: string) =>
      get<{ table: string; upstream: LineageEdge[]; downstream: LineageEdge[]; has_lineage: boolean }>(
        `/lineage/table/${enc(fullName)}`,
      ),
  },

  workspace: {
    /** One folder's contents (the root without an id), or everything with `all`. */
    objects: (folderId?: string | null, all = false) =>
      get<WorkspaceObject[]>(
        all ? "/workspace/objects?all=true" : `/workspace/objects${folderId ? `?folder_id=${enc(folderId)}` : ""}`,
      ),
    updateObject: (kind: string, id: string, body: { favorite?: boolean; folder_id?: string; move_to_root?: boolean }) =>
      patch<{ status: string }>(`/workspace/objects/${enc(kind)}/${enc(id)}`, body),
    folders: () => get<WorkspaceFolder[]>("/workspace/folders"),
    createFolder: (body: { name: string; parent_id?: string | null }) => post<WorkspaceFolder>("/workspace/folders", body),
    updateFolder: (id: string, body: { name?: string; parent_id?: string; move_to_root?: boolean }) =>
      patch<WorkspaceFolder>(`/workspace/folders/${enc(id)}`, body),
    deleteFolder: (id: string) => del<{ status: string }>(`/workspace/folders/${enc(id)}`),
    recents: (limit = 20) =>
      get<{ id: string; kind: string; object_id: string; name: string; href: string; visited_at: string }[]>(
        `/workspace/recents?limit=${limit}`,
      ),
    trackRecent: (body: { kind: string; object_id: string; name: string; href: string }) =>
      post<{ status: string }>("/workspace/recents", body),
    views: (kind: string) => get<Record<string, number>>(`/workspace/views?kind=${enc(kind)}`),
    search: (q: string) => get<SearchResult[]>(`/workspace/search?q=${enc(q)}`),
    summary: () => get<WorkspaceSummary>("/workspace/summary"),
  },

  ingestion: {
    files: () => get<LandingZone>("/ingestion/files"),
    /** Upload one file as the raw request body; XHR so the UI can show progress. */
    upload: (file: File, opts: { name?: string; overwrite?: boolean; onProgress?: (fraction: number) => void } = {}) =>
      new Promise<LandingFile>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const name = opts.name ?? file.name;
        xhr.open("PUT", `${BASE}/ingestion/files/${enc(name)}?overwrite=${opts.overwrite ? "true" : "false"}`);
        xhr.setRequestHeader("Content-Type", "application/octet-stream");
        xhr.setRequestHeader("X-Open-Lakehouse-Request", "workspace");
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) opts.onProgress?.(event.loaded / event.total);
        };
        xhr.onload = () => {
          let body: unknown = null;
          try {
            body = JSON.parse(xhr.responseText);
          } catch {
            /* non-JSON error page */
          }
          if (xhr.status >= 200 && xhr.status < 300) resolve(body as LandingFile);
          else {
            const detail = (body as { detail?: unknown } | null)?.detail;
            reject(new ApiError(typeof detail === "string" ? detail : `${xhr.status} ${xhr.statusText}`, xhr.status));
          }
        };
        xhr.onerror = () => reject(new ApiError("Upload failed — the API is not reachable", 0));
        xhr.send(file);
      }),
    deleteFile: (name: string) => del<{ status: string }>(`/ingestion/files/${enc(name)}`),
  },

  streaming: {
    status: () => get<{ bootstrap: string; reachable: boolean }>("/streaming/status"),
  },

  ai: {
    status: () => get<AiStatus>("/ai/status"),
    saveSettings: (body: { provider: string; model?: string; reasoning_effort?: string }) =>
      put<AiStatus>("/ai/settings", body),
    resetUsage: () => post<AiUsageSummary>("/ai/usage/reset"),
    install: (provider: string) =>
      post<{ ok: boolean; output: string; status: AiStatus }>("/ai/install", { provider }),
    /** Streamed edit. Returns the AbortController so the caller can cancel. */
    edit: (
      body: {
        source: string;
        language: string;
        instruction: string;
        selection?: { start: number; end: number };
        context?: { tables: string[] };
        surface: string;
        identity_id?: string;
      },
      handlers: {
        onDelta?: (text: string) => void;
        /** Redacted text so far. Replaces everything streamed before. */
        onSnapshot?: (text: string) => void;
        onGuardrail?: (event: GuardrailStreamEvent) => void;
        onDone?: (output: string, usage: Record<string, unknown>, guardrails?: GuardrailTrail) => void;
        onError?: (message: string, guardrails?: GuardrailTrail) => void;
      },
    ) => {
      const controller = new AbortController();
      (async () => {
        let res: Response;
        try {
          res = await fetch(`${BASE}/ai/edit`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Open-Lakehouse-Request": "workspace" },
            body: JSON.stringify(body),
            signal: controller.signal,
            cache: "no-store",
          });
        } catch (err) {
          if (!controller.signal.aborted)
            handlers.onError?.(err instanceof Error ? err.message : "Request failed");
          return;
        }
        if (!res.ok || !res.body) {
          handlers.onError?.(`${res.status} ${res.statusText}`);
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split("\n\n");
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              const line = frame.trim();
              if (!line.startsWith("data:")) continue;
              let event: {
                type: string; text?: string; output?: string; message?: string; usage?: Record<string, unknown>;
                guardrails?: GuardrailTrail;
              } & Partial<GuardrailStreamEvent>;
              try {
                event = JSON.parse(line.slice(5).trim());
              } catch {
                continue;
              }
              if (event.type === "delta") handlers.onDelta?.(event.text ?? "");
              else if (event.type === "snapshot") handlers.onSnapshot?.(event.text ?? "");
              else if (event.type === "guardrail") handlers.onGuardrail?.(event as GuardrailStreamEvent);
              else if (event.type === "done") handlers.onDone?.(event.output ?? "", event.usage ?? {}, event.guardrails);
              else if (event.type === "error") handlers.onError?.(event.message ?? "Failed", event.guardrails);
            }
          }
        } catch (err) {
          if (!controller.signal.aborted)
            handlers.onError?.(err instanceof Error ? err.message : "Stream interrupted");
        }
      })();
      return controller;
    },
  },
};
