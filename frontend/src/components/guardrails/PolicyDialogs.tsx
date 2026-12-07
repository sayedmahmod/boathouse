"use client";

/** Dialogs for AI roles and AI identities. */
import React, { useState } from "react";

import { Button, Field, Input, Modal, SegmentedControl, Select, Switch, Textarea, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import type { AiIdentity, AiIdentityInput, AiRole, AiRoleInput, GuardrailRuleset, WorkspacePrincipalRef } from "@/lib/guardrails";

import { LinesInput, ToggleChips } from "./shared";

export const SURFACES = [
  { value: "*", label: "Every surface" },
  { value: "sql-editor", label: "SQL editor" },
  { value: "notebook", label: "Notebooks" },
  { value: "automation", label: "Automation" },
];

function useSave(onSaved: () => void) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>, message: string) => {
    setSaving(true);
    setError(null);
    try {
      await action();
      toast(message, "success");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };
  return { saving, error, run };
}

function RulesetPicker({ rulesets, value, onChange }: { rulesets: GuardrailRuleset[]; value: string[]; onChange: (ids: string[]) => void }) {
  const choices = rulesets.filter((r) => !r.is_global);
  if (!choices.length) return <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>No rulesets to attach. Global rulesets always apply.</div>;
  return (
    <ToggleChips
      label="Rulesets"
      options={choices.map((r) => ({ value: r.id, label: r.enabled ? r.name : `${r.name} (off)` }))}
      value={value}
      onChange={onChange}
    />
  );
}

export function RoleDialog({
  role,
  rulesets,
  onClose,
  onSaved,
}: {
  role: AiRole | null;
  rulesets: GuardrailRuleset[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<AiRoleInput>(() => ({
    name: role?.name ?? "",
    description: role?.description ?? "",
    mode: role?.mode ?? "enforce",
    instructions: role?.instructions ?? "",
    ruleset_ids: role?.ruleset_ids ?? [],
    max_repairs: role?.max_repairs ?? 1,
    restore_redactions: role?.restore_redactions ?? true,
  }));
  const { saving, error, run } = useSave(onSaved);
  const save = () =>
    run(() => (role ? api.guardrails.saveRole(role.id, draft) : api.guardrails.createRole(draft)), role ? "AI role saved" : "AI role created");

  return (
    <Modal
      open
      onClose={onClose}
      title={role ? `Edit ${role.name}` : "New AI role"}
      width={640}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} disabled={!draft.name.trim()} onClick={save}>
            {role ? "Save role" : "Create role"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Name" required>
          <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={100} />
        </Field>
        <Field label="Description">
          <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </Field>
        <Field label="Mode" hint="Monitor logs what would happen but never blocks or redacts.">
          <SegmentedControl
            size="sm"
            value={draft.mode}
            onChange={(mode) => setDraft({ ...draft, mode: mode as AiRole["mode"] })}
            options={[{ value: "enforce", label: "Enforce" }, { value: "monitor", label: "Monitor" }]}
          />
        </Field>
        <Field label="Rulesets">
          <RulesetPicker rulesets={rulesets} value={draft.ruleset_ids} onChange={(ruleset_ids) => setDraft({ ...draft, ruleset_ids })} />
        </Field>
        <Field label="Role instructions" hint="Added to every prompt for this role.">
          <Textarea rows={3} value={draft.instructions} maxLength={4000} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} />
        </Field>
        <div className="flex flex-wrap items-end gap-5">
          <Field label="Repair attempts" hint="Retries with the violations when output is blocked." className="w-56">
            <Select
              value={String(draft.max_repairs)}
              onChange={(v) => setDraft({ ...draft, max_repairs: Number(v) })}
              options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n === 0 ? "No repair" : `${n}` }))}
              ariaLabel="Repair attempts"
            />
          </Field>
          <span className="flex items-center gap-2 pb-6" style={{ fontSize: 13 }}>
            <Switch
              label="Restore redacted input"
              checked={draft.restore_redactions}
              onChange={(restore_redactions) => setDraft({ ...draft, restore_redactions })}
            />
            Put redacted input values back into the answer
          </span>
        </div>
        {error && <div style={{ fontSize: 12, color: "var(--text-danger)" }}>{error}</div>}
      </div>
    </Modal>
  );
}

