"use client";

import {
  ChevronDown, CircleCheck, CircleOff, Copy, CopyPlus, Folder, MoreVertical, PanelRightClose, PanelRightOpen, Pause, Pencil,
  Play, Plus, RefreshCw, Repeat, RotateCcw, Save, Send, Square, Trash2, Workflow,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import React, { useCallback, useMemo, useState } from "react";

import { Dag } from "@/components/Dag";
import { PageHeader } from "@/components/shell/PageHeader";
import {
  Badge, Button, DataTable, Dropdown, EmptyState, ErrorBanner, Field, IconButton, Input, Modal, Select, Skeleton,
  StatusBadge, Switch, Tabs, Textarea, useToast,
} from "@/components/ui";
import {
  errorCode, formatStart, launchedLabel, outcomeOf, RunStatusIcon, RunStatusText,
} from "@/components/jobs/JobsPipelinesHeader";
import {
  ARMS_H, CARD_W, COND_ROW_H, ConditionArms, FOR_EACH_PAD, ForEachFrame, NodeCard, NodeRow, NodeTitle, RUN_IF_LABEL,
  RUN_IF_PAD, RunIfCaption, cardHeight, conditionPorts, ConditionExpression, taskTypeMeta,
} from "@/components/jobs/graph";
import { api } from "@/lib/api";
import { formatDateTime, formatDuration, formatRelative } from "@/lib/format";
import { CRON_PRESETS, scheduleLabel } from "@/lib/schedule";
import type { Job, JobMatrix, JobRun, JobTask, RunIf, Schedule, TaskType } from "@/lib/types";
import { useAsync, useInterval } from "@/lib/useAsync";

const TASK_TYPES: { value: TaskType; label: string }[] = [
  { value: "sql", label: "SQL" },
  { value: "notebook", label: "Notebook" },
  { value: "saved_query", label: "Saved query" },
  { value: "dashboard", label: "Dashboard refresh" },
  { value: "condition", label: "Condition (if/else)" },
  { value: "for_each", label: "For each" },
  { value: "run_job", label: "Run job" },
  { value: "pipeline", label: "Pipeline" },
];

const RUN_IF: { value: RunIf; label: string }[] = [
  { value: "ALL_SUCCESS", label: "All dependencies succeeded" },
  { value: "ALL_DONE", label: "All dependencies done" },
  { value: "NONE_FAILED", label: "No dependency failed" },
  { value: "AT_LEAST_ONE_SUCCESS", label: "At least one succeeded" },
  { value: "AT_LEAST_ONE_FAILED", label: "At least one failed" },
  { value: "ALL_FAILED", label: "All dependencies failed" },
];

/** The pickable targets a task can point at, fetched once for the whole page. */
function useJobResources() {
  const notebooks = useAsync(() => api.notebooks.list(), []);
  const savedQueries = useAsync(() => api.sql.saved(), []);
  const dashboards = useAsync(() => api.dashboards.list(), []);
  const jobs = useAsync(() => api.jobs.list(), []);
  const pipelines = useAsync(() => api.pipelines.list(), []);
  return { notebooks, savedQueries, dashboards, jobs, pipelines };
}

type JobResources = ReturnType<typeof useJobResources>;

function blankTask(key: string): JobTask {
  return {
    key,
    name: key,
    description: "",
    type: "sql",
    sql: "",
    notebook_id: null,
    query_id: null,
    dashboard_id: null,
    run_job_id: null,
    pipeline_id: null,
    condition: null,
    for_each: null,
    inner_task: null,
    depends_on: [],
    run_if: "ALL_SUCCESS",
    retry: { max_retries: 0, min_retry_interval_millis: 0, retry_on_timeout: false },
    timeout_seconds: 0,
    parameters: {},
    capture_output: false,
    disabled: false,
  };
}

export default function JobDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();

  const job = useAsync(async (): Promise<Job> => {
    const j = await api.jobs.get(id);
    // Tolerate rows from an older schema (or a stale backend) where JSON columns
    // arrive unparsed or absent.
    return {
      ...j,
      tasks: Array.isArray(j.tasks) ? j.tasks : [],
      tags: Array.isArray(j.tags) ? j.tags : [],
      parameters: Array.isArray(j.parameters) ? j.parameters : [],
      notifications: {
        on_start: [],
        on_success: [],
        on_failure: [],
        on_duration_warning: [],
        min_duration_warning_seconds: 0,
        ...(j.notifications && typeof j.notifications === "object" && !Array.isArray(j.notifications) ? j.notifications : {}),
      },
    };
  }, [id]);
  const runs = useAsync(() => api.jobs.runs(id, 50), [id]);
  const resources = useJobResources();
  const searchParams = useSearchParams();
  const [tab, setTab] = useState(["tasks", "configuration"].includes(searchParams.get("tab") ?? "") ? "tasks" : "runs");
  const [deleting, setDeleting] = useState(false);
  const [draft, setDraft] = useState<Job | null>(null);
  const draftState = draft;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runParamsOpen, setRunParamsOpen] = useState(false);
  const [runParams, setRunParams] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<string[]>([]);

  const [syncedJob, setSyncedJob] = useState<Job | null>(null);
  if (job.data && job.data !== syncedJob) {
    setSyncedJob(job.data);
    setDraft(structuredClone(job.data));
    setSelectedKey((k) => k ?? job.data!.tasks[0]?.key ?? null);
  }

  useInterval(() => {
    if ((runs.data ?? []).some((r) => r.status === "RUNNING" || r.status === "QUEUED")) runs.reload();
  }, 2500);

  const dirty = useMemo(
    () => draft && job.data && JSON.stringify(draft) !== JSON.stringify(job.data),
    [draft, job.data],
  );

  const patchTask = (key: string, patch: Partial<JobTask>) =>
    setDraft((prev) =>
      prev ? { ...prev, tasks: prev.tasks.map((t) => (t.key === key ? { ...t, ...patch } : t)) } : prev,
    );

  const addTask = (afterKey?: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      let n = prev.tasks.length + 1;
      while (prev.tasks.some((t) => t.key === `task_${n}`)) n++;
      const t = blankTask(`task_${n}`);
      if (afterKey) t.depends_on = [{ key: afterKey, outcome: "success" }];
      setSelectedKey(t.key);
      return { ...prev, tasks: [...prev.tasks, t] };
    });
  };

  const duplicateTask = (key: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const src = prev.tasks.find((t) => t.key === key);
      if (!src) return prev;
      let n = prev.tasks.length + 1;
      while (prev.tasks.some((t) => t.key === `${src.key}_copy${n}`)) n++;
      const copy = { ...structuredClone(src), key: `${src.key}_copy${n}`, name: `${src.name ?? src.key} copy` };
      setSelectedKey(copy.key);
      return { ...prev, tasks: [...prev.tasks, copy] };
    });
  };

  const removeTask = (key: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const tasks = prev.tasks
        .filter((t) => t.key !== key)
        .map((t) => ({ ...t, depends_on: t.depends_on.filter((d) => d.key !== key) }));
      setSelectedKey(tasks[0]?.key ?? null);
      return { ...prev, tasks };
    });
  };

  const renameTask = (oldKey: string, newKey: string) => {
    const clean = newKey.trim().replace(/[^\w]/g, "_");
    if (!clean) return;
    setDraft((prev) => {
      if (!prev) return prev;
      if (prev.tasks.some((t) => t.key === clean && t.key !== oldKey)) return prev;
      const tasks = prev.tasks.map((t) => ({
        ...t,
        key: t.key === oldKey ? clean : t.key,
        depends_on: t.depends_on.map((d) => (d.key === oldKey ? { ...d, key: clean } : d)),
      }));
      setSelectedKey(clean);
      return { ...prev, tasks };
    });
  };

  /** Saves the draft (or `override`, when a side-panel dialog applies a change). */
  const save = async (override?: Job): Promise<boolean> => {
    const draft = override ?? draftState;
    if (!draft) return false;
    setSaving(true);
    try {
      await api.jobs.update(id, {
        name: draft.name,
        description: draft.description,
        tasks: draft.tasks,
        schedule: draft.schedule ?? null,
        paused: draft.paused,
        tags: draft.tags,
        parameters: draft.parameters,
        max_concurrent_runs: draft.max_concurrent_runs,
        timeout_seconds: draft.timeout_seconds,
        queue_enabled: draft.queue_enabled,
        continuous: draft.continuous,
        notifications: draft.notifications,
      });
      toast("Job saved", "success");
      setErrors([]);
      job.reload();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save";
      setErrors(msg.split("; "));
      toast(msg, "danger");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const triggerRun = async (params: Record<string, string> = {}) => {
    setRunning(true);
    try {
      const run = await api.jobs.run(id, params);
      toast(`Run #${run.run_number} started`, "info");
      router.push(`/job-runs/${run.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Run failed", "danger");
    } finally {
      setRunning(false);
      setRunParamsOpen(false);
    }
  };

  const onRunNow = () => {
    if ((job.data?.parameters.length ?? 0) > 0) {
      setRunParams(Object.fromEntries((job.data!.parameters).map((p) => [p.name, p.default])));
      setRunParamsOpen(true);
    } else {
      triggerRun();
    }
  };

  const selected = draft?.tasks.find((t) => t.key === selectedKey) ?? null;

  /** The "source" line on a task card — the notebook, query or job it points at. */
  const sourceLabel = useCallback(
    (t: JobTask): string | null => {
      const find = (list: { id: string; name: string }[] | null | undefined, id?: string | null) =>
        id ? list?.find((x) => x.id === id)?.name ?? id : null;
      switch (t.type) {
        case "notebook":
          return find(resources.notebooks.data, t.notebook_id);
        case "saved_query":
          return find(resources.savedQueries.data, t.query_id);
        case "dashboard":
          return find(resources.dashboards.data, t.dashboard_id);
        case "run_job":
          return find(resources.jobs.data, t.run_job_id);
        case "pipeline":
          return find(resources.pipelines.data, t.pipeline_id);
        case "sql":
          return t.sql.trim().split("\n")[0]?.slice(0, 64) || null;
        default:
          return null;
      }
    },
    [resources],
  );

  const applyAndSave = (patch: Partial<Job>) => {
    if (!draft) return Promise.resolve(false);
    const next = { ...draft, ...patch };
    setDraft(next);
    return save(next);
  };

  const cloneJob = async () => {
    if (!draft) return;
    try {
      const copy = await api.jobs.create({
        name: `Clone of ${draft.name}`,
        description: draft.description,
        tasks: draft.tasks,
        tags: draft.tags,
        parameters: draft.parameters,
        notifications: draft.notifications,
        max_concurrent_runs: draft.max_concurrent_runs,
        timeout_seconds: draft.timeout_seconds,
        queue_enabled: draft.queue_enabled,
        paused: true,
      });
      toast(`Cloned to “${copy.name}”`, "success");
      router.push(`/jobs/${copy.id}?tab=tasks`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not clone the job", "danger");
    }
  };

  const deleteJob = async () => {
    setSaving(true);
    try {
      await api.jobs.remove(id);
      toast("Job deleted", "success");
      router.push("/jobs");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the job", "danger");
      setSaving(false);
    }
  };

  const selectTab = (next: string) => {
    setTab(next);
    router.replace(`/jobs/${id}?tab=${next}`, { scroll: false });
  };

  return (
    <div className="pb-10">
      <PageHeader
        icon={<JobIcon />}
        title={
          draft ? (
            <span className="flex items-center gap-1">
              <InlineName value={draft.name} onSave={(name) => applyAndSave({ name })} />
            </span>
          ) : (
            "Job"
          )
        }
        breadcrumbs={[{ label: "Jobs & Pipelines", href: "/jobs" }]}
        actions={
          <>
            {dirty && (
              <Button icon={<Save size={14} />} onClick={() => save()} loading={saving}>
                Save changes
              </Button>
            )}
            <Dropdown
              trigger={
                <IconButton title="More actions">
                  <MoreVertical size={16} />
                </IconButton>
              }
              items={[
                { label: "Clone job", icon: <CopyPlus size={14} />, onClick: cloneJob, disabled: !draft },
                { label: "Delete job", icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting(true) },
              ]}
            />
            <div className="flex">
              <Button
                variant="primary"
                onClick={onRunNow}
                loading={running}
                style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
              >
                Run now
              </Button>
              <Dropdown
                trigger={
                  <Button
                    variant="primary"
                    title="More run options"
                    aria-label="More run options"
                    style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeft: "1px solid rgba(255,255,255,0.35)", paddingLeft: 6, paddingRight: 6 }}
                  >
                    <ChevronDown size={14} />
                  </Button>
                }
                items={[
                  {
                    label: "Run now with different parameters",
                    onClick: () => {
                      setRunParams(Object.fromEntries((job.data?.parameters ?? []).map((p) => [p.name, p.default])));
                      setRunParamsOpen(true);
                    },
                  },
                ]}
              />
            </div>
          </>
        }
      />

      <div className="px-6">
        <Tabs
          active={tab}
          onChange={selectTab}
          className="mb-4"
          tabs={[
            { id: "runs", label: "Runs" },
            { id: "tasks", label: "Tasks" },
          ]}
        />

        {job.loading && <Skeleton style={{ height: 240 }} />}
        {job.error && <ErrorBanner message={job.error} onRetry={job.reload} />}
        {errors.length > 0 && (
          <div className="mb-3">
            <ErrorBanner message={errors.join(" · ")} />
          </div>
        )}

        {draft && (
          <div className="flex flex-col items-stretch gap-4 xl:flex-row xl:items-start">
            <div className="flex min-w-0 flex-1 flex-col gap-4">
              {tab === "runs" && <RunsTab jobId={id} runs={runs} onRunNow={onRunNow} />}
              {tab === "tasks" && (
                <>
                  <TaskGraph
                    tasks={draft.tasks}
                    selectedKey={selectedKey}
                    onSelect={setSelectedKey}
                    onAdd={() => addTask(selectedKey ?? undefined)}
                    onAddDownstream={(k) => addTask(k)}
                    onDuplicate={duplicateTask}
                    onRemove={removeTask}
                    onToggleDisabled={(k) => {
                      const t = draft.tasks.find((x) => x.key === k);
                      if (t) patchTask(k, { disabled: !t.disabled });
                    }}
                    sourceLabel={sourceLabel}
                  />
                  {selected ? (
                    <TaskPanel
                      job={draft}
                      task={selected}
                      resources={resources}
                      onPatch={(patch) => patchTask(selected.key, patch)}
                      onRename={(k) => renameTask(selected.key, k)}
                      onDuplicate={() => duplicateTask(selected.key)}
                      onRemove={() => removeTask(selected.key)}
                      onAddDownstream={() => addTask(selected.key)}
                    />
                  ) : (
                    <div className="lh-card p-6 text-center" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                      Select a task in the graph, or <button className="underline" onClick={() => addTask()}>add one</button>.
                    </div>
                  )}
                  {dirty && (
                    <div className="flex justify-end gap-2">
                      <Button onClick={() => job.data && setDraft(structuredClone(job.data))}>Cancel</Button>
                      <Button variant="primary" onClick={() => save()} loading={saving}>
                        Save task
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
            <JobDetailsPanel job={draft} saved={job.data} onSave={applyAndSave} saving={saving} />
          </div>
        )}
      </div>

      <Modal
        open={runParamsOpen}
        onClose={() => setRunParamsOpen(false)}
        title="Run now with different parameters"
        footer={
          <>
            <Button onClick={() => setRunParamsOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={running} onClick={() => triggerRun(runParams)}>
              Run
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {Object.keys(runParams).length === 0 && (
            <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              This job has no job parameters. Add one under Job parameters, or add a run-only key below.
            </p>
          )}
          {Object.entries(runParams).map(([name, value]) => (
            <Field key={name} label={name}>
              <Input value={value} onChange={(e) => setRunParams((prev) => ({ ...prev, [name]: e.target.value }))} />
            </Field>
          ))}
          <div>
            <Button
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => {
                let n = Object.keys(runParams).length + 1;
                while (`param_${n}` in runParams) n++;
                setRunParams((prev) => ({ ...prev, [`param_${n}`]: "" }));
              }}
            >
              Add
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete job"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={deleteJob} loading={saving}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <span className="font-medium">{draft?.name}</span> and its run history? This cannot be undone.
        </p>
      </Modal>
    </div>
  );
}

function JobIcon() {
  return (
    <span
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px]"
      style={{ background: "var(--bg-secondary)", color: "var(--text-secondary)" }}
    >
      <Workflow size={17} />
    </span>
  );
}

function InlineName({ value, onSave }: { value: string; onSave: (next: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const commit = async () => {
    const next = text.trim();
    setEditing(false);
    if (next && next !== value) await onSave(next);
    else setText(value);
  };
  if (editing)
    return (
      <input
        autoFocus
        aria-label="Job name"
        onFocus={(e) => e.currentTarget.select()}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            setText(value);
            setEditing(false);
          }
        }}
        className="rounded-[4px] px-1"
        style={{ font: "inherit", background: "var(--bg-primary)", border: "1px solid var(--action-primary-bg)", color: "var(--text-primary)", minWidth: 240 }}
      />
    );
  return (
    <button
      type="button"
      title="Rename job"
      onClick={() => {
        setText(value);
        setEditing(true);
      }}
      className="rounded-[4px] px-1 text-left hover:bg-[var(--bg-secondary)]"
      style={{ font: "inherit", marginLeft: -4 }}
    >
      {value}
    </button>
  );
}

/* --------------------------------------------------------------- task graph */

/** The Tasks tab canvas: a task graph you can pan, zoom,
 *  search, and edit through the toolbar that floats over the selected node. */
function TaskGraph({
  tasks,
  selectedKey,
  onSelect,
  onAdd,
  onAddDownstream,
  onDuplicate,
  onRemove,
  onToggleDisabled,
  sourceLabel,
}: {
  tasks: JobTask[];
  selectedKey: string | null;
  onSelect: (k: string | null) => void;
  onAdd: () => void;
  onAddDownstream: (k: string) => void;
  onDuplicate: (k: string) => void;
  onRemove: (k: string) => void;
  onToggleDisabled: (k: string) => void;
  sourceLabel: (t: JobTask) => string | null;
}) {
  const nodes = useMemo(() => tasks.map((t) => ({ id: t.key, task: t })), [tasks]);
  const edges = useMemo(
    () => tasks.flatMap((t) => t.depends_on.map((d) => ({ source: d.key, target: t.key, outcome: d.outcome }))),
    [tasks],
  );

  /** Meta rows under the title of a task card. */
  const rowsOf = (t: JobTask): { icon: React.ReactNode; text: string }[] => {
    const { label, Icon } = taskTypeMeta(t.type);
    const rows: { icon: React.ReactNode; text: string }[] = [];
    if (t.type !== "condition") rows.push({ icon: <Icon size={11} />, text: label });
    const source = sourceLabel(t);
    if (source) rows.push({ icon: <Folder size={11} />, text: source });
    if (t.type === "for_each") {
      const count = (() => {
        try {
          const parsed = JSON.parse(t.for_each?.inputs || "[]");
          return Array.isArray(parsed) ? parsed.length : "?";
        } catch {
          return "?";
        }
      })();
      rows.push({ icon: <Repeat size={11} />, text: `${count} iterations · ${t.inner_task?.type ?? "no task"}` });
    }
    if (t.retry.max_retries > 0 || t.timeout_seconds > 0) {
      rows.push({
        icon: <RotateCcw size={11} />,
        text: [t.retry.max_retries > 0 && `${t.retry.max_retries} retries`, t.timeout_seconds > 0 && `${t.timeout_seconds}s timeout`]
          .filter(Boolean)
          .join(" · "),
      });
    }
    return rows;
  };

  const geometry = (t: JobTask) => {
    const isLoop = t.type === "for_each";
    const isCond = t.type === "condition";
    const runIfPad = t.depends_on.length > 0 && t.run_if !== "ALL_SUCCESS" ? RUN_IF_PAD : 0;
    const h = isCond
      ? cardHeight(0, false) + COND_ROW_H + ARMS_H
      : cardHeight(Math.max(1, rowsOf(t).length), false);
    return {
      isLoop,
      isCond,
      runIfPad,
      h,
      padTop: runIfPad + (isLoop ? FOR_EACH_PAD.top : 0),
      padLeft: isLoop ? FOR_EACH_PAD.side : 0,
      padRight: isLoop ? FOR_EACH_PAD.side : 0,
      padBottom: isLoop ? FOR_EACH_PAD.bottom : 0,
    };
  };

  const nodeBox = useCallback((n: { task: JobTask }) => {
    const g = geometry(n.task);
    return {
      w: CARD_W,
      h: g.h,
      padTop: g.padTop,
      padLeft: g.padLeft,
      padRight: g.padRight,
      padBottom: g.padBottom,
      ports: g.isCond ? conditionPorts(g.h) : undefined,
    };
    // `geometry` is derived from the task passed in, so it needs no dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Dag
      nodes={nodes}
      edges={edges}
      selectedId={selectedKey}
      onSelect={onSelect}
      height={520}
      onAdd={onAdd}
      addLabel="Add task"
      searchText={(n) => `${n.task.name ?? ""} ${n.task.key} ${n.task.type}`}
      nodeBox={nodeBox}
      renderDecoration={(n) => {
        const t = n.task;
        const g = geometry(t);
        return (
          <>
            {g.runIfPad > 0 && <RunIfCaption text={RUN_IF_LABEL[t.run_if]} />}
            {g.isLoop && <ForEachFrame label={t.name || t.key} top={g.runIfPad + FOR_EACH_PAD.top - 12} />}
          </>
        );
      }}
      renderNodeToolbar={(n) => (
        <>
          <IconButton title="Add downstream task" onClick={() => onAddDownstream(n.id)}>
            <Plus size={14} />
          </IconButton>
          <IconButton title="Clone task" onClick={() => onDuplicate(n.id)}>
            <Copy size={14} />
          </IconButton>
          <IconButton
            title={n.task.disabled ? "Enable task" : "Disable task"}
            onClick={() => onToggleDisabled(n.id)}
          >
            {n.task.disabled ? <CircleCheck size={14} /> : <CircleOff size={14} />}
          </IconButton>
          <IconButton title="Delete task" onClick={() => onRemove(n.id)}>
            <Trash2 size={14} />
          </IconButton>
        </>
      )}
      renderNode={(n, { selected }) => {
        const t = n.task;
        const g = geometry(t);
        return (
          <NodeCard
            selected={selected}
            dashed={t.disabled}
            faded={t.disabled}
          >
            <NodeTitle
              name={t.name || t.key}
              muted={t.disabled}
              right={t.disabled ? <CircleOff size={13} style={{ color: "var(--text-secondary)" }} /> : undefined}
            />
            {g.isCond ? (
              <>
                <ConditionExpression condition={t.condition} />
                <ConditionArms />
              </>
            ) : (
              rowsOf(t).map((r, i) => (
                <NodeRow key={i} icon={r.icon} title={r.text}>
                  {r.text}
                </NodeRow>
              ))
            )}
          </NodeCard>
        );
      }}
    />
  );
}

/* ------------------------------------------------------------ job details panel */

type PanelDialog = "description" | "tags" | "trigger" | "parameters" | "notifications" | "advanced" | null;

/** Each "Edit …" button in the right-hand rail opens a dialog that saves
 *  straight away. */
function JobDetailsPanel({
  job,
  saved,
  onSave,
  saving,
}: {
  job: Job;
  saved: Job | null;
  onSave: (patch: Partial<Job>) => Promise<boolean>;
  saving: boolean;
}) {
  const toast = useToast();
  const [dialog, setDialog] = useState<PanelDialog>(null);
  const [collapsed, setCollapsed] = useState(false);
  const copy = (value: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => toast("Job ID copied", "info"))
      .catch(() => toast("Could not copy to the clipboard", "danger"));
  };
  const apply = async (patch: Partial<Job>) => {
    if (await onSave(patch)) setDialog(null);
  };
  const n = job.notifications;
  const notificationCount = n.on_start.length + n.on_success.length + n.on_failure.length + n.on_duration_warning.length;
  const hasTrigger = Boolean(job.schedule) || job.continuous;
  const base = saved ?? job;

  if (collapsed)
    return (
      <aside className="shrink-0 self-start">
        <IconButton title="Show job details" onClick={() => setCollapsed(false)}>
          <PanelRightOpen size={16} />
        </IconButton>
      </aside>
    );

  return (
    <aside className="w-full shrink-0 self-start xl:w-80" aria-label="Job details">
      <DetailsSection
        title="Job details"
        extra={
          <IconButton title="Hide job details" onClick={() => setCollapsed(true)}>
            <PanelRightClose size={15} />
          </IconButton>
        }
      >
        <DetailRow label="Job ID">
          <span className="flex min-w-0 items-center gap-1">
            <span className="mono truncate" title={job.id}>{job.id}</span>
            <IconButton title="Copy job ID" onClick={() => copy(job.id)}>
              <Copy size={12} />
            </IconButton>
          </span>
        </DetailRow>
        <DetailRow label="Created">{formatDateTime(job.created_at)}</DetailRow>
        <DetailRow label="Last modified">{formatRelative(job.updated_at)}</DetailRow>
        <DetailRow label="Last run">
          {job.last_run ? (
            <Link href={`/job-runs/${job.last_run.id}`} className="inline-flex items-center gap-1.5">
              <RunStatusIcon status={job.last_run.status} size={13} />
              {formatStart(job.last_run.started_at)}
            </Link>
          ) : (
            <span style={{ color: "var(--text-secondary)" }}>Never run</span>
          )}
        </DetailRow>
        <DetailRow label="Description">
          {job.description ? (
            <span className="flex items-start gap-1">
              <span className="line-clamp-4 whitespace-pre-wrap">{job.description}</span>
              <IconButton title="Edit description" onClick={() => setDialog("description")}>
                <Pencil size={12} />
              </IconButton>
            </span>
          ) : (
            <Button size="sm" onClick={() => setDialog("description")}>
              Add description
            </Button>
          )}
        </DetailRow>
        <DetailRow label="Tags">
          <span className="flex flex-wrap items-center gap-1">
            {job.tags.map((t) => (
              <Badge key={t}>{t}</Badge>
            ))}
            <Button size="sm" onClick={() => setDialog("tags")}>
              {job.tags.length ? "Edit tags" : "Add tags"}
            </Button>
          </span>
        </DetailRow>
      </DetailsSection>

      <DetailsSection title="Schedules & Triggers">
        {hasTrigger ? (
          <>
            <div style={{ fontSize: 13 }}>
              {job.continuous ? "Continuous" : scheduleLabel(job.schedule)}
              {job.paused && <span style={{ color: "var(--text-secondary)" }}> (paused)</span>}
              {job.next_run_at && !job.paused && !job.continuous && (
                <span style={{ color: "var(--text-secondary)" }}>, next run {formatDateTime(job.next_run_at)}</span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <Button size="sm" onClick={() => setDialog("trigger")}>
                Edit trigger
              </Button>
              <Button size="sm" icon={job.paused ? <Play size={12} /> : <Pause size={12} />} onClick={() => onSave({ paused: !job.paused })} disabled={saving}>
                {job.paused ? "Resume" : "Pause"}
              </Button>
              <Button size="sm" onClick={() => onSave({ schedule: null, continuous: false })} disabled={saving}>
                Delete
              </Button>
            </div>
          </>
        ) : (
          <>
            <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>No triggers are defined for this job</div>
            <div className="mt-1">
              <Button size="sm" onClick={() => setDialog("trigger")}>
                Add trigger
              </Button>
            </div>
          </>
        )}
      </DetailsSection>

      <DetailsSection title="Job parameters">
        {job.parameters.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>No job parameters are defined for this job</div>
        ) : (
          <div className="flex flex-col gap-1">
            {job.parameters.map((p) => (
              <div key={p.name} className="mono flex items-baseline gap-1 truncate" style={{ fontSize: 12 }}>
                <span>{p.name}</span>
                <span style={{ color: "var(--text-secondary)" }}>: {p.default || "\"\""}</span>
              </div>
            ))}
          </div>
        )}
        <div className="mt-1">
          <Button size="sm" onClick={() => setDialog("parameters")}>
            Edit parameters
          </Button>
        </div>
      </DetailsSection>

      <DetailsSection title="Job notifications">
        <div style={{ fontSize: 13, color: notificationCount ? undefined : "var(--text-secondary)" }}>
          {notificationCount === 0
            ? "No notifications"
            : [
                n.on_start.length && `Start (${n.on_start.length})`,
                n.on_success.length && `Success (${n.on_success.length})`,
                n.on_failure.length && `Failure (${n.on_failure.length})`,
                n.on_duration_warning.length && `Duration warning (${n.on_duration_warning.length})`,
              ]
                .filter(Boolean)
                .join(", ")}
        </div>
        <div className="mt-1">
          <Button size="sm" onClick={() => setDialog("notifications")}>
            Edit notifications
          </Button>
        </div>
      </DetailsSection>

      <DetailsSection title="Advanced settings" last>
        <DetailRow label="Queue">
          <Switch label="Queue runs that exceed the concurrency limit" checked={job.queue_enabled} disabled={saving} onChange={(v) => onSave({ queue_enabled: v })} />
        </DetailRow>
        <DetailRow label="Max concurrent runs">{job.max_concurrent_runs}</DetailRow>
        <DetailRow label="Timeout">{job.timeout_seconds > 0 ? formatDuration(job.timeout_seconds * 1000) : "None"}</DetailRow>
        <div className="mt-1">
          <Button size="sm" onClick={() => setDialog("advanced")}>
            Edit advanced settings
          </Button>
        </div>
      </DetailsSection>

      {dialog === "description" && (
        <TextDialog
          title="Edit job description"
          label="Description"
          initial={base.description}
          multiline
          saving={saving}
          onClose={() => setDialog(null)}
          onSave={(description) => apply({ description })}
        />
      )}
      {dialog === "tags" && (
        <TextDialog
          title="Edit tags"
          label="Tags"
          hint="Separate tags with commas."
          initial={base.tags.join(", ")}
          saving={saving}
          onClose={() => setDialog(null)}
          onSave={(text) => apply({ tags: text.split(",").map((t) => t.trim()).filter(Boolean) })}
        />
      )}
      {dialog === "trigger" && <TriggerDialog job={base} saving={saving} onClose={() => setDialog(null)} onSave={apply} />}
      {dialog === "parameters" && <ParametersDialog job={base} saving={saving} onClose={() => setDialog(null)} onSave={apply} />}
      {dialog === "notifications" && <NotificationsDialog job={base} saving={saving} onClose={() => setDialog(null)} onSave={apply} />}
      {dialog === "advanced" && <AdvancedDialog job={base} saving={saving} onClose={() => setDialog(null)} onSave={apply} />}
    </aside>
  );
}

function DetailsSection({
  title,
  children,
  last,
  extra,
}: {
  title: string;
  children: React.ReactNode;
  last?: boolean;
  extra?: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="py-3" style={{ borderBottom: last ? "none" : "1px solid var(--border)" }}>
      <div className="flex items-center justify-between">
        <button className="flex items-center gap-1.5 text-left font-semibold" style={{ fontSize: 14 }} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <ChevronDown
            size={14}
            style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 120ms", color: "var(--text-secondary)" }}
          />
          {title}
        </button>
        {extra}
      </div>
      {open && <div className="mt-2.5 flex flex-col gap-2 pl-5">{children}</div>}
    </section>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2" style={{ fontSize: 13 }}>
      <span className="w-32 shrink-0" style={{ color: "var(--text-secondary)" }}>{label}</span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </div>
  );
}

/* --------------------------------------------------------------- task panel */

function TaskPanel({
  job,
  task,
  resources,
  onPatch,
  onRename,
  onDuplicate,
  onRemove,
  onAddDownstream,
}: {
  job: Job;
  task: JobTask;
  resources: JobResources;
  onPatch: (patch: Partial<JobTask>) => void;
  onRename: (key: string) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onAddDownstream: () => void;
}) {
  const { notebooks, savedQueries, dashboards, jobs, pipelines } = resources;

  const upstream = job.tasks.filter((t) => t.key !== task.key);
  const [keyDraft, setKeyDraft] = useState(task.key);
  const [syncedKey, setSyncedKey] = useState(task.key);
  if (task.key !== syncedKey) {
    setSyncedKey(task.key);
    setKeyDraft(task.key);
  }

  const inner = task.inner_task ?? blankTask("iteration");

  const setDep = (depKey: string, outcome: JobTask["depends_on"][number]["outcome"] | null) => {
    const rest = task.depends_on.filter((d) => d.key !== depKey);
    onPatch({ depends_on: outcome ? [...rest, { key: depKey, outcome }] : rest });
  };

  const paramRows = Object.entries(task.parameters);

  return (
    <div className="lh-card p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Field label="Task name" className="min-w-56">
          <Input value={task.name ?? ""} onChange={(e) => onPatch({ name: e.target.value })} />
        </Field>
        <Field label="Key" className="w-44">
          <Input
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            onBlur={() => keyDraft !== task.key && onRename(keyDraft)}
            className="mono"
          />
        </Field>
        <Field label="Type" className="w-52">
          <Select value={task.type} onChange={(v) => onPatch({ type: v as TaskType })} options={TASK_TYPES} />
        </Field>
        <span className="ml-auto flex items-center gap-1 pt-5">
          <IconButton title="Duplicate task" onClick={onDuplicate}><Copy size={14} /></IconButton>
          <IconButton title="Add downstream task" onClick={onAddDownstream}><Plus size={14} /></IconButton>
          <IconButton title="Remove task" onClick={onRemove}><Trash2 size={14} /></IconButton>
        </span>
      </div>

      {/* type-specific body */}
      {(task.type === "sql") && (
        <>
          <Field label="SQL" hint="Statements run in order. References like {{job.parameters.env}} and {{tasks.other.values.x}} are substituted.">
            <Textarea value={task.sql} onChange={(e) => onPatch({ sql: e.target.value })} rows={7} className="mono" />
          </Field>
          <label className="mt-2 flex items-center gap-2" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={task.capture_output} onChange={(e) => onPatch({ capture_output: e.target.checked })} />
            Publish the first result row as task values (referenced by <span className="mono">{`{{tasks.${task.key}.values.<column>}}`}</span>)
          </label>
        </>
      )}
      {task.type === "notebook" && (
        <Picker label="Notebook" value={task.notebook_id ?? ""} onChange={(v) => onPatch({ notebook_id: v })}
          options={(notebooks.data ?? []).map((n) => ({ value: n.id, label: n.name }))} />
      )}
      {task.type === "saved_query" && (
        <Picker label="Saved query" value={task.query_id ?? ""} onChange={(v) => onPatch({ query_id: v })}
          options={(savedQueries.data ?? []).map((q) => ({ value: q.id, label: q.name }))} />
      )}
      {task.type === "dashboard" && (
        <Picker label="Dashboard" value={task.dashboard_id ?? ""} onChange={(v) => onPatch({ dashboard_id: v })}
          options={(dashboards.data ?? []).filter((d) => d.is_published || d.id === task.dashboard_id)
            .map((d) => ({ value: d.id, label: d.is_published ? d.name : `${d.name} (unpublished)` }))} />
      )}
      {task.type === "run_job" && (
        <Picker label="Job to run" value={task.run_job_id ?? ""} onChange={(v) => onPatch({ run_job_id: v })}
          options={(jobs.data ?? []).filter((j) => j.id !== job.id).map((j) => ({ value: j.id, label: j.name }))} />
      )}
      {task.type === "pipeline" && (
        <Picker label="Pipeline to update" value={task.pipeline_id ?? ""} onChange={(v) => onPatch({ pipeline_id: v })}
          options={(pipelines.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
      )}
      {task.type === "condition" && (
        <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
          <Field label="Left"><Input className="mono" value={task.condition?.left ?? ""} onChange={(e) => onPatch({ condition: { ...cond(task), left: e.target.value } })} placeholder="{{tasks.score.values.auc}}" /></Field>
          <Field label="Operator" className="w-20">
            <Select value={task.condition?.op ?? "=="} onChange={(v) => onPatch({ condition: { ...cond(task), op: v as never } })}
              options={["==", "!=", ">", ">=", "<", "<="].map((o) => ({ value: o, label: o }))} />
          </Field>
          <Field label="Right"><Input className="mono" value={task.condition?.right ?? ""} onChange={(e) => onPatch({ condition: { ...cond(task), right: e.target.value } })} placeholder="0.9" /></Field>
          <span className="col-span-3" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            Downstream tasks depending on the <b>true</b> / <b>false</b> branch run only when the condition takes that branch; the other branch is marked <i>Excluded</i>.
          </span>
        </div>
      )}
      {task.type === "for_each" && (
        <div className="flex flex-col gap-3">
          <div className="flex gap-2">
            <Field label="Inputs (JSON array, or a {{...}} reference)" className="flex-1">
              <Textarea className="mono" rows={2} value={task.for_each?.inputs ?? "[]"}
                onChange={(e) => onPatch({ for_each: { ...forEach(task), inputs: e.target.value } })}
                placeholder='["US","DE","FR"] or {{tasks.list.values.countries}}' />
            </Field>
            <Field label="Concurrency" className="w-28">
              <Input type="number" min={1} max={8} value={task.for_each?.concurrency ?? 1}
                onChange={(e) => onPatch({ for_each: { ...forEach(task), concurrency: Number(e.target.value) } })} />
            </Field>
          </div>
          <div className="rounded-[6px] p-3" style={{ border: "1px dashed var(--border-strong)" }}>
            <div className="mb-2 font-medium" style={{ fontSize: 12 }}>Nested task — each iteration sees <span className="mono">{`{{input}}`}</span></div>
            <div className="flex gap-2">
              <Field label="Type" className="w-48">
                <Select value={inner.type} onChange={(v) => onPatch({ inner_task: { ...inner, type: v as TaskType } })}
                  options={TASK_TYPES.filter((t) => !["for_each", "condition", "run_job", "pipeline"].includes(t.value))} />
              </Field>
            </div>
            {inner.type === "sql" && (
              <Textarea className="mono mt-2" rows={5} value={inner.sql}
                onChange={(e) => onPatch({ inner_task: { ...inner, sql: e.target.value } })}
                placeholder="INSERT INTO staging.by_country SELECT * FROM raw WHERE country = '{{input}}'" />
            )}
            {inner.type === "notebook" && (
              <Picker label="Notebook" value={inner.notebook_id ?? ""} onChange={(v) => onPatch({ inner_task: { ...inner, notebook_id: v } })}
                options={(notebooks.data ?? []).map((n) => ({ value: n.id, label: n.name }))} />
            )}
            {inner.type === "saved_query" && (
              <Picker label="Saved query" value={inner.query_id ?? ""} onChange={(v) => onPatch({ inner_task: { ...inner, query_id: v } })}
                options={(savedQueries.data ?? []).map((q) => ({ value: q.id, label: q.name }))} />
            )}
          </div>
        </div>
      )}

      {/* dependencies */}
      {upstream.length > 0 && (
        <div className="mt-4">
          <div className="mb-1.5 font-medium" style={{ fontSize: 13 }}>Depends on</div>
          <div className="flex flex-col gap-1.5">
            {upstream.map((u) => {
              const dep = task.depends_on.find((d) => d.key === u.key);
              const isCond = u.type === "condition";
              return (
                <div key={u.key} className="flex items-center gap-2" style={{ fontSize: 12 }}>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={!!dep} onChange={(e) => setDep(u.key, e.target.checked ? (isCond ? "true" : "success") : null)} />
                    <span className="mono">{u.name ?? u.key}</span>
                  </label>
                  {dep && (
                    <Select
                      className="w-40"
                      value={dep.outcome}
                      onChange={(v) => setDep(u.key, v as never)}
                      ariaLabel="Dependency outcome"
                      options={
                        isCond
                          ? [{ value: "true", label: "true branch" }, { value: "false", label: "false branch" }]
                          : [
                              { value: "success", label: "on success" },
                              { value: "failed", label: "on failure" },
                              { value: "done", label: "when done" },
                            ]
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
          <Field label="Run this task if" className="mt-2 max-w-xs">
            <Select value={task.run_if} onChange={(v) => onPatch({ run_if: v as RunIf })} options={RUN_IF} />
          </Field>
        </div>
      )}

      {/* retries + timeout + params */}
      {task.type !== "condition" && (
        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="Max retries"><Input type="number" min={0} value={task.retry.max_retries}
            onChange={(e) => onPatch({ retry: { ...task.retry, max_retries: Number(e.target.value) } })} /></Field>
          <Field label="Retry interval (ms)"><Input type="number" min={0} step={1000} value={task.retry.min_retry_interval_millis}
            onChange={(e) => onPatch({ retry: { ...task.retry, min_retry_interval_millis: Number(e.target.value) } })} /></Field>
          <Field label="Timeout (s, 0 = none)"><Input type="number" min={0} value={task.timeout_seconds}
            onChange={(e) => onPatch({ timeout_seconds: Number(e.target.value) })} /></Field>
          <label className="flex items-end gap-2 pb-2" style={{ fontSize: 12 }}>
            <input type="checkbox" checked={task.retry.retry_on_timeout}
              onChange={(e) => onPatch({ retry: { ...task.retry, retry_on_timeout: e.target.checked } })} />
            Retry on timeout
          </label>
        </div>
      )}

      <div className="mt-4">
        <div className="mb-1.5 flex items-center gap-2">
          <span className="font-medium" style={{ fontSize: 13 }}>Task parameters</span>
          <IconButton title="Add parameter" onClick={() => onPatch({ parameters: { ...task.parameters, [`param_${paramRows.length + 1}`]: "" } })}>
            <Plus size={13} />
          </IconButton>
        </div>
        {task.type === "notebook" && (
          <p className="mb-2" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            Use <code>{'dbutils.widgets.get("name")'}</code> in Python or <code>:name</code> in SQL cells. Job parameters take precedence over task parameters.
          </p>
        )}
        {paramRows.map(([k, v]) => (
          <div key={k} className="mb-1.5 flex items-center gap-2">
            <Input className="mono w-48" defaultValue={k} onBlur={(e) => {
              const nk = e.target.value.trim();
              if (!nk || nk === k) return;
              const next = { ...task.parameters };
              delete next[k];
              next[nk] = v;
              onPatch({ parameters: next });
            }} />
            <Input className="mono flex-1" value={v} onChange={(e) => onPatch({ parameters: { ...task.parameters, [k]: e.target.value } })}
              placeholder="{{input}} or a literal" />
            <IconButton title="Remove" onClick={() => {
              const next = { ...task.parameters };
              delete next[k];
              onPatch({ parameters: next });
            }}><Trash2 size={13} /></IconButton>
          </div>
        ))}
      </div>

      <label className="mt-4 flex items-center gap-2" style={{ fontSize: 13 }}>
        <input type="checkbox" checked={task.disabled} onChange={(e) => onPatch({ disabled: e.target.checked })} />
        Disable this task (skipped, and treated as absent by dependents)
      </label>
    </div>
  );
}

const cond = (t: JobTask) => t.condition ?? { left: "", op: "==" as const, right: "" };
const forEach = (t: JobTask) => t.for_each ?? { inputs: "[]", concurrency: 1 };

function Picker({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <Field label={label} className="max-w-md">
      <Select value={value} onChange={onChange} options={[{ value: "", label: `Select a ${label.toLowerCase()}…` }, ...options]} />
    </Field>
  );
}

/* --------------------------------------------------------------- runs tab */

function RunsTab({
  jobId,
  runs,
  onRunNow,
}: {
  jobId: string;
  runs: ReturnType<typeof useAsync<JobRun[]>>;
  onRunNow: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const matrix = useAsync(() => api.jobs.matrix(jobId, 30), [jobId]);
  const rows = runs.data ?? [];
  const active = rows.filter((r) => ["running", "pending"].includes(outcomeOf(r.status)));
  const [now, setNow] = useState(() => Date.now());
  useInterval(() => {
    if (active.length > 0 || (matrix.data?.runs ?? []).some((r) => outcomeOf(r.status) === "running")) {
      matrix.reload();
      setNow(Date.now());
    }
  }, 3000);
  const latestSuccess = rows.find((r) => outcomeOf(r.status) === "success");

  const cancel = async (ids: string[]) => {
    try {
      await Promise.all(ids.map((rid) => api.jobs.cancelRun(rid)));
      toast(ids.length === 1 ? "Run cancelled" : `${ids.length} runs cancelled`, "info");
      runs.reload();
      matrix.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not cancel", "danger");
    }
  };
  const repair = async (rid: string) => {
    try {
      const run = await api.jobs.repair(rid);
      toast(`Repair of run #${run.run_number} started`, "info");
      router.push(`/job-runs/${run.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not repair the run", "danger");
    }
  };

  if (runs.loading && !runs.data) return <Skeleton style={{ height: 260 }} />;
  if (runs.error) return <ErrorBanner message={runs.error} onRetry={runs.reload} />;
  if (rows.length === 0)
    return (
      <EmptyState
        title="No runs yet"
        description="Runs appear here once the job is triggered by its schedule or by Run now."
        action={
          <Button variant="primary" onClick={onRunNow}>
            Run now
          </Button>
        }
      />
    );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold" style={{ fontSize: 18 }}>Runs</h2>
        <IconButton title="Refresh" onClick={() => { runs.reload(); matrix.reload(); }}>
          <RefreshCw size={14} />
        </IconButton>
      </div>

      {matrix.data && <RunsChart data={matrix.data} now={now} />}

      <div className="flex items-center justify-between">
        {latestSuccess ? (
          <Link href={`/job-runs/${latestSuccess.id}`} style={{ fontSize: 13 }}>
            Go to the latest successful run
          </Link>
        ) : (
          <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>No successful run yet</span>
        )}
        <Dropdown
          trigger={
            <Button disabled={active.length === 0}>
              Cancel runs <ChevronDown size={13} />
            </Button>
          }
          items={[{ label: `Cancel all active runs (${active.length})`, danger: true, onClick: () => cancel(active.map((r) => r.id)) }]}
        />
      </div>

      <DataTable
        dense
        rows={rows}
        keyOf={(row) => row.id}
        onRowClick={(row) => router.push(`/job-runs/${row.id}`)}
        columns={[
          {
            key: "start",
            header: "Start time",
            width: 190,
            render: (row) => (
              <Link href={`/job-runs/${row.id}`} className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                {formatStart(row.started_at)}
              </Link>
            ),
          },
          {
            key: "id",
            header: "Run ID",
            width: 130,
            render: (row) => (
              <span className="mono block truncate" title={row.id} style={{ fontSize: 12, maxWidth: 120 }}>
                {row.id}
              </span>
            ),
          },
          { key: "launched", header: "Launched", width: 130, render: (row) => launchedLabel(row.trigger) },
          { key: "duration", header: "Duration", align: "right", width: 90, render: (row) => formatDuration(row.duration_ms) },
          { key: "status", header: "Status", width: 130, render: (row) => <RunStatusText status={row.status} /> },
          { key: "error", header: "Error code", width: 170, render: (row) => <span className="block truncate" title={row.error ?? ""}>{errorCode(row.error, row.status)}</span> },
          {
            key: "params",
            header: "Run parameters",
            render: (row) => {
              const p = Object.entries(row.trigger_params ?? {});
              return p.length ? (
                <span className="mono block truncate" style={{ fontSize: 12 }} title={p.map(([k, v]) => `${k}: ${v}`).join(", ")}>
                  {p.map(([k, v]) => `${k}: ${v}`).join(", ")}
                </span>
              ) : null;
            },
          },
          {
            key: "actions",
            header: "",
            width: 64,
            align: "right",
            render: (row) => {
              const o = outcomeOf(row.status);
              const live = o === "running" || o === "pending";
              return (
                <span className="inline-flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                  {live && (
                    <IconButton title="Cancel run" onClick={() => cancel([row.id])}>
                      <Square size={11} fill="currentColor" />
                    </IconButton>
                  )}
                  <Dropdown
                    trigger={
                      <IconButton title="Run actions">
                        <MoreVertical size={14} />
                      </IconButton>
                    }
                    items={[
                      { label: "View run", onClick: () => router.push(`/job-runs/${row.id}`) },
                      { label: "Repair run", onClick: () => repair(row.id), disabled: o !== "failed" && o !== "canceled" },
                      { label: "Cancel run", onClick: () => cancel([row.id]), disabled: !live, danger: true },
                    ]}
                  />
                </span>
              );
            },
          },
        ]}
      />
    </div>
  );
}

const BAR_W = 18;
const BAR_GAP = 6;
const CHART_H = 110;

/** Bars for run duration and one row of squares per task, oldest run left. */
function RunsChart({ data, now }: { data: JobMatrix; now: number }) {
  const router = useRouter();
  const runs = [...data.runs].reverse();
  const durationOf = (r: JobMatrix["runs"][number]) =>
    r.duration_ms ?? (outcomeOf(r.status) === "running" ? now - new Date(r.started_at).getTime() : 0);
  const max = Math.max(1, ...runs.map(durationOf));
  const colour = (status: string | undefined) => {
    const o = outcomeOf(status);
    return o === "success"
      ? "var(--chart-success, #3b8a3e)"
      : o === "failed"
        ? "var(--text-danger)"
        : o === "running"
          ? "var(--link)"
          : "var(--border-strong)";
  };
  const labelW = 120;
  const dates = runs.map((r) => new Date(r.started_at).toLocaleDateString(undefined, { month: "short", day: "2-digit" }));
  const step = Math.max(1, Math.ceil(runs.length / 6));

  return (
    <div className="overflow-x-auto" style={{ fontSize: 12 }}>
      <div style={{ minWidth: labelW + runs.length * (BAR_W + BAR_GAP) + 20 }}>
        <div className="flex">
          <div className="flex shrink-0 flex-col justify-between pr-2 text-right" style={{ width: labelW, height: CHART_H, color: "var(--text-secondary)" }}>
            <span>{formatDuration(max)}</span>
            <span>{formatDuration(max / 2)}</span>
            <span>0s</span>
          </div>
          <div className="relative flex items-end" style={{ height: CHART_H, gap: BAR_GAP, borderLeft: "1px solid var(--border)", borderBottom: "1px solid var(--border)", paddingLeft: BAR_GAP }}>
            <div className="pointer-events-none absolute left-0 right-0" style={{ top: CHART_H / 2, borderTop: "1px dashed var(--border)" }} />
            {runs.map((r) => (
              <button
                key={r.id}
                type="button"
                title={`Run #${r.run_number} · ${outcomeOf(r.status)} · ${formatDuration(durationOf(r))}\n${formatStart(r.started_at)}`}
                onClick={() => router.push(`/job-runs/${r.id}`)}
                className="relative rounded-[3px]"
                style={{
                  width: BAR_W,
                  height: Math.max(4, (durationOf(r) / max) * (CHART_H - 8)),
                  background: colour(r.status),
                  opacity: outcomeOf(r.status) === "running" ? 0.55 : 1,
                }}
              />
            ))}
          </div>
        </div>
        <div className="flex" style={{ color: "var(--text-secondary)" }}>
          <div style={{ width: labelW }} />
          <div className="flex" style={{ gap: BAR_GAP, paddingLeft: BAR_GAP + 1 }}>
            {runs.map((r, i) => (
              <span key={r.id} className="whitespace-nowrap" style={{ width: BAR_W, overflow: "visible", fontSize: 11 }}>
                {i % step === 0 ? dates[i] : ""}
              </span>
            ))}
          </div>
        </div>
        <div className="mt-2" style={{ borderTop: "1px solid var(--border)" }}>
          {data.tasks.map((t) => (
            <div key={t.key} className="flex items-center" style={{ height: 24, borderBottom: "1px solid var(--border)" }}>
              <span className="mono shrink-0 truncate pr-2" style={{ width: labelW }} title={t.name}>
                {t.name}
              </span>
              <div className="flex" style={{ gap: BAR_GAP, paddingLeft: BAR_GAP + 1 }}>
                {runs.map((r) => {
                  const cell = r.cells[t.key];
                  return (
                    <button
                      key={r.id}
                      type="button"
                      title={cell ? `${t.name} · ${cell.status.toLowerCase()} · ${formatDuration(cell.duration_ms)}` : `${t.name} · did not run`}
                      onClick={() => router.push(`/job-runs/${r.id}`)}
                      className="rounded-[3px]"
                      style={{ width: BAR_W, height: 16, background: cell ? colour(cell.status) : "var(--bg-tertiary)", opacity: cell && outcomeOf(cell.status) === "running" ? 0.55 : 1 }}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- panel dialogs */

interface DialogProps {
  job: Job;
  saving: boolean;
  onClose: () => void;
  onSave: (patch: Partial<Job>) => void;
}

function DialogFooter({ onClose, onSave, saving, disabled }: { onClose: () => void; onSave: () => void; saving: boolean; disabled?: boolean }) {
  return (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={onSave} loading={saving} disabled={disabled}>
        Save
      </Button>
    </>
  );
}

function TextDialog({
  title,
  label,
  hint,
  initial,
  multiline,
  saving,
  onClose,
  onSave,
}: {
  title: string;
  label: string;
  hint?: string;
  initial: string;
  multiline?: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Modal open onClose={onClose} title={title} width={520} footer={<DialogFooter onClose={onClose} saving={saving} onSave={() => onSave(value.trim())} />}>
      <Field label={label} hint={hint}>
        {multiline ? (
          <Textarea rows={4} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        ) : (
          <Input value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        )}
      </Field>
    </Modal>
  );
}

/** "Schedules & Triggers": trigger type plus its settings. */
function TriggerDialog({ job, saving, onClose, onSave }: DialogProps) {
  const [schedule, setScheduleState] = useState<Schedule | null>(job.schedule ?? (job.continuous ? null : { kind: "cron", cron: "0 3 * * *", tz: "UTC" }));
  const [continuous, setContinuous] = useState(job.continuous);
  const [paused, setPaused] = useState(job.schedule || job.continuous ? job.paused : false);
  const kind = continuous ? "continuous" : schedule?.kind ?? "cron";
  const s = schedule;
  const setSchedule = (next: Schedule) => {
    setContinuous(false);
    setScheduleState(next);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Schedules & Triggers"
      width={560}
      footer={<DialogFooter onClose={onClose} saving={saving} onSave={() => onSave({ schedule: continuous ? null : schedule, continuous, paused })} />}
    >
      <div className="flex flex-col gap-3">
        <Field label="Trigger type">
          <Select
            value={kind}
            onChange={(v) => {
              if (v === "continuous") {
                setContinuous(true);
                setScheduleState(null);
              } else if (v === "interval") setSchedule({ kind: "interval", every: 15, unit: "minutes" });
              else if (v === "daily") setSchedule({ kind: "daily", at: "03:00" });
              else setSchedule({ kind: "cron", cron: "0 * * * *", tz: "UTC" });
            }}
            options={[
              { value: "cron", label: "Scheduled (cron)" },
              { value: "interval", label: "Periodic" },
              { value: "daily", label: "Daily" },
              { value: "continuous", label: "Continuous" },
            ]}
          />
        </Field>

        {s?.kind === "interval" && (
          <div className="flex gap-2">
            <Field label="Every" className="w-28">
              <Input type="number" min={1} value={s.every ?? 15} onChange={(e) => setSchedule({ ...s, every: Number(e.target.value) })} />
            </Field>
            <Field label="Unit" className="w-40">
              <Select value={s.unit ?? "minutes"} onChange={(v) => setSchedule({ ...s, unit: v as "minutes" | "hours" })}
                options={[{ value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }]} />
            </Field>
          </div>
        )}

        {s?.kind === "daily" && (
          <Field label="Time (UTC)" className="w-40">
            <Input type="time" value={s.at ?? "03:00"} onChange={(e) => setSchedule({ ...s, at: e.target.value })} />
          </Field>
        )}

        {s?.kind === "cron" && (
          <>
            <Field label="Quick presets">
              <Select value={s.cron ?? ""} onChange={(v) => setSchedule({ ...s, cron: v })}
                options={[{ value: s.cron ?? "", label: "Custom…" }, ...CRON_PRESETS.map((p) => ({ value: p.value, label: p.label }))]} />
            </Field>
            <div className="flex gap-2">
              <Field label="Cron syntax (min hour dom month dow)" className="flex-1">
                <Input className="mono" value={s.cron ?? ""} onChange={(e) => setSchedule({ ...s, cron: e.target.value })} placeholder="0 3 * * 1-5" />
              </Field>
              <Field label="Timezone" className="w-44">
                <Input value={s.tz ?? "UTC"} onChange={(e) => setSchedule({ ...s, tz: e.target.value })} placeholder="Europe/Berlin" />
              </Field>
            </div>
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{scheduleLabel(s)}</span>
          </>
        )}

        {continuous && (
          <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            A new run starts as soon as the previous one finishes, so one run is always active.
          </p>
        )}

        <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
          <Switch label="Trigger status" checked={!paused} onChange={(v) => setPaused(!v)} />
          Trigger status: {paused ? "Paused" : "Active"}
        </label>
      </div>
    </Modal>
  );
}

function ParametersDialog({ job, saving, onClose, onSave }: DialogProps) {
  const [params, setParams] = useState(job.parameters);
  const names = params.map((p) => p.name.trim());
  const invalid = names.some((n) => !/^[A-Za-z_][\w.-]*$/.test(n)) || new Set(names).size !== names.length;
  return (
    <Modal
      open
      onClose={onClose}
      title="Job parameters"
      width={620}
      footer={<DialogFooter onClose={onClose} saving={saving} disabled={invalid} onSave={() => onSave({ parameters: params.map((p) => ({ ...p, name: p.name.trim() })) })} />}
    >
      <p className="mb-3" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
        Every task can read job parameters as <span className="mono">{`{{job.parameters.<name>}}`}</span>. Run now with different
        parameters overrides the defaults for one run.
      </p>
      {params.length > 0 && (
        <div className="mb-1 flex gap-2" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          <span className="w-56">Key</span>
          <span className="flex-1">Default value</span>
        </div>
      )}
      {params.map((p, i) => (
        <div key={i} className="mb-2 flex items-center gap-2">
          <Input className="mono w-56" value={p.name} onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="key" aria-label="Parameter key" />
          <Input className="flex-1" value={p.default} onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, default: e.target.value } : x)))} placeholder="value" aria-label="Parameter default value" />
          <IconButton title="Remove parameter" onClick={() => setParams(params.filter((_, j) => j !== i))}>
            <Trash2 size={13} />
          </IconButton>
        </div>
      ))}
      <Button size="sm" icon={<Plus size={13} />} onClick={() => setParams([...params, { name: `param_${params.length + 1}`, default: "" }])}>
        Add
      </Button>
      {invalid && (
        <p className="mt-2" style={{ fontSize: 12, color: "var(--text-danger)" }}>
          Keys must be unique and start with a letter or underscore.
        </p>
      )}
    </Modal>
  );
}

function NotificationsDialog({ job, saving, onClose, onSave }: DialogProps) {
  const toast = useToast();
  const [settings, setSettings] = useState(job.notifications);
  const log = useAsync(() => api.jobs.notificationLog(job.id, 20), [job.id]);

  const renderList = (label: string, field: "on_start" | "on_success" | "on_failure" | "on_duration_warning") => {
    const urls = settings[field] ?? [];
    return (
      <Field label={label}>
        {urls.map((u, i) => (
          <div key={i} className="mb-1.5 flex gap-2">
            <Input className="mono flex-1" value={u} onChange={(e) => setSettings({ ...settings, [field]: urls.map((x, j) => (j === i ? e.target.value : x)) })} placeholder="https://hooks.example.com/…" />
            <IconButton title="Send a test notification" onClick={async () => {
              try {
                await api.jobs.testWebhook(job.id, u);
                toast("Test notification queued", "info");
                setTimeout(() => log.reload(), 800);
              } catch (err) {
                toast(err instanceof Error ? err.message : "Test failed", "danger");
              }
            }} disabled={!u.trim()}>
              <Send size={13} />
            </IconButton>
            <IconButton title="Remove" onClick={() => setSettings({ ...settings, [field]: urls.filter((_, j) => j !== i) })}>
              <Trash2 size={13} />
            </IconButton>
          </div>
        ))}
        <div>
          <Button size="sm" icon={<Plus size={13} />} onClick={() => setSettings({ ...settings, [field]: [...urls, ""] })}>
            Add webhook
          </Button>
        </div>
      </Field>
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Job notifications"
      width={680}
      footer={
        <DialogFooter
          onClose={onClose}
          saving={saving}
          onSave={() =>
            onSave({
              notifications: {
                ...settings,
                on_start: settings.on_start.filter((u) => u.trim()),
                on_success: settings.on_success.filter((u) => u.trim()),
                on_failure: settings.on_failure.filter((u) => u.trim()),
                on_duration_warning: settings.on_duration_warning.filter((u) => u.trim()),
              },
            })
          }
        />
      }
    >
      <div className="flex flex-col gap-3">
        {renderList("Start", "on_start")}
        {renderList("Success", "on_success")}
        {renderList("Failure", "on_failure")}
        {renderList("Duration warning", "on_duration_warning")}
        <Field label="Duration warning threshold (seconds, 0 = off)" className="w-72">
          <Input type="number" min={0} value={settings.min_duration_warning_seconds}
            onChange={(e) => setSettings({ ...settings, min_duration_warning_seconds: Number(e.target.value) })} />
        </Field>
        <div>
          <div className="mb-1 font-medium" style={{ fontSize: 13 }}>Recent deliveries</div>
          <div className="max-h-48 overflow-auto rounded-[4px]" style={{ border: "1px solid var(--border)" }}>
            {log.data && (
              <DataTable
                dense
                rows={log.data}
                keyOf={(r) => r.id}
                emptyMessage="No notifications sent yet."
                columns={[
                  { key: "when", header: "When", width: 150, render: (r) => <span style={{ color: "var(--text-secondary)" }}>{formatDateTime(r.created_at)}</span> },
                  { key: "event", header: "Event", width: 130, render: (r) => r.event },
                  { key: "status", header: "Status", width: 90, render: (r) => <StatusBadge status={r.status} /> },
                  { key: "detail", header: "Detail", render: (r) => <span className="block truncate" title={`${r.url} ${r.detail ?? ""}`} style={{ fontSize: 12, color: "var(--text-secondary)" }}>{r.detail || r.url}</span> },
                ]}
              />
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function AdvancedDialog({ job, saving, onClose, onSave }: DialogProps) {
  const [max, setMax] = useState(job.max_concurrent_runs);
  const [timeout, setTimeoutValue] = useState(job.timeout_seconds);
  const [queue, setQueue] = useState(job.queue_enabled);
  return (
    <Modal
      open
      onClose={onClose}
      title="Advanced settings"
      width={520}
      footer={
        <DialogFooter
          onClose={onClose}
          saving={saving}
          disabled={max < 1 || timeout < 0}
          onSave={() => onSave({ max_concurrent_runs: max, timeout_seconds: timeout, queue_enabled: queue })}
        />
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Maximum concurrent runs" hint="Runs beyond this limit are queued or skipped.">
          <Input type="number" min={1} value={max} onChange={(e) => setMax(Number(e.target.value))} />
        </Field>
        <Field label="Timeout (seconds, 0 = none)" hint="A run that takes longer is cancelled.">
          <Input type="number" min={0} value={timeout} onChange={(e) => setTimeoutValue(Number(e.target.value))} />
        </Field>
        <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
          <Switch label="Queue" checked={queue} onChange={setQueue} />
          Queue runs that exceed the concurrency limit
        </label>
      </div>
    </Modal>
  );
}
