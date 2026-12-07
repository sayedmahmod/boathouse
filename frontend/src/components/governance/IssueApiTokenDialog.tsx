"use client";

import { useState } from "react";

import { Button, ErrorBanner, Field, Input, Modal, Select, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import type { GovernancePrincipal, GovernanceSnapshot } from "@/lib/governance";
import { useAsync } from "@/lib/useAsync";

export function IssueApiTokenDialog({ principal, snapshot, onClose, onReveal }: {
  principal: GovernancePrincipal;
  snapshot: GovernanceSnapshot;
  onClose: () => void;
  onReveal: (secret: string, expiry: string) => void;
}) {
  const { data: catalog, error: loadError, loading, reload } = useAsync(api.governance.scopeCatalog);
  const [label, setLabel] = useState("");
  const [days, setDays] = useState("30");
  const [templateId, setTemplateId] = useState("job-runner");
  const [overrides, setOverrides] = useState<string[] | null>(null);
  const [specificJobs, setSpecificJobs] = useState(false);
  const [jobIds, setJobIds] = useState<string[]>([]);
  const [scopeSearch, setScopeSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const template = catalog?.templates.find((item) => item.id === templateId);
  const scopes = overrides ?? template?.scopes ?? [];
  const selected = new Set(scopes);
  const hasJobScopes = catalog?.job_scopes.some((scope) => selected.has(scope));
  const hasTrustedScopes = catalog?.scopes.some((scope) => scope.trusted && selected.has(scope.id));
  const roleIds = new Set(snapshot.memberships.filter((membership) => membership.principal_id === principal.id).map((membership) => membership.role_id));
  const grantedJobs = new Map(snapshot.grants.filter((grant) => grant.level === "job" &&
    (grant.principal_id === principal.id || (grant.role_id && roleIds.has(grant.role_id))))
    .map((grant) => [grant.resource_id, grant.path]));
  const selectedJobIds = jobIds.filter((id) => grantedJobs.has(id));
  const needle = scopeSearch.trim().toLowerCase();
  const shownScopes = catalog?.scopes.filter((scope) => [scope.label, scope.id, scope.description]
    .some((value) => value.toLowerCase().includes(needle))) ?? [];
  const canIssue = Boolean(catalog && label.trim() && scopes.length && (!hasJobScopes || !specificJobs || selectedJobIds.length));
  const close = () => { if (!busy) onClose(); };

  return <Modal open onClose={close} title={`Issue API token for ${principal.name}`} width={580} footer={<>
    <Button disabled={busy} onClick={close}>Cancel</Button>
    <Button form="issue-api-token" type="submit" variant="primary" loading={busy} disabled={!canIssue}>Issue token</Button>
  </>}>
    <form id="issue-api-token" className="flex flex-col gap-3" onKeyDown={(event) => {
      if ((!canIssue || busy) && event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.stopPropagation();
      }
    }} onSubmit={async (event) => {
      event.preventDefault();
      if (!canIssue || busy) return;
      setBusy(true);
      setError(null);
      try {
        const token = await api.governance.issueToken(principal.id, {
          label: label.trim(),
          days: Number(days),
          template_id: template?.id,
          scopes,
          job_ids: hasJobScopes && specificJobs ? selectedJobIds : undefined,
        });
        onReveal(token.secret, token.expires_at);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "The token could not be issued");
      } finally {
        setBusy(false);
      }
    }}>
      <div className="grid gap-3 sm:grid-cols-[1fr_125px]">
        <Field label="Token name" required>
          <Input aria-label="Token name" required value={label} onChange={(event) => setLabel(event.target.value)} autoFocus maxLength={80} />
        </Field>
        <Field label="Expires in (days)" required>
          <Input aria-label="Expires in days" type="number" min={1} max={365} value={days}
            onChange={(event) => setDays(event.target.value)} required />
        </Field>
      </div>
      {loading && <Spinner />}
      {loadError && <ErrorBanner message={loadError} onRetry={reload} />}
      {catalog && <>
        <Field label="Scope template" hint={template?.description ?? "Choose individual API permissions."}>
          <Select ariaLabel="Scope template" value={templateId} onChange={(value) => {
            setTemplateId(value);
            setOverrides(null);
          }} options={[
            ...catalog.templates.map((item) => ({ value: item.id, label: item.label })),
            { value: "", label: "Custom scopes" },
          ]} />
        </Field>
        <details open={templateId === "" || undefined} className="rounded border border-[var(--border)] p-3">
          <summary className="cursor-pointer font-medium">{scopes.length} API {scopes.length === 1 ? "scope" : "scopes"} selected · Customize</summary>
          <Input aria-label="Filter scopes" value={scopeSearch} onChange={(event) => setScopeSearch(event.target.value)}
            placeholder="Filter scopes" className="mt-3" />
          <div className="mt-2 max-h-52 overflow-y-auto">
            {shownScopes.length === 0 && <p className="py-2 text-sm text-[var(--text-secondary)]">No scopes match the filter.</p>}
            {shownScopes.map((scope) => <label key={scope.id} className="flex cursor-pointer items-start gap-2 border-b border-[var(--border)] py-2 last:border-b-0">
              <input className="mt-1" type="checkbox" checked={selected.has(scope.id)} onChange={(event) => {
                setOverrides(event.target.checked ? [...scopes, scope.id] : scopes.filter((id) => id !== scope.id));
              }} />
              <span>
                <span className="font-medium">{scope.label}</span>
                <code className="ml-2 break-all text-xs text-[var(--text-secondary)]">{scope.id}</code>
                <span className="block text-xs text-[var(--text-secondary)]">{scope.description}</span>
              </span>
            </label>)}
          </div>
        </details>
        {hasJobScopes && <Field label="Approved jobs" hint={grantedJobs.size
          ? "Access follows the service account’s current RUN grants."
          : "Add a RUN grant in Permissions before using this token to access a job."}>
          <Select ariaLabel="Approved jobs" value={specificJobs ? "selected" : "all"} onChange={(value) => setSpecificJobs(value === "selected")}
            options={[{ value: "all", label: "All approved jobs" }, { value: "selected", label: "Select approved jobs" }]} />
          {specificJobs && grantedJobs.size > 0 && <div className="mt-2 max-h-32 overflow-y-auto">
            {Array.from(grantedJobs, ([id, name]) => <label key={id} className="flex cursor-pointer items-center gap-2 py-1">
              <input type="checkbox" checked={selectedJobIds.includes(id)} onChange={(event) => {
                setJobIds(event.target.checked ? [...selectedJobIds, id] : selectedJobIds.filter((value) => value !== id));
              }} />
              {name}
            </label>)}
          </div>}
        </Field>}
        {selected.has("ai:edit") && <p className="text-sm text-[var(--text-secondary)]">
          Bind this service account to an enabled identity in AI Guardrails before calling AI edit.
        </p>}
        {hasTrustedScopes && <p className="rounded border border-[var(--border)] p-3 text-sm text-[var(--text-primary)]">
          This token has workspace-wide permissions. Issue it only to trusted automations.
        </p>}
      </>}
      {error && <ErrorBanner message={error} />}
    </form>
  </Modal>;
}