export function IdentityDialog({
  identity,
  roles,
  rulesets,
  principals,
  onClose,
  onSaved,
}: {
  identity: AiIdentity | null;
  roles: AiRole[];
  rulesets: GuardrailRuleset[];
  principals: WorkspacePrincipalRef[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<AiIdentityInput>(() => ({
    name: identity?.name ?? "",
    description: identity?.description ?? "",
    kind: identity?.kind ?? "assistant",
    role_id: identity?.role_id ?? roles[0]?.id ?? "",
    enabled: identity?.enabled ?? true,
    surfaces: identity?.surfaces ?? [],
    principal_ids: identity?.principal_ids ?? [],
    ruleset_ids: identity?.ruleset_ids ?? [],
    allowed_models: identity?.allowed_models ?? [],
    max_requests_per_hour: identity?.max_requests_per_hour ?? 0,
  }));
  const { saving, error, run } = useSave(onSaved);
  const save = () =>
    run(
      () => (identity ? api.guardrails.saveIdentity(identity.id, draft) : api.guardrails.createIdentity(draft)),
      identity ? "AI identity saved" : "AI identity created",
    );

  return (
    <Modal
      open
      onClose={onClose}
      title={identity ? `Edit ${identity.name}` : "New AI identity"}
      width={680}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} disabled={!draft.name.trim() || !draft.role_id} onClick={save}>
            {identity ? "Save identity" : "Create identity"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
          <Field label="Name" required>
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={100} />
          </Field>
          <Field label="Kind">
            <SegmentedControl
              size="sm"
              value={draft.kind}
              onChange={(kind) => setDraft({ ...draft, kind: kind as AiIdentity["kind"] })}
              options={[{ value: "assistant", label: "Assistant" }, { value: "service", label: "Service" }]}
            />
          </Field>
        </div>
        <Field label="Description">
          <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </Field>
        <Field label="AI role" required>
          <Select value={draft.role_id} onChange={(role_id) => setDraft({ ...draft, role_id })} options={roles.map((r) => ({ value: r.id, label: `${r.name} · ${r.mode}` }))} ariaLabel="AI role" />
        </Field>
        <Field label="Default for surfaces" hint="None selected: used only when someone picks it in the AI editor.">
          <ToggleChips label="Surfaces" options={SURFACES} value={draft.surfaces} onChange={(surfaces) => setDraft({ ...draft, surfaces })} />
        </Field>
        <Field label="Extra rulesets" hint="Added on top of the role's rulesets.">
          <RulesetPicker rulesets={rulesets} value={draft.ruleset_ids} onChange={(ruleset_ids) => setDraft({ ...draft, ruleset_ids })} />
        </Field>
        <Field
          label="Bound workspace identities"
          hint="These users and service accounts always run AI requests as this identity and cannot choose another."
        >
          {principals.length ? (
            <ToggleChips
              label="Workspace identities"
              options={principals.map((p) => ({ value: p.id, label: `${p.name}${p.kind === "service" ? " (service)" : ""}` }))}
              value={draft.principal_ids}
              onChange={(principal_ids) => setDraft({ ...draft, principal_ids })}
            />
          ) : (
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>Enable governance to bind users and service accounts.</span>
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
          <Field label="Allowed models" hint="provider:model or provider:*, one per line. Empty: every model.">
            <LinesInput mono rows={2} value={draft.allowed_models} onChange={(allowed_models) => setDraft({ ...draft, allowed_models })} placeholder="claude:*" />
          </Field>
          <Field label="Requests per hour" hint="0: no limit">
            <Input
              type="number"
              min={0}
              value={draft.max_requests_per_hour}
              onChange={(e) => setDraft({ ...draft, max_requests_per_hour: Number(e.target.value) })}
            />
          </Field>
        </div>
        <span className="flex items-center gap-2" style={{ fontSize: 13 }}>
          <Switch label="Enabled" checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} />
          Enabled
        </span>
        {error && <div style={{ fontSize: 12, color: "var(--text-danger)" }}>{error}</div>}
      </div>
    </Modal>
  );
}
