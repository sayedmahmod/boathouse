/** Types of the AI guardrails API (`/api/guardrails`). */

export type GuardrailStage = "input" | "output";
export type GuardrailAction = "block" | "redact" | "warn" | "log";
export type GuardrailSeverity = "low" | "medium" | "high" | "critical";
export type GuardrailMode = "enforce" | "monitor";
export type GuardrailDecision = "allow" | "log" | "warn" | "redact" | "block";
export type RuleKind =
  | "pattern"
  | "keywords"
  | "sensitive_data"
  | "prompt_injection"
  | "length"
  | "sql_policy"
  | "python_policy"
  | "json_schema";

/** One rule. Kind-specific fields sit next to the common ones. */
export interface GuardrailRule {
  kind: RuleKind;
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  stages: GuardrailStage[];
  action: GuardrailAction;
  severity: GuardrailSeverity;
  languages: string[];
  message?: string;
  [field: string]: unknown;
}

export interface GuardrailRuleset {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  is_global: boolean;
  priority: number;
  rules: GuardrailRule[];
  builtin: boolean;
  created_at: string;
  updated_at: string;
}

export type GuardrailRulesetInput = Pick<GuardrailRuleset, "name" | "description" | "enabled" | "is_global" | "priority" | "rules">;

export interface AiRole {
  id: string;
  name: string;
  description: string;
  mode: GuardrailMode;
  instructions: string;
  ruleset_ids: string[];
  max_repairs: number;
  restore_redactions: boolean;
  created_at: string;
  updated_at: string;
}

export type AiRoleInput = Omit<AiRole, "id" | "created_at" | "updated_at">;

export interface AiIdentity {
  id: string;
  name: string;
  description: string;
  kind: "assistant" | "service";
  role_id: string;
  enabled: boolean;
  surfaces: string[];
  principal_ids: string[];
  ruleset_ids: string[];
  allowed_models: string[];
  max_requests_per_hour: number;
  created_at: string;
  updated_at: string;
}

export type AiIdentityInput = Omit<AiIdentity, "id" | "created_at" | "updated_at">;

export interface WorkspacePrincipalRef {
  id: string;
  name: string;
  kind: "user" | "service";
  enabled: boolean;
}

export interface GuardrailFinding {
  rule_id: string;
  rule_name: string;
  ruleset_id: string;
  ruleset_name: string;
  kind: RuleKind | "builtin";
  action: GuardrailAction;
  severity: GuardrailSeverity;
  label: string;
  detail: string;
  message: string;
  start: number | null;
  end: number | null;
  field: string;
  attempt?: number;
}

export interface PolicySummary {
  identity: { id: string; name: string; kind: AiIdentity["kind"] } | null;
  role: { id: string; name: string } | null;
  mode: GuardrailMode;
  rulesets: { id: string; name: string; source: "global" | "role" | "identity" | "selected" | "draft"; rules: number }[];
  max_repairs: number;
  output_stream: "raw" | "redacted" | "none";
}

export interface EffectivePolicy extends PolicySummary {
  rules: (GuardrailRule & { ruleset: string; source: string })[];
}

export interface EvaluationResult {
  stage: GuardrailStage;
  field: string;
  decision: GuardrailDecision;
  enforced: boolean;
  blocked: boolean;
  findings: GuardrailFinding[];
  duration_ms: number;
  text: string;
  policy: PolicySummary;
  placeholders: number;
}

export interface EvaluationInput {
  text: string;
  stage: GuardrailStage;
  language: string;
  surface?: string;
  scope: "policy" | "rulesets" | "draft";
  identity_id?: string;
  ruleset_ids?: string[];
  rules?: GuardrailRule[];
  mode?: GuardrailMode;
}

export interface GuardrailEvent {
  id: string;
  time: string;
  actor: string;
  identity_id: string | null;
  identity_name: string;
  role_name: string;
  surface: string;
  stage: GuardrailStage;
  decision: GuardrailDecision;
  enforced: boolean;
  findings: GuardrailFinding[];
  provider: string;
  model: string;
  attempt: number;
  duration_ms: number;
}

export interface GuardrailOverview {
  rulesets: number;
  roles: number;
  identities: number;
  last_24h: Partial<Record<GuardrailDecision, number>>;
  top_rules: { rule_name: string; kind: string; count: number }[];
  pipeline: { nodes: string[]; edges: { source: string; target: string; conditional: boolean }[] };
}

export interface RuleKindInfo {
  kind: RuleKind;
  description: string;
  redactable: boolean;
  repairable: boolean;
}

export interface GuardrailCatalog {
  kinds: RuleKindInfo[];
  sensitive_categories: string[];
  sql_statements: string[];
}

/** Guardrail trail attached to the final event of a guarded AI edit. */
export interface GuardrailTrail extends Partial<PolicySummary> {
  input_decision?: GuardrailDecision;
  output_decision?: GuardrailDecision;
  repairs?: number;
  findings?: GuardrailFinding[];
}

/** Progress event the AI edit stream sends between model deltas. */
export interface GuardrailStreamEvent {
  stage: "policy" | "input" | "output" | "repair";
  decision?: GuardrailDecision;
  findings?: GuardrailFinding[];
  attempt?: number;
  max_repairs?: number;
  identity?: PolicySummary["identity"];
  role?: PolicySummary["role"];
  mode?: GuardrailMode;
  output_stream?: PolicySummary["output_stream"];
}

export const DECISION_TONE: Record<GuardrailDecision, "success" | "danger" | "warning" | "info" | "neutral"> = {
  allow: "success",
  log: "neutral",
  warn: "warning",
  redact: "info",
  block: "danger",
};

export const RULE_KIND_LABEL: Record<RuleKind, string> = {
  pattern: "Pattern",
  keywords: "Keywords",
  sensitive_data: "Sensitive data",
  prompt_injection: "Prompt injection",
  length: "Length",
  sql_policy: "SQL policy",
  python_policy: "Python policy",
  json_schema: "JSON schema",
};

/** Kind-specific defaults for a new rule. */
export function newRule(kind: RuleKind): GuardrailRule {
  const base = {
    id: Math.random().toString(36).slice(2, 12),
    name: RULE_KIND_LABEL[kind],
    enabled: true,
    stages: ["input", "output"] as GuardrailStage[],
    action: "block" as GuardrailAction,
    severity: "medium" as GuardrailSeverity,
    languages: [] as string[],
    message: "",
  };
  switch (kind) {
    case "pattern":
      return { ...base, kind, patterns: [""], mode: "deny", case_sensitive: false, label: "pattern" };
    case "keywords":
      return { ...base, kind, words: [""], whole_word: true, case_sensitive: false, label: "keyword" };
    case "sensitive_data":
      return { ...base, kind, action: "redact", categories: ["email"], allow_values: [] };
    case "prompt_injection":
      return { ...base, kind, stages: ["input"], action: "warn", threshold: 0.5, extra_phrases: [] };
    case "length":
      return { ...base, kind, stages: ["input"], min_chars: 0, max_chars: 20000, max_lines: 0 };
    case "sql_policy":
      return {
        ...base, kind, stages: ["output"], languages: ["sql"], deny_statements: ["DROP", "DELETE", "TRUNCATE"],
        allowed_catalogs: [], deny_table_wildcards: true, max_statements: 0,
      };
    case "python_policy":
      return {
        ...base, kind, stages: ["output"], languages: ["python"], deny_imports: ["subprocess"], deny_calls: ["eval", "exec"],
        deny_sql_statements: [], block_unparseable: false,
      };
    case "json_schema":
      return { ...base, kind, stages: ["output"], json_schema: { type: "object" } };
  }
}
