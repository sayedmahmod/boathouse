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
