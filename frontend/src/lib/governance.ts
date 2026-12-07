export interface WorkspaceSession {
  enabled: boolean;
  principal: { id: string; name: string; kind: "user" | "service"; is_admin: boolean } | null;
}

export interface GovernancePrincipal {
  id: string;
  name: string;
  kind: "user" | "service";
  enabled: boolean;
  is_admin: boolean;
  created_at: string;
}

export interface GovernanceRole {
  id: string;
  name: string;
  description: string;
}

export interface GovernanceGrant {
  id: string;
  principal_id: string | null;
  role_id: string | null;
  level: "catalog" | "schema" | "table" | "job";
  path: string;
  resource_id: string;
  privilege: "browse" | "select" | "run";
  created_at: string;
}

export interface GovernanceToken {
  id: string;
  principal_id: string;
  label: string;
  created_at: string;
  expires_at: string;
  scopes: string[] | null;
  template_id: string | null;
  job_ids: string[] | null;
}

export interface ApiScopeCatalog {
  scopes: { id: string; label: string; description: string; trusted: boolean; operations: string[] }[];
  templates: { id: string; label: string; description: string; scopes: string[] }[];
  job_scopes: string[];
}

export interface ApiTokenInput {
  label: string;
  days: number;
  template_id?: string;
  scopes: string[];
  job_ids?: string[];
}

export interface GovernanceSnapshot {
  principals: GovernancePrincipal[];
  roles: GovernanceRole[];
  memberships: { principal_id: string; role_id: string }[];
  grants: GovernanceGrant[];
  tokens: GovernanceToken[];
}

export interface GovernanceAudit {
  id: string;
  time: string;
  actor: string;
  action: string;
  resource: string;
  status: number;
}

export const permissionsHref = (level: GovernanceGrant["level"], resource: string) =>
  `/governance?level=${level}&resource=${encodeURIComponent(resource)}`;
