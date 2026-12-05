"use client";

import { CheckCircle2, Clock, Copy, Link2, Network, Pencil, Star, Workflow, X, XCircle } from "lucide-react";
import Link from "next/link";
import React, { useState } from "react";

import { Button, Field, IconButton, Input, Modal, Select, Textarea, useToast } from "@/components/ui";
import { RunStatusIcon, outcomeOf } from "@/components/jobs/JobsPipelinesHeader";
import { api } from "@/lib/api";
import type { DeploymentJobRef, Job, ModelDeployment } from "@/lib/types";

export function ModelIcon() {
  return (
    <span
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px]"
      style={{ background: "var(--bg-secondary)", color: "var(--text-secondary)" }}
    >
      <Network size={17} />
    </span>
  );
}

/** Copies a full name to the clipboard (the icon next to the page title). */
export function CopyNameButton({ value }: { value: string }) {
  const toast = useToast();
  return (
    <IconButton
      title="Copy full name"
      onClick={() => {
        navigator.clipboard
          .writeText(value)
          .then(() => toast(`Copied ${value}`, "success"))
          .catch(() => toast("Could not copy to the clipboard", "danger"));
      }}
    >
      <Copy size={14} />
    </IconButton>
  );
}

/** READY → green check, pending → clock, failed → red cross. */
export function VersionStatusIcon({ status }: { status?: string | null }) {
  const s = (status ?? "").toUpperCase();
  if (s === "READY")
    return (
      <span title="Ready" className="inline-flex">
        <CheckCircle2 size={16} style={{ color: "var(--text-success)" }} />
      </span>
    );
  if (s.includes("FAIL"))
    return (
      <span title="Failed registration" className="inline-flex">
        <XCircle size={16} style={{ color: "var(--text-danger)" }} />
      </span>
    );
  return (
    <span title="Pending registration" className="inline-flex">
      <Clock size={16} style={{ color: "var(--text-secondary)" }} />
    </span>
  );
}

/** Section heading used down the left column ("Description", "Versions", …). */
export function SectionTitle({ children, extra }: { children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <h2 className="mb-2 flex items-center gap-1.5 font-semibold" style={{ fontSize: 14 }}>
      {children}
      {extra}
    </h2>
  );
}

