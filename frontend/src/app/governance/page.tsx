"use client";

import { Copy, EllipsisVertical, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";
import React, { Suspense, useState } from "react";

import { IssueApiTokenDialog } from "@/components/governance/IssueApiTokenDialog";
import { PageHeader } from "@/components/shell/PageHeader";
import { useWorkspaceSession } from "@/components/shell/WorkspaceSession";
import {
  Badge, Button, DataTable, Dropdown, ErrorBanner, Field, IconButton, Input, Modal, SearchInput,
  Select, Spinner, Tabs, Textarea, useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { GovernanceGrant, GovernancePrincipal, GovernanceRole, GovernanceSnapshot, GovernanceToken } from "@/lib/governance";
import { useAsync } from "@/lib/useAsync";

const TABS = [
  { id: "users", label: "Users" },
  { id: "roles", label: "Roles" },
  { id: "services", label: "Service accounts" },
  { id: "permissions", label: "Permissions" },
  { id: "audit", label: "Audit log" },
];

type Dialog =
  | { kind: "new-user" | "new-service" | "new-role" | "grant" }
  | { kind: "edit" | "roles" | "tokens"; principal: GovernancePrincipal }
  | { kind: "issue-token"; principal: GovernancePrincipal }
  | { kind: "secret"; secret: string; expiry: string }
  | { kind: "confirm"; title: string; description: string; action: () => Promise<unknown>; success: string };

export default function GovernancePage() {
  const { active } = useWorkspaceSession();
  if (!active) return (
    <div>
      <PageHeader title="Governance" objectIcon={<ShieldCheck size={18} />} />
      <div className="px-6">
        <div className="lh-card max-w-2xl p-5">
          <h2 className="mb-2 font-semibold">Enable governance</h2>
          <p>From the host, create the first administrator in the workspace database.</p>
          <pre className="mono my-3 overflow-x-auto rounded p-3" style={{ background: "var(--bg-secondary)" }}>
            {"cd backend\n.venv/bin/python -m app.governance admin"}
          </pre>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>Reload the workspace once administrator setup is complete.</p>
        </div>
      </div>
    </div>
  );
  return <Suspense fallback={<div className="p-6"><Spinner /></div>}><GovernanceAdmin /></Suspense>;
}

function GovernanceAdmin() {
  const params = useSearchParams();
  const resource = params.get("resource") ?? "";
  const scopeParam = params.get("level");
  const level: GovernanceGrant["level"] = scopeParam === "catalog" || scopeParam === "schema" || scopeParam === "job" ? scopeParam : "table";
  return <AccessManager key={resource + level} resource={resource} level={level} />;
}

function AccessManager({ resource, level }: { resource: string; level: GovernanceGrant["level"] }) {
  const { principal } = useWorkspaceSession();
  const [tab, setTab] = useState(resource ? "permissions" : "users");
  const [filter, setFilter] = useState("");
  const [focusResource, setFocusResource] = useState(Boolean(resource));
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const snapshot = useAsync(api.governance.snapshot, []);
  const audit = useAsync(() => tab === "audit" ? api.governance.audit() : Promise.resolve(null), [tab]);
  const toast = useToast();

  const data = snapshot.data;
  const needle = filter.trim().toLowerCase();
  const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(needle));
  const rolesOf = (id: string) => data?.roles.filter((role) => data.memberships.some((membership) => membership.role_id === role.id && membership.principal_id === id)) ?? [];
  const appliesToFocus = (grant: GovernanceGrant) => !focusResource || (level === "job"
    ? grant.level === "job" && grant.resource_id === resource
    : grant.level !== "job" && (grant.path === resource || resource.startsWith(grant.path + ".")));
  const subjectOf = (grant: GovernanceGrant) => grant.role_id
    ? data?.roles.find((role) => role.id === grant.role_id)?.name ?? "Role"
    : data?.principals.find((identity) => identity.id === grant.principal_id)?.name ?? "Identity";
  const finish = (message: string) => {
    toast(message, "success");
    snapshot.reload();
    if (tab === "audit") audit.reload();
    setDialog(null);
  };
  const changeTab = (next: string) => { setTab(next); setFilter(""); };
  const accountRows = (data?.principals ?? []).filter((row) => row.kind === (tab === "services" ? "service" : "user") &&
    matches(row.name, ...rolesOf(row.id).map((role) => role.name)));
  const action = tab === "users" ? { label: "Add user", kind: "new-user" as const }
    : tab === "roles" ? { label: "Create role", kind: "new-role" as const }
    : tab === "services" ? { label: "Create service account", kind: "new-service" as const }
    : tab === "permissions" ? { label: "Grant access", kind: "grant" as const } : null;

  return (
    <div className="pb-10">
      <PageHeader title="Governance" objectIcon={<ShieldCheck size={18} />} actions={
        <>
          <Button icon={<RefreshCw size={14} />} onClick={() => { snapshot.reload(); if (tab === "audit") audit.reload(); }}>Refresh</Button>
          {action && <Button variant="primary" icon={<Plus size={14} />} disabled={!data} onClick={() => setDialog({ kind: action.kind })}>{action.label}</Button>}
        </>
      } />
      <div className="px-6">
        <Tabs tabs={TABS} active={tab} onChange={changeTab} className="mb-4" />
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput className="w-72" placeholder={tab === "audit" ? "Filter audit events" : "Filter " + TABS.find((item) => item.id === tab)?.label.toLowerCase()} value={filter} onChange={setFilter} />
          {tab === "permissions" && focusResource && <Button onClick={() => setFocusResource(false)}>{resource} · Clear scope</Button>}
        </div>
        {snapshot.error && <ErrorBanner message={snapshot.error} onRetry={snapshot.reload} />}
        {!data && snapshot.loading && <Spinner />}

        {data && (tab === "users" || tab === "services") && <section className="lh-card overflow-hidden">
          <DataTable rows={accountRows} keyOf={(row) => row.id} emptyMessage={tab === "users" ? "No users match the filter." : "No service accounts match the filter."} columns={[
            { key: "name", header: "Name", render: (row) => <span className="font-medium">{row.name}{row.id === principal?.id && " (you)"}</span> },
            { key: "roles", header: "Roles", render: (row) => <div className="flex flex-wrap gap-1">{row.is_admin && <Badge tone="info">Workspace admin</Badge>}{rolesOf(row.id).map((role) => <Badge key={role.id}>{role.name}</Badge>)}{!row.is_admin && rolesOf(row.id).length === 0 && "—"}</div> },
            { key: "status", header: "Status", render: (row) => <Badge tone={row.enabled ? "success" : "warning"}>{row.enabled ? "Enabled" : "Disabled"}</Badge> },
            { key: "created", header: "Created", render: (row) => formatDateTime(row.created_at) },
            { key: "actions", header: "", align: "right", render: (row) => <Dropdown trigger={<IconButton title={`Actions for ${row.name}`}><EllipsisVertical size={16} /></IconButton>} items={[
              { label: "Edit identity", onClick: () => setDialog({ kind: "edit", principal: row }) },
              { label: "Assign roles", onClick: () => setDialog({ kind: "roles", principal: row }) },
              ...(row.kind === "service" ? [
                { label: "Issue API token", disabled: !row.enabled, onClick: () => setDialog({ kind: "issue-token", principal: row }) },
                { label: "Manage API tokens", onClick: () => setDialog({ kind: "tokens", principal: row }) },
              ] : []),
            ]} /> },
          ]} />
        </section>}

        {data && tab === "roles" && <section className="lh-card overflow-hidden">
          <DataTable rows={data.roles.filter((row) => matches(row.name, row.description))} keyOf={(row) => row.id} emptyMessage="No roles match the filter." columns={[
            { key: "name", header: "Role", render: (row) => <span className="font-medium">{row.name}</span> },
            { key: "description", header: "Description", render: (row) => row.description || "—" },
            { key: "members", header: "Members", render: (row) => data.memberships.filter((m) => m.role_id === row.id).length },
            { key: "grants", header: "Grants", render: (row) => data.grants.filter((grant) => grant.role_id === row.id).length },
            { key: "actions", header: "", align: "right", render: (row) => <Button size="sm" onClick={() => setDialog({
              kind: "confirm", title: `Delete ${row.name}?`, description: "This removes the role's memberships and permissions.",
              action: () => api.governance.deleteRole(row.id), success: "Role deleted",
            })}>Delete</Button> },
          ]} />
        </section>}

        {data && tab === "permissions" && <section className="lh-card overflow-hidden">
          <DataTable rows={data.grants.filter((row) => appliesToFocus(row) &&
              matches(row.path, row.privilege, subjectOf(row)))} keyOf={(row) => row.id} emptyMessage="No permissions match the filter." columns={[
            { key: "resource", header: "Resource", render: (row) => <span className="mono">{row.path}</span> },
            { key: "principal", header: "Granted to", render: (row) => <span className="flex items-center gap-2">{subjectOf(row)}{row.role_id && <Badge>Role</Badge>}</span> },
            { key: "privilege", header: "Privilege", render: (row) => <span className="flex items-center gap-2"><Badge tone={row.privilege === "browse" ? undefined : "info"}>{row.privilege.toUpperCase()}</Badge>{focusResource && level !== "job" && row.path !== resource && <Badge>Inherited</Badge>}</span> },
            { key: "actions", header: "", align: "right", render: (row) => <Button size="sm" onClick={() => setDialog({
              kind: "confirm", title: "Revoke access?", description: `${subjectOf(row)} will lose this ${row.privilege.toUpperCase()} grant on ${row.path}.`,
              action: () => api.governance.revoke(row.id), success: "Permission revoked",
            })}>Revoke</Button> },
          ]} />
        </section>}

        {tab === "audit" && <>
          {audit.loading && !audit.data && <Spinner />}
          {audit.error && <ErrorBanner message={audit.error} onRetry={audit.reload} />}
          {audit.data && <section className="lh-card overflow-hidden">
            <DataTable rows={audit.data.filter((row) => matches(row.actor, row.action, row.resource, String(row.status)))} keyOf={(row) => row.id} emptyMessage="No audit events match the filter." columns={[
              { key: "time", header: "Time", render: (row) => formatDateTime(row.time) },
              { key: "actor", header: "Actor", render: (row) => row.actor },
              { key: "action", header: "Action", render: (row) => row.action.replaceAll("_", " ") },
              { key: "resource", header: "Resource", render: (row) => <span className="break-all">{row.resource}</span> },
              { key: "status", header: "Result", render: (row) => <Badge tone={row.status < 400 ? "success" : "danger"}>{row.status}</Badge> },
            ]} />
          </section>}
        </>}
      </div>

      {dialog?.kind === "issue-token" && data && <IssueApiTokenDialog
        principal={dialog.principal} snapshot={data} onClose={() => setDialog(null)}
        onReveal={(secret, expiry) => {
          snapshot.reload();
          setDialog({ kind: "secret", secret, expiry });
        }}
      />}
      {dialog && dialog.kind !== "issue-token" && data && <GovernanceDialog
        key={dialog.kind} dialog={dialog} data={data} resource={focusResource ? resource : ""} level={level}
        onClose={() => setDialog(null)} onDone={finish}
        onRevoke={(token) => setDialog({
          kind: "confirm", title: "Revoke token?", description: `Requests using “${token.label}” will stop working immediately.`,
          action: () => api.governance.revokeToken(token.id), success: "Token revoked",
        })}
      />}
    </div>
  );
}

function GovernanceDialog({ dialog, data, resource, level, onClose, onDone, onRevoke }: {
  dialog: Exclude<Dialog, { kind: "issue-token" }>;
  data: GovernanceSnapshot;
  resource: string;
  level: GovernanceGrant["level"];
  onClose: () => void;
  onDone: (message: string) => void;
  onRevoke: (token: GovernanceToken) => void;
}) {
  const principal = "principal" in dialog ? dialog.principal : null;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [password, setPassword] = useState("");
  const [isAdmin, setAdmin] = useState(Boolean(principal?.is_admin));
  const [enabled, setEnabled] = useState(Boolean(principal?.enabled));
  const [roles, setRoles] = useState(() => data.memberships.filter((m) => m.principal_id === principal?.id).map((m) => m.role_id));
  const [subject, setSubject] = useState("");
  const [scope, setScope] = useState<GovernanceGrant["level"]>(resource ? level : "table");
  const [path, setPath] = useState(resource);
  const [privilege, setPrivilege] = useState<"browse" | "select">("select");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const jobs = useAsync(() => dialog.kind === "grant" && scope === "job" ? api.jobs.list() : Promise.resolve([]), [dialog.kind, scope]);

  let title = "";
  let fields: React.ReactNode = null;
  let submit: (() => Promise<unknown>) | null = null;
  let success = "";
  let disabled = false;

  if (dialog.kind === "new-user" || dialog.kind === "new-service" || dialog.kind === "new-role") {
    const kind = dialog.kind;
    title = kind === "new-user" ? "Add user" : kind === "new-service" ? "Create service account" : "Create role";
    success = kind === "new-user" ? "User added" : kind === "new-service" ? "Service account created" : "Role created";
    submit = () => kind === "new-role" ? api.governance.createRole(name.trim(), description)
      : api.governance.createPrincipal({ name: name.trim(), kind: kind === "new-user" ? "user" : "service", password: kind === "new-user" ? password : undefined, is_admin: isAdmin });
    fields = <>
      <Field label={kind === "new-user" ? "Username" : "Name"} hint="Letters, numbers, and @ . _ + -" required>
        <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {kind === "new-user" && <>
        <Field label="Initial password" hint="At least 12 characters" required><Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={12} maxLength={256} required /></Field>
        <label className="flex items-center gap-2"><input type="checkbox" checked={isAdmin} onChange={(e) => setAdmin(e.target.checked)} /> Workspace administrator</label>
      </>}
      {kind === "new-role" && <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} rows={3} /></Field>}
    </>;
  } else if (dialog.kind === "edit" && principal) {
    title = `Edit ${principal.name}`;
    success = "Identity updated";
    submit = () => api.governance.updatePrincipal(principal.id, { enabled, is_admin: isAdmin, password: password || undefined });
    fields = <>
      <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled</label>
      {principal.kind === "user" && <>
        <label className="flex items-center gap-2"><input type="checkbox" checked={isAdmin} onChange={(e) => setAdmin(e.target.checked)} /> Workspace administrator</label>
        <Field label="Reset password" hint="Leave blank to keep the current password">
          <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={12} maxLength={256} />
        </Field>
      </>}
    </>;
  } else if (dialog.kind === "roles" && principal) {
    title = `Roles for ${principal.name}`;
    success = "Roles saved";
    submit = () => api.governance.setRoles(principal.id, roles);
    fields = data.roles.length ? data.roles.map((role: GovernanceRole) => <label key={role.id} className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={roles.includes(role.id)} onChange={(e) => setRoles((current) => e.target.checked ? [...current, role.id] : current.filter((id) => id !== role.id))} />
      <span>{role.name}{role.description && <span className="block text-xs" style={{ color: "var(--text-secondary)" }}>{role.description}</span>}</span>
    </label>) : <p>Create a role before assigning it here.</p>;
  } else if (dialog.kind === "grant") {
    title = "Grant access";
    success = "Permission granted";
    disabled = !subject || !path.trim();
    submit = () => {
      const [type, id] = subject.split(":");
      return api.governance.grant({ subject_type: type === "role" ? "role" : "principal", subject_id: id, level: scope, path: path.trim(), privilege: scope === "job" ? "run" : privilege });
    };
    fields = <>
      <Field label="Grant to" required><Select ariaLabel="Grant to" value={subject} onChange={setSubject} options={[
        { value: "", label: "Choose an identity or role" },
        ...data.roles.map((row) => ({ value: "role:" + row.id, label: `${row.name} (role)` })),
        ...data.principals.filter((row) => !row.is_admin && (scope !== "job" || row.kind === "service"))
          .map((row) => ({ value: "principal:" + row.id, label: `${row.name} (${row.kind === "service" ? "service account" : "user"})` })),
      ]} /></Field>
      <Field label="Scope"><Select ariaLabel="Scope" value={scope} onChange={(value) => {
        if (value === "job" || scope === "job") setSubject("");
        setScope(value as GovernanceGrant["level"]);
        setPath("");
      }} options={[
        { value: "catalog", label: "Catalog" }, { value: "schema", label: "Schema" }, { value: "table", label: "Table" }, { value: "job", label: "Job" },
      ]} /></Field>
      {scope === "job" ? <>
        <Field label="Job" required><Select ariaLabel="Job" value={path} onChange={setPath} options={[
          { value: "", label: jobs.loading ? "Loading jobs…" : "Choose a job" },
          ...(jobs.data ?? []).map((job) => ({ value: job.id, label: job.name })),
        ]} /></Field>
        {jobs.error && <ErrorBanner message={jobs.error} onRetry={jobs.reload} />}
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>RUN lets a service account trigger this job with its saved configuration.</p>
      </> : <>
        <Field label="Resource" required><Input required value={path} onChange={(e) => setPath(e.target.value)} placeholder={scope === "catalog" ? "unity" : scope === "schema" ? "unity.finance" : "unity.finance.transactions"} /></Field>
        <Field label="Privilege" hint="Grants on catalogs and schemas apply to their tables."><Select ariaLabel="Privilege" value={privilege} onChange={(value) => setPrivilege(value === "browse" ? "browse" : "select")} options={[
          { value: "browse", label: "BROWSE · Catalog metadata" }, { value: "select", label: "SELECT · Table data and metadata" },
        ]} /></Field>
      </>}
    </>;
  } else if (dialog.kind === "tokens" && principal) {
    title = `API tokens for ${principal.name}`;
    const tokens = data.tokens.filter((token) => token.principal_id === principal.id);
    fields = tokens.length ? tokens.map((token) => <div key={token.id} className="flex items-start gap-4 border-b border-[var(--border)] py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{token.label}</div>
        <div className="text-xs text-[var(--text-secondary)]">Expires {formatDateTime(token.expires_at)}</div>
        {token.scopes?.length ? <details className="mt-1 text-xs">
          <summary className="cursor-pointer">{token.scopes.length} API {token.scopes.length === 1 ? "scope" : "scopes"}{token.template_id && ` · ${token.template_id}`}</summary>
          <p className="mt-1 break-words text-[var(--text-secondary)]">{token.scopes.join(", ")}</p>
          {token.job_ids && <ul className="mt-1 text-[var(--text-secondary)]">
            {token.job_ids.map((id) => <li key={id}>{data.grants.find((grant) => grant.level === "job" && grant.resource_id === id)?.path ?? id}</li>)}
          </ul>}
        </details> : <p className="text-xs text-[var(--text-secondary)]">{token.scopes === null ? "Legacy grant-based token" : "Scope policy unavailable"}</p>}
      </div>
      <Button size="sm" onClick={() => onRevoke(token)}>Revoke</Button>
    </div>) : <p>This service account has no API tokens.</p>;
  } else if (dialog.kind === "secret") {
    title = "Copy the new token";
    fields = <>
      <p>This is the only time the token is shown. Send it as a bearer token in the Authorization header.</p>
      <div className="flex items-center gap-2">
        <Input className="mono flex-1" value={dialog.secret} readOnly aria-label="Service token" autoFocus onFocus={(event) => event.target.select()} />
        <Button icon={<Copy size={14} />} onClick={async () => {
          try { await navigator.clipboard.writeText(dialog.secret); toast("Token copied", "success"); }
          catch { toast("Select the token to copy it manually", "info"); }
        }}>Copy</Button>
      </div>
      <p className="text-sm" style={{ color: "var(--text-secondary)" }}>Expires {formatDateTime(dialog.expiry)}</p>
    </>;
  } else if (dialog.kind === "confirm") {
    title = dialog.title;
    fields = <p>{dialog.description}</p>;
    submit = dialog.action;
    success = dialog.success;
  }

  return <Modal open onClose={onClose} title={title} footer={<>
    <Button disabled={busy} onClick={onClose}>{submit ? "Cancel" : "Done"}</Button>
    {submit && <Button form="governance-action" type="submit" variant={dialog.kind === "confirm" ? "danger" : "primary"} disabled={disabled} loading={busy}>
      {dialog.kind === "grant" ? "Grant access" : dialog.kind === "confirm" ? "Confirm" : "Save"}
    </Button>}
  </>}>
    <form id="governance-action" className="flex flex-col gap-3" onSubmit={async (event) => {
      event.preventDefault();
      if (!submit || busy) return;
      setBusy(true);
      setError(null);
      try { await submit(); if (success) onDone(success); }
      catch (err) { setError(err instanceof Error ? err.message : "The change could not be saved"); }
      finally { setBusy(false); }
    }}>
      {fields}
      {error && <ErrorBanner message={error} />}
    </form>
  </Modal>;
}