/** Description block: "Add" when empty, text plus pencil when set, inline editor. */
export function DescriptionEditor({
  value,
  onSave,
  emptyLabel = "Add",
  variant = "button",
}: {
  value: string;
  onSave: (next: string) => Promise<void>;
  emptyLabel?: string;
  /** "button": empty state is a small "Add" button (model page);
   *  "link": empty state is "Add description" text with a pencil (version page). */
  variant?: "button" | "link";
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const start = () => {
    setDraft(value);
    setEditing(true);
  };
  const save = async () => {
    setBusy(true);
    try {
      await onSave(draft.trim());
      setEditing(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the description", "danger");
    } finally {
      setBusy(false);
    }
  };

  if (editing)
    return (
      <div className="flex max-w-2xl flex-col gap-2">
        <Textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
        <div className="flex gap-2">
          <Button variant="primary" size="sm" onClick={save} loading={busy}>
            Save
          </Button>
          <Button size="sm" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </div>
    );

  if (value)
    return (
      <div className="flex items-start gap-1.5" style={{ fontSize: 13 }}>
        <span className="whitespace-pre-wrap">{value}</span>
        <IconButton title="Edit description" onClick={start}>
          <Pencil size={13} />
        </IconButton>
      </div>
    );

  if (variant === "link")
    return (
      <button type="button" onClick={start} className="flex items-center gap-1.5" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
        Add description <Pencil size={13} style={{ color: "var(--link)" }} />
      </button>
    );

  return (
    <Button size="sm" onClick={start}>
      {emptyLabel}
    </Button>
  );
}

/** Label/value rows in the right-hand "About this …" panel. */
export function AboutGrid({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <div className="grid gap-x-4 gap-y-2.5" style={{ fontSize: 13, gridTemplateColumns: "110px minmax(0, 1fr)" }}>
      {rows.map(([label, value]) => (
        <React.Fragment key={label}>
          <span style={{ color: "var(--text-secondary)" }}>{label}</span>
          <span className="min-w-0 break-words">{value ?? "—"}</span>
        </React.Fragment>
      ))}
    </div>
  );
}

/** "Activity log" card: Time / [Version] / Log. */
export function ActivityLog({
  entries,
  showVersion,
}: {
  entries: { time?: number; version?: number; text: React.ReactNode }[];
  showVersion?: boolean;
}) {
  return (
    <div className="lh-card overflow-hidden px-3 pb-2">
      <table className="w-full" style={{ fontSize: 13 }}>
        <thead>
          <tr style={{ borderBottom: "1px solid var(--border)" }}>
            <th className="py-2.5 text-left font-semibold" style={{ width: 200 }}>Time</th>
            {showVersion && <th className="py-2.5 text-left font-semibold" style={{ width: 120 }}>Version</th>}
            <th className="py-2.5 text-left font-semibold">Log</th>
          </tr>
        </thead>
        <tbody>
          {entries.length === 0 && (
            <tr>
              <td colSpan={showVersion ? 3 : 2} className="py-4 text-center" style={{ color: "var(--text-secondary)" }}>
                No log entries
              </td>
            </tr>
          )}
          {entries.map((e, i) => (
            <tr key={i} style={{ borderBottom: i < entries.length - 1 ? "1px solid var(--border)" : undefined }}>
              <td className="py-2.5 mono" style={{ fontSize: 12 }}>{e.time ? formatLogTime(e.time) : "—"}</td>
              {showVersion && <td className="py-2.5">{e.version ?? ""}</td>}
              <td className="py-2.5">{e.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Formats a timestamp as 2025-06-06 13:42:48. */
export function formatLogTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Star next to a model's name (favorites live in the workspace database). */
export function FavoriteStar({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  return (
    <IconButton title={active ? "Remove from favorites" : "Add to favorites"} active={active} onClick={onToggle}>
      <Star size={15} fill={active ? "currentColor" : "none"} />
    </IconButton>
  );
}

/** A removable key:value or alias chip. */
export function Chip({ children, onRemove, label }: { children: React.ReactNode; onRemove?: () => void; label: string }) {
  return (
    <span
      className="inline-flex max-w-full items-center gap-1 rounded-[4px] px-1.5 py-0.5"
      style={{ fontSize: 12, background: "var(--bg-secondary)", border: "1px solid var(--border)" }}
    >
      <span className="truncate">{children}</span>
      {onRemove && (
        <button aria-label={`Remove ${label}`} title={`Remove ${label}`} onClick={onRemove} className="inline-flex" style={{ color: "var(--text-secondary)" }}>
          <X size={12} />
        </button>
      )}
    </span>
  );
}

/** "Tags" block of the model page: chips plus an "Add tags" dialog. */
export function TagsEditor({ tags, onSave }: { tags: Record<string, string>; onSave: (tags: Record<string, string>) => Promise<void> }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (next: Record<string, string>, message: string) => {
    setBusy(true);
    try {
      await onSave(next);
      toast(message, "success");
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save tags", "danger");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const k = key.trim();
    if (!k) return;
    if (await save({ ...tags, [k]: value.trim() }, `Tag “${k}” saved`)) {
      setOpen(false);
      setKey("");
      setValue("");
    }
  };
  const entries = Object.entries(tags);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {entries.map(([k, v]) => (
        <Chip
          key={k}
          label={`tag ${k}`}
          onRemove={() => {
            const next = { ...tags };
            delete next[k];
            void save(next, `Tag “${k}” removed`);
          }}
        >
          {v ? `${k}: ${v}` : k}
        </Chip>
      ))}
      <Button size="sm" onClick={() => setOpen(true)}>
        {entries.length ? "Edit tags" : "Add tags"}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Add tag"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={add} loading={busy} disabled={!key.trim()}>
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Key" required>
            <Input aria-label="Tag key" value={key} onChange={(e) => setKey(e.target.value)} autoFocus />
          </Field>
          <Field label="Value">
            <Input aria-label="Tag value" value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

const ALIAS = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** "Aliases" block of the version page: chips plus "Add alias". An alias names
 *  one version; adding an existing alias here moves it to this version. */
export function AliasesEditor({
  aliases,
  onAdd,
  onRemove,
}: {
  aliases: string[];
  onAdd: (alias: string) => Promise<void>;
  onRemove: (alias: string) => Promise<void>;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = ALIAS.test(alias.trim()) && !/^v\d+$/i.test(alias.trim()) && alias.trim().toLowerCase() !== "latest";
  const add = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      await onAdd(alias.trim());
      toast(`Alias “${alias.trim()}” set`, "success");
      setOpen(false);
      setAlias("");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not set the alias", "danger");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {aliases.map((a) => (
        <Chip
          key={a}
          label={`alias ${a}`}
          onRemove={() =>
            void onRemove(a)
              .then(() => toast(`Alias “${a}” removed`, "success"))
              .catch((err) => toast(err instanceof Error ? err.message : "Could not remove the alias", "danger"))
          }
        >
          @{a}
        </Chip>
      ))}
      <Button size="sm" onClick={() => setOpen(true)}>
        Add alias
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Add alias"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={add} loading={busy} disabled={!valid}>
              Save
            </Button>
          </>
        }
      >
        <Field label="Alias" hint="For example champion. If the alias is on another version, it moves to this one. 'latest' and v<number> are reserved.">
          <Input aria-label="Alias" className="mono" value={alias} onChange={(e) => setAlias(e.target.value)} autoFocus />
        </Field>
      </Modal>
    </div>
  );
}

const DEPLOY_HELP =
  "To manage the model lifecycle, link a deployment job. A deployment job can automatically trigger steps such as evaluation, approval, and deployment each time a new model version is created.";

export function DeploymentJobLink({ job }: { job: DeploymentJobRef }) {
  if (job.missing) {
    return <span style={{ color: "var(--text-danger)", fontSize: 13 }}>The connected job was deleted.</span>;
  }
  return (
    <Link href={`/jobs/${job.id}`} className="inline-flex min-w-0 items-center gap-1.5" style={{ fontSize: 13 }}>
      <Workflow size={15} className="shrink-0" />
      <span className="truncate">{job.name}</span>
    </Link>
  );
}

const OUTCOME_LABEL: Record<string, string> = {
  success: "Succeeded",
  failed: "Failed",
  running: "Running",
  canceled: "Canceled",
  pending: "Pending",
};

/** Status of a deployment job run, linking to the run (Versions table, version page). */
export function DeploymentStatus({ run }: { run: ModelDeployment | null | undefined }) {
  if (!run) return null;
  return (
    <Link
      href={`/job-runs/${run.run_id}`}
      onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center gap-1.5"
      style={{ fontSize: 13 }}
    >
      <RunStatusIcon status={run.status} size={15} />
      {OUTCOME_LABEL[outcomeOf(run.status)]}
    </Link>
  );
}

/** "Deployment job" block of the model page: connect, change or disconnect a job. */
export function DeploymentJobSection({
  fullName,
  job,
  onChange,
}: {
  fullName: string;
  job: DeploymentJobRef | null | undefined;
  onChange: () => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);

  const start = () => {
    setChoice(job?.id ?? "");
    setOpen(true);
    api.jobs
      .list()
      .then(setJobs)
      .catch(() => setJobs([]));
  };
  const save = async (jobId: string | null) => {
    setBusy(true);
    try {
      await api.catalog.setDeploymentJob(fullName, jobId);
      toast(jobId ? "Deployment job connected" : "Deployment job disconnected", "success");
      setOpen(false);
      onChange();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the deployment job", "danger");
    } finally {
      setBusy(false);
    }
  };
  const valid = (j: Job) => {
    const names = new Set((j.parameters ?? []).map((p) => p.name));
    return names.has("model_name") && names.has("model_version") && (j.max_concurrent_runs ?? 1) === 1;
  };
  const picked = jobs?.find((j) => j.id === choice);

  return (
    <div>
      {job ? (
        <div className="flex items-center justify-between gap-2">
          <DeploymentJobLink job={job} />
          <IconButton title="Edit deployment job" onClick={start}>
            <Pencil size={14} />
          </IconButton>
        </div>
      ) : (
        <>
          <p className="mb-3" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            {DEPLOY_HELP}
          </p>
          <Button size="sm" icon={<Link2 size={14} />} onClick={start}>
            Connect deployment job
          </Button>
        </>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Deployment job"
        footer={
          <>
            {job && (
              <Button variant="danger" className="mr-auto" onClick={() => void save(null)} loading={busy}>
                Disconnect
              </Button>
            )}
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void save(choice)} loading={busy} disabled={!choice || (picked ? !valid(picked) : true)}>
              Save changes
            </Button>
          </>
        }
      >
        <p className="mb-4" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
          {DEPLOY_HELP}
        </p>
        <div className="mb-1 font-semibold" style={{ fontSize: 13 }}>
          Deployment trigger job
        </div>
        <p className="mb-2" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          A valid deployment job must contain the model_name and model_version as job parameters. The maximum number of
          concurrent runs must be 1 (the default setting).
        </p>
        <Select
          ariaLabel="Deployment trigger job"
          value={choice}
          onChange={setChoice}
          disabled={!jobs}
          options={[
            { value: "", label: jobs ? "Select a job" : "Loading jobs…" },
            ...(jobs ?? []).map((j) => ({ value: j.id, label: valid(j) ? j.name : `${j.name} (missing model_name / model_version)` })),
          ]}
        />
        {picked && !valid(picked) && (
          <p className="mt-2" style={{ fontSize: 12, color: "var(--text-danger)" }}>
            Add the job parameters model_name and model_version to “{picked.name}” and keep its concurrent-run limit at 1.
          </p>
        )}
      </Modal>
    </div>
  );
}

/** Activity log rows for deployment job runs and their tasks. */
export function deploymentLogEntries(runs: ModelDeployment[]): { time?: number; version?: number; text: React.ReactNode }[] {
  const ms = (t: string | null | undefined) => (t ? new Date(t).getTime() : undefined);
  const runLink = (r: ModelDeployment) => (
    <Link href={`/job-runs/${r.run_id}`}>{r.run_number ?? r.run_id.slice(0, 8)}</Link>
  );
  const verb = (status: string | null | undefined) => {
    const o = outcomeOf(status);
    return o === "success" ? "succeeded" : o === "failed" ? "failed" : o === "canceled" ? "was canceled" : null;
  };
  const out: { time?: number; version?: number; text: React.ReactNode }[] = [];
  for (const r of runs) {
    out.push({ time: ms(r.started_at ?? r.created_at), version: r.version, text: <>Deployment job run {runLink(r)} started.</> });
    for (const t of r.tasks) {
      const v = verb(t.status);
      if (v && t.ended_at) {
        out.push({ time: ms(t.ended_at), version: r.version, text: <>Task {t.key} {v} for deployment job run {runLink(r)}.</> });
      }
    }
    const v = verb(r.status);
    if (v && r.ended_at) {
      out.push({ time: ms(r.ended_at), version: r.version, text: <>Deployment job run {runLink(r)} {v}.</> });
    }
  }
  return out;
}
