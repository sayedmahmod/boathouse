"use client";

import {
  AlertTriangle, ChevronDown, ChevronUp, Database, Eye, FileCode2, Folder, MoreVertical, Pencil, Play, Plus, RefreshCw,
  Settings, Square, Table2, Trash2, Waypoints, X, XCircle,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import React, { useMemo, useState } from "react";

import { Dag } from "@/components/Dag";
import { RunStatusIcon, RunStatusText, formatStart, launchedLabel, outcomeOf } from "@/components/jobs/JobsPipelinesHeader";
import { ResultGrid } from "@/components/sql/ResultGrid";
import { SqlEditor, useCompletionData } from "@/components/sql/SqlEditor";
import {
  Badge, Button, DataTable, Dropdown, ErrorBanner, Field, IconButton, Input, Modal, Select, Skeleton, Switch, Textarea,
  useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { NODE_H, NODE_W } from "@/lib/dag";
import { formatDuration, formatNumber, formatRelative } from "@/lib/format";
import { CRON_PRESETS, scheduleLabel } from "@/lib/schedule";
import type { Expectation, Pipeline, PipelineDataset, PipelineGraphNode, Schedule } from "@/lib/types";
import { useAsync, useInterval } from "@/lib/useAsync";

const DATASET_TYPES = [
  { value: "materialized_view", label: "Materialized view" },
  { value: "streaming_table", label: "Streaming table" },
  { value: "view", label: "View" },
];
const typeLabel = (t: string) => DATASET_TYPES.find((x) => x.value === t)?.label ?? t;

function blankDataset(name: string): PipelineDataset {
  return { name, type: "materialized_view", comment: "", sql: "", partition_cols: [], incremental_key: "", expectations: [] };
}

type BottomTab = "tables" | "graph" | "updates" | "issues";

export default function PipelineDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const completion = useCompletionData();

  const pipeline = useAsync(() => api.pipelines.get(id), [id]);
  const graph = useAsync(() => api.pipelines.graph(id), [id]);
  const updates = useAsync(() => api.pipelines.updates(id, 40), [id]);

  const [draft, setDraft] = useState<Pipeline | null>(null);
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [bottom, setBottom] = useState<BottomTab>("tables");
  const [bottomOpen, setBottomOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [dialog, setDialog] = useState<"settings" | "schedule" | "delete" | null>(null);
  const [issues, setIssues] = useState<string[] | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const [syncedPipeline, setSyncedPipeline] = useState<Pipeline | null>(null);
  if (pipeline.data && pipeline.data !== syncedPipeline) {
    const first = syncedPipeline === null;
    setSyncedPipeline(pipeline.data);
    setDraft(structuredClone(pipeline.data));
    if (first && pipeline.data.datasets[0]) {
      setOpenFiles([pipeline.data.datasets[0].name]);
      setActiveFile(pipeline.data.datasets[0].name);
    }
  }

  const activeUpdate = (updates.data ?? []).find((u) => ["running", "pending"].includes(outcomeOf(u.status)));
  useInterval(() => {
    if (activeUpdate) {
      updates.reload();
      graph.reload();
    }
  }, 2500);

  const dirty = useMemo(
    () => Boolean(draft && pipeline.data && JSON.stringify(draft) !== JSON.stringify(pipeline.data)),
    [draft, pipeline.data],
  );

  const save = async (override?: Pipeline): Promise<boolean> => {
    const next = override ?? draft;
    if (!next) return false;
    setSaving(true);
    try {
      await api.pipelines.update(id, {
        name: next.name,
        description: next.description,
        target_catalog: next.target_catalog,
        target_schema: next.target_schema,
        datasets: next.datasets,
        configuration: next.configuration,
        development: next.development,
        continuous: next.continuous,
        schedule: next.schedule ?? null,
        paused: next.paused,
        notifications: next.notifications,
        tags: next.tags,
      });
      toast("Pipeline saved", "success");
      pipeline.reload();
      graph.reload();
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save", "danger");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const applyAndSave = (patch: Partial<Pipeline>) => {
    if (!draft) return Promise.resolve(false);
    const next = { ...draft, ...patch };
    setDraft(next);
    return save(next);
  };

  const start = async (body: { full_refresh?: boolean; refresh_selection?: string[] } = {}) => {
    if (dirty && !(await save())) return;
    setStarting(true);
    try {
      const update = await api.pipelines.start(id, body);
      toast(`Update #${update.update_number} started`, "info");
      updates.reload();
      graph.reload();
      setBottom("tables");
      setBottomOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not start", "danger");
    } finally {
      setStarting(false);
    }
  };

  const dryRun = async () => {
    if (dirty && !(await save())) return;
    try {
      const res = await api.pipelines.validate(id);
      setIssues(res.errors);
      setBottom("issues");
      setBottomOpen(true);
      toast(res.errors.length ? `Dry run found ${res.errors.length} issue${res.errors.length === 1 ? "" : "s"}` : "Dry run passed", res.errors.length ? "danger" : "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Dry run failed", "danger");
    }
  };

  const stop = async () => {
    if (!activeUpdate) return;
    try {
      await api.pipelines.stopUpdate(activeUpdate.id);
      toast("Stopping update…", "info");
      updates.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not stop", "danger");
    }
  };

  const remove = async () => {
    try {
      await api.pipelines.remove(id);
      toast("Pipeline deleted", "success");
      router.push("/jobs?type=pipeline");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete", "danger");
    }
  };

  const patchDataset = (name: string, patch: Partial<PipelineDataset>) =>
    setDraft((p) => (p ? { ...p, datasets: p.datasets.map((d) => (d.name === name ? { ...d, ...patch } : d)) } : p));

  const openFile = (name: string) => {
    setOpenFiles((prev) => (prev.includes(name) ? prev : [...prev, name]));
    setActiveFile(name);
  };
  const closeFile = (name: string) => {
    setOpenFiles((prev) => {
      const next = prev.filter((n) => n !== name);
      if (activeFile === name) setActiveFile(next[next.length - 1] ?? null);
      return next;
    });
  };
  const addDataset = () => {
    if (!draft) return;
    let n = draft.datasets.length + 1;
    while (draft.datasets.some((d) => d.name === `dataset_${n}`)) n++;
    const name = `dataset_${n}`;
    setDraft({ ...draft, datasets: [...draft.datasets, blankDataset(name)] });
    openFile(name);
  };
  const removeDataset = (name: string) => {
    if (!draft) return;
    setDraft({ ...draft, datasets: draft.datasets.filter((d) => d.name !== name) });
    closeFile(name);
  };
  const renameDataset = (oldName: string, newName: string) => {
    const clean = newName.trim().replace(/[^\w]/g, "_");
    if (!draft || !clean || clean === oldName || draft.datasets.some((d) => d.name === clean)) return;
    setDraft({ ...draft, datasets: draft.datasets.map((d) => (d.name === oldName ? { ...d, name: clean } : d)) });
    setOpenFiles((prev) => prev.map((n) => (n === oldName ? clean : n)));
    if (activeFile === oldName) setActiveFile(clean);
  };

  const active = draft?.datasets.find((d) => d.name === activeFile) ?? null;
  const nodes = graph.data?.nodes ?? [];
  const nodeOf = (name: string) => nodes.find((n) => n.name === name);
  const lastUpdate = updates.data?.[0];
  const failedCount = lastUpdate ? lastUpdate.datasets.filter((d) => outcomeOf(d.status) === "failed").length : 0;
  const warnCount = nodes.filter((n) => n.quality && n.quality.failed > 0).length;
  const issueCount = (issues?.length ?? 0) + failedCount;

  if (pipeline.error) return <div className="p-6"><ErrorBanner message={pipeline.error} onRetry={pipeline.reload} /></div>;
  if (!draft) return <div className="p-6"><Skeleton style={{ height: 320 }} /></div>;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header */}
      <div className="flex shrink-0 items-center gap-2 px-4 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
        <Link href="/jobs?type=pipeline" title="Jobs & Pipelines" className="inline-flex h-7 w-7 items-center justify-center rounded-[4px]" style={{ background: "var(--bg-secondary)", color: "var(--text-secondary)" }}>
          <Waypoints size={15} />
        </Link>
        <PipelineName value={draft.name} onSave={(name) => applyAndSave({ name })} />
        {dirty && <Badge tone="warning">Unsaved</Badge>}
        <span className="ml-auto flex items-center gap-1.5">
          <span className="mono mr-1 inline-flex items-center gap-1" style={{ fontSize: 12, color: "var(--text-secondary)" }} title="Default catalog and schema">
            <Database size={13} />
            {draft.target_catalog}.{draft.target_schema}
          </span>
          {dirty && (
            <Button onClick={() => save()} loading={saving}>
              Save
            </Button>
          )}
          <Button icon={<Settings size={14} />} onClick={() => setDialog("settings")}>
            Settings
          </Button>
          <Button onClick={() => setDialog("schedule")}>{draft.schedule || draft.continuous ? "Schedule (1)" : "Schedule"}</Button>
          <Dropdown
            trigger={
              <IconButton title="More actions">
                <MoreVertical size={16} />
              </IconButton>
            }
            items={[
              { label: "View updates", onClick: () => { setBottom("updates"); setBottomOpen(true); } },
              { label: "Delete pipeline", icon: <Trash2 size={14} />, danger: true, onClick: () => setDialog("delete") },
            ]}
          />
          <Button onClick={dryRun} disabled={!!activeUpdate}>
            Dry run
          </Button>
          {activeUpdate ? (
            <Button variant="danger" icon={<Square size={13} />} onClick={stop}>
              Stop
            </Button>
          ) : (
            <div className="flex">
              <Button variant="primary" onClick={() => start()} loading={starting} style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}>
                Run pipeline
              </Button>
              <Dropdown
                trigger={
                  <Button
                    variant="primary"
                    aria-label="More run options"
                    title="More run options"
                    style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeft: "1px solid rgba(255,255,255,0.35)", paddingLeft: 6, paddingRight: 6 }}
                  >
                    <ChevronDown size={14} />
                  </Button>
                }
                items={[
                  { label: "Run pipeline", onClick: () => start() },
                  { label: "Run pipeline with full table refresh", onClick: () => start({ full_refresh: true }) },
                ]}
              />
            </div>
          )}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        {/* asset browser */}
        <aside className="flex max-h-44 w-full shrink-0 flex-col overflow-y-auto lg:max-h-none lg:w-60" style={{ borderRight: "1px solid var(--border)", background: "var(--bg-secondary)" }}>
          <div className="m-2 rounded-[6px] p-2.5" style={{ background: "var(--bg-primary)", border: "1px solid var(--border)" }}>
            <div className="flex items-center justify-between" style={{ fontSize: 12, fontWeight: 600 }}>
              Pipeline configuration
              <IconButton title="Settings" onClick={() => setDialog("settings")}>
                <Settings size={13} />
              </IconButton>
            </div>
            <div className="mt-2 flex items-center justify-between" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              <span>Last runs</span>
              {lastUpdate && (
                <Link href={`/pipelines/${id}/updates/${lastUpdate.id}`} className="inline-flex items-center gap-1" style={{ fontSize: 12 }}>
                  <RunStatusIcon status={lastUpdate.status} size={13} />
                  {formatDuration(lastUpdate.duration_ms)}
                </Link>
              )}
            </div>
            <LastRunsBars updates={updates.data ?? []} />
          </div>

          <div className="flex items-center justify-between px-3 pb-1 pt-2" style={{ fontSize: 12, fontWeight: 600 }}>
            <span className="inline-flex items-center gap-1.5">
              <Folder size={14} style={{ color: "var(--text-secondary)" }} />
              transformations
            </span>
            <IconButton title="Add dataset" onClick={addDataset}>
              <Plus size={14} />
            </IconButton>
          </div>
          <div className="flex flex-col pb-3">
            {draft.datasets.map((d) => {
              const on = d.name === activeFile;
              const node = nodeOf(d.name);
              return (
                <div
                  key={d.name}
                  className="group flex items-center gap-1.5 py-1 pl-7 pr-1"
                  style={{ background: on ? "var(--bg-primary)" : undefined, borderLeft: on ? "2px solid var(--action-primary-bg)" : "2px solid transparent", fontSize: 13 }}
                >
                  {renaming === d.name ? (
                    <input
                      autoFocus
                      aria-label="Dataset name"
                      defaultValue={d.name}
                      className="mono min-w-0 flex-1 rounded-[3px] px-1"
                      style={{ fontSize: 12, background: "var(--bg-primary)", border: "1px solid var(--action-primary-bg)", color: "var(--text-primary)" }}
                      onBlur={(e) => {
                        renameDataset(d.name, e.target.value);
                        setRenaming(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                        if (e.key === "Escape") setRenaming(null);
                      }}
                    />
                  ) : (
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => openFile(d.name)}>
                      <FileCode2 size={14} style={{ color: "var(--text-secondary)", flexShrink: 0 }} />
                      <span className="truncate">{d.name}.sql</span>
                      {node?.status && <span className="ml-auto"><RunStatusIcon status={node.status} size={12} /></span>}
                    </button>
                  )}
                  <span className="opacity-0 group-hover:opacity-100">
                    <Dropdown
                      trigger={
                        <IconButton title={`Actions for ${d.name}`}>
                          <MoreVertical size={13} />
                        </IconButton>
                      }
                      items={[
                        { label: "Rename", icon: <Pencil size={13} />, onClick: () => setRenaming(d.name) },
                        { label: "Run file", icon: <Play size={13} />, onClick: () => start({ refresh_selection: [d.name] }), disabled: !!activeUpdate },
                        { label: "Delete", icon: <Trash2 size={13} />, danger: true, onClick: () => removeDataset(d.name) },
                      ]}
                    />
                  </span>
                </div>
              );
            })}
            {draft.datasets.length === 0 && (
              <button type="button" className="mx-3 mt-1 text-left" style={{ fontSize: 12, color: "var(--link)" }} onClick={addDataset}>
                + Add the first transformation
              </button>
            )}
          </div>
        </aside>

        {/* editor + bottom panel */}
        <div className="flex min-h-[26rem] min-w-0 flex-1 flex-col lg:min-h-0">
          <div className="flex shrink-0 items-end overflow-x-auto" style={{ borderBottom: "1px solid var(--border)", background: "var(--bg-secondary)" }}>
            {openFiles.map((name) => {
              const on = name === activeFile;
              return (
                <div
                  key={name}
                  role="tab"
                  aria-selected={on}
                  className="group flex shrink-0 cursor-pointer items-center gap-1.5 px-3 py-1.5"
                  style={{
                    fontSize: 12.5,
                    background: on ? "var(--bg-primary)" : "transparent",
                    borderRight: "1px solid var(--border)",
                    borderTop: on ? "2px solid var(--action-primary-bg)" : "2px solid transparent",
                  }}
                  onClick={() => setActiveFile(name)}
                >
                  <FileCode2 size={13} style={{ color: "var(--text-secondary)" }} />
                  {name}.sql
                  <button
                    type="button"
                    aria-label={`Close ${name}`}
                    className={on ? "opacity-100" : "opacity-0 group-hover:opacity-100"}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeFile(name);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
            <IconButton title="New transformation" className="mx-1 mb-1" onClick={addDataset}>
              <Plus size={14} />
            </IconButton>
          </div>

          {active ? (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <Button size="sm" icon={<Play size={12} />} onClick={() => start({ refresh_selection: [active.name] })} disabled={!!activeUpdate || starting}>
                  Run file
                </Button>
                <Select
                  className="w-44"
                  value={active.type}
                  onChange={(v) => patchDataset(active.name, { type: v as PipelineDataset["type"] })}
                  options={DATASET_TYPES}
                />
                <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {draft.target_catalog}.{draft.target_schema}.{active.name}
                </span>
                <span className="ml-auto" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  Last edit {formatRelative(pipeline.data?.updated_at)}
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                <SqlEditor
                  value={active.sql}
                  onChange={(sql) => patchDataset(active.name, { sql })}
                  onRun={() => start({ refresh_selection: [active.name] })}
                  completion={completion}
                  placeholder="SELECT … FROM unity.silver.orders"
                />
              </div>
              <DatasetProperties key={active.name} d={active} onPatch={(p) => patchDataset(active.name, p)} />
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              Open a transformation from the asset browser, or{" "}
              <button type="button" className="ml-1" style={{ color: "var(--link)" }} onClick={addDataset}>
                create one
              </button>
              .
            </div>
          )}

          {/* bottom panel */}
          <div className="flex shrink-0 flex-col" style={{ borderTop: "1px solid var(--border)", height: bottomOpen ? "clamp(10rem, 33dvh, 20.625rem)" : 36 }}>
            <div className="flex shrink-0 items-center gap-3 overflow-x-auto px-3 whitespace-nowrap" style={{ height: 35, borderBottom: bottomOpen ? "1px solid var(--border)" : undefined }}>
              <IconButton title={bottomOpen ? "Collapse panel" : "Expand panel"} onClick={() => setBottomOpen((open) => !open)}>
                {bottomOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              </IconButton>
              {(
                [
                  ["tables", "Tables", nodes.length],
                  ["graph", "Pipeline graph", null],
                  ["updates", "Updates", updates.data?.length ?? null],
                  ["issues", "Issues", issueCount || null],
                ] as [BottomTab, string, number | null][]
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={bottom === key}
                  onClick={() => {
                    setBottom(key);
                    setBottomOpen(true);
                  }}
                  className="h-full"
                  style={{
                    fontSize: 12.5,
                    fontWeight: bottom === key ? 600 : 500,
                    color: bottom === key ? "var(--text-primary)" : "var(--text-secondary)",
                    borderBottom: bottom === key && bottomOpen ? "2px solid var(--action-primary-bg)" : "2px solid transparent",
                  }}
                >
                  {label}
                  {count != null && <span className="ml-1" style={{ color: "var(--text-secondary)" }}>{count}</span>}
                </button>
              ))}
              <span className="ml-auto flex items-center gap-2" style={{ fontSize: 12 }}>
                <span className="inline-flex items-center gap-1" title="Failed datasets in the last update and dry-run issues">
                  <XCircle size={13} style={{ color: issueCount ? "var(--text-danger)" : "var(--text-secondary)" }} />
                  {issueCount}
                </span>
                <span className="inline-flex items-center gap-1" title="Datasets with failing expectations">
                  <AlertTriangle size={13} style={{ color: warnCount ? "var(--text-warning)" : "var(--text-secondary)" }} />
                  {warnCount}
                </span>
                <IconButton title="Refresh" onClick={() => { graph.reload(); updates.reload(); }}>
                  <RefreshCw size={13} />
                </IconButton>
              </span>
            </div>
            {bottomOpen && (
              <div className="min-h-0 flex-1 overflow-auto">
                {bottom === "tables" && (
                  <TablesPanel
                    nodes={nodes}
                    loading={graph.loading && !graph.data}
                    activeUpdate={activeUpdate ? `#${activeUpdate.update_number}` : null}
                    onOpen={openFile}
                    onPreview={setPreview}
                    onRun={(name) => start({ refresh_selection: [name] })}
                  />
                )}
                {bottom === "graph" && graph.data && (
                  <Dag
                    nodes={graph.data.nodes.map((n) => ({ id: n.name, node: n }))}
                    edges={graph.data.edges}
                    selectedId={activeFile}
                    onSelect={(name) => name && openFile(name)}
                    height={290}
                    nodeBox={() => ({ w: NODE_W, h: NODE_H + 8 })}
                    emptyLabel="Add transformations to see the graph"
                    renderNode={(n, { selected: sel }) => <GraphNode d={n.node} selected={sel} />}
                  />
                )}
                {bottom === "updates" && (
                  <DataTable
                    dense
                    rows={updates.data ?? []}
                    keyOf={(r) => r.id}
                    onRowClick={(r) => router.push(`/pipelines/${id}/updates/${r.id}`)}
                    emptyMessage="No updates yet. Run the pipeline to create one."
                    columns={[
                      { key: "start", header: "Start time", width: 190, render: (r) => <Link href={`/pipelines/${id}/updates/${r.id}`} className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>{formatStart(r.started_at)}</Link> },
                      { key: "n", header: "Update", width: 80, render: (r) => <span className="mono">#{r.update_number}</span> },
                      { key: "status", header: "Status", width: 130, render: (r) => <RunStatusText status={r.status} /> },
                      { key: "cause", header: "Launched", width: 120, render: (r) => launchedLabel(r.cause) },
                      { key: "kind", header: "Refresh", width: 150, render: (r) => (r.full_refresh ? "Full refresh" : r.refresh_selection.length ? `Selection (${r.refresh_selection.length})` : "Incremental") },
                      { key: "duration", header: "Duration", align: "right", width: 90, render: (r) => formatDuration(r.duration_ms) },
                      { key: "error", header: "Error", render: (r) => <span className="block truncate" title={r.error ?? ""} style={{ color: "var(--text-danger)", fontSize: 12 }}>{r.error ?? ""}</span> },
                    ]}
                  />
                )}
                {bottom === "issues" && (
                  <IssuesPanel issues={issues} lastUpdate={lastUpdate} pipelineId={id} />
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {preview && <PreviewDialog pipelineId={id} name={preview} onClose={() => setPreview(null)} />}
      {dialog === "settings" && (
        <SettingsDialog pipeline={pipeline.data ?? draft} saving={saving} onClose={() => setDialog(null)} onSave={async (p) => { if (await applyAndSave(p)) setDialog(null); }} />
      )}
      {dialog === "schedule" && (
        <ScheduleDialog pipeline={pipeline.data ?? draft} saving={saving} onClose={() => setDialog(null)} onSave={async (p) => { if (await applyAndSave(p)) setDialog(null); }} />
      )}
      <Modal
        open={dialog === "delete"}
        onClose={() => setDialog(null)}
        title="Delete pipeline"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="danger" onClick={remove}>Delete</Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <span className="font-medium">{draft.name}</span> and its update history? The tables it created stay in{" "}
          <span className="mono">{draft.target_catalog}.{draft.target_schema}</span>.
        </p>
      </Modal>
    </div>
  );
}

/* --------------------------------------------------------------- parts */

function PipelineName({ value, onSave }: { value: string; onSave: (next: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <input
        autoFocus
        aria-label="Pipeline name"
        onFocus={(e) => e.currentTarget.select()}
        defaultValue={value}
        className="rounded-[4px] px-1 font-semibold"
        style={{ fontSize: 16, background: "var(--bg-primary)", border: "1px solid var(--action-primary-bg)", color: "var(--text-primary)", minWidth: 220 }}
        onBlur={async (e) => {
          const next = e.target.value.trim();
          setEditing(false);
          if (next && next !== value) await onSave(next);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setEditing(false);
        }}
      />
    );
  return (
    <button type="button" title="Rename pipeline" onClick={() => setEditing(true)} className="truncate rounded-[4px] px-1 font-semibold hover:bg-[var(--bg-secondary)]" style={{ fontSize: 16 }}>
      {value}
    </button>
  );
}

/** Small duration bars of the latest updates, oldest left. */
function LastRunsBars({ updates }: { updates: { id: string; status: string; duration_ms?: number }[] }) {
  const last = updates.slice(0, 12).reverse();
  const max = Math.max(1, ...last.map((u) => u.duration_ms ?? 0));
  if (last.length === 0) return <div className="mt-1" style={{ fontSize: 12, color: "var(--text-secondary)" }}>No runs yet</div>;
  return (
    <div className="mt-1.5 flex h-8 items-end gap-[3px]">
      {last.map((u) => {
        const o = outcomeOf(u.status);
        return (
          <span
            key={u.id}
            title={`${o} · ${formatDuration(u.duration_ms)}`}
            style={{
              width: 6,
              height: Math.max(3, ((u.duration_ms ?? 0) / max) * 32),
              borderRadius: 1,
              background: o === "success" ? "var(--text-success)" : o === "failed" ? "var(--text-danger)" : o === "running" ? "var(--link)" : "var(--border-strong)",
            }}
          />
        );
      })}
    </div>
  );
}

function GraphNode({ d, selected }: { d: PipelineGraphNode; selected: boolean }) {
  const q = d.quality;
  return (
    <div
      className="flex h-full w-full flex-col gap-0.5 overflow-hidden rounded-[6px] p-2.5"
      style={{
        background: "var(--bg-primary)",
        border: `1.5px solid ${selected ? "var(--action-primary-bg)" : "var(--border-strong)"}`,
        boxShadow: selected ? "0 0 0 3px var(--action-default-bg-hover)" : "var(--shadow-sm)",
      }}
    >
      <span className="flex items-center justify-between" style={{ fontSize: 10.5, color: "var(--text-secondary)" }}>
        {typeLabel(d.type)}
        {d.duration_ms != null && <span>{formatDuration(d.duration_ms)}</span>}
      </span>
      <span className="flex items-center gap-1.5">
        <Table2 size={13} style={{ color: "var(--text-secondary)" }} />
        <span className="truncate font-semibold" style={{ fontSize: 13 }}>{d.name}</span>
        {d.status && <span className="ml-auto"><RunStatusIcon status={d.status} size={13} /></span>}
      </span>
      <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
        Output records: {d.rows != null ? formatNumber(d.rows) : "–"}
        {d.expectation_count > 0 && (
          <span style={{ color: q && q.failed > 0 ? "var(--text-warning)" : undefined }}>
            {" "}· {d.expectation_count} expectation{d.expectation_count === 1 ? "" : "s"}
          </span>
        )}
      </span>
    </div>
  );
}

function TablesPanel({
  nodes,
  loading,
  activeUpdate,
  onOpen,
  onPreview,
  onRun,
}: {
  nodes: PipelineGraphNode[];
  loading: boolean;
  activeUpdate: string | null;
  onOpen: (name: string) => void;
  onPreview: (name: string) => void;
  onRun: (name: string) => void;
}) {
  if (loading) return <div className="p-3"><Skeleton style={{ height: 120 }} /></div>;
  return (
    <DataTable
      dense
      rows={nodes}
      keyOf={(n) => n.name}
      onRowClick={(n) => onOpen(n.name)}
      emptyMessage="No tables yet. Add a transformation and run the pipeline."
      columns={[
        { key: "status", header: "Status", width: 130, render: (n) => (n.status ? <RunStatusText status={n.status} /> : <span style={{ color: "var(--text-secondary)" }}>Not run</span>) },
        { key: "name", header: "Name", render: (n) => <span className="mono">{n.name}</span> },
        { key: "type", header: "Type", width: 150, render: (n) => typeLabel(n.type) },
        { key: "rows", header: "Output records", width: 130, align: "right", render: (n) => (n.rows != null ? formatNumber(n.rows) : "–") },
        { key: "duration", header: "Duration", width: 90, align: "right", render: (n) => (n.duration_ms != null ? formatDuration(n.duration_ms) : "–") },
        {
          key: "quality",
          header: "Expectations",
          width: 150,
          render: (n) =>
            n.expectation_count === 0 ? (
              <span style={{ color: "var(--text-secondary)" }}>–</span>
            ) : n.quality ? (
              <span style={{ color: n.quality.failed > 0 ? "var(--text-warning)" : "var(--text-success)" }}>
                {formatNumber(n.quality.total - n.quality.failed)}/{formatNumber(n.quality.total)} met
              </span>
            ) : (
              `${n.expectation_count} defined`
            ),
        },
        {
          key: "actions",
          header: "",
          width: 70,
          align: "right",
          render: (n) => (
            <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
              <IconButton title={`Preview ${n.name}`} onClick={() => onPreview(n.name)} disabled={n.rows == null || n.type === "view"}>
                <Eye size={13} />
              </IconButton>
              <IconButton title={`Run ${n.name}`} onClick={() => onRun(n.name)} disabled={!!activeUpdate}>
                <Play size={13} />
              </IconButton>
            </span>
          ),
        },
      ]}
    />
  );
}

function IssuesPanel({
  issues,
  lastUpdate,
  pipelineId,
}: {
  issues: string[] | null;
  lastUpdate?: { id: string; update_number: number; datasets: { name: string; status: string; error?: string | null }[]; error?: string | null };
  pipelineId: string;
}) {
  const failed = lastUpdate ? lastUpdate.datasets.filter((d) => outcomeOf(d.status) === "failed") : [];
  return (
    <div className="flex flex-col gap-2 p-3" style={{ fontSize: 13 }}>
      {issues === null ? (
        <span style={{ color: "var(--text-secondary)" }}>Use Dry run to check every transformation without updating any table.</span>
      ) : issues.length === 0 ? (
        <span style={{ color: "var(--text-success)" }}>Dry run passed: no issues found.</span>
      ) : (
        issues.map((i) => (
          <div key={i} className="flex items-start gap-2">
            <XCircle size={14} style={{ color: "var(--text-danger)", marginTop: 2 }} /> {i}
          </div>
        ))
      )}
      {failed.length > 0 && lastUpdate && (
        <div className="mt-2">
          <div className="mb-1 font-medium">
            Failed in{" "}
            <Link href={`/pipelines/${pipelineId}/updates/${lastUpdate.id}`}>update #{lastUpdate.update_number}</Link>
          </div>
          {failed.map((d) => (
            <div key={d.name} className="flex items-start gap-2">
              <XCircle size={14} style={{ color: "var(--text-danger)", marginTop: 2 }} />
              <span>
                <span className="mono">{d.name}</span>: {d.error ?? "failed"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Comment, partitioning, incremental key and expectations of one dataset. */
function DatasetProperties({ d, onPatch }: { d: PipelineDataset; onPatch: (patch: Partial<PipelineDataset>) => void }) {
  const [open, setOpen] = useState(d.expectations.length > 0);
  const setExp = (i: number, patch: Partial<Expectation>) =>
    onPatch({ expectations: d.expectations.map((e, j) => (j === i ? { ...e, ...patch } : e)) });
  return (
    <div className="shrink-0" style={{ borderTop: "1px solid var(--border)" }}>
      <button type="button" className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left" style={{ fontSize: 12, fontWeight: 600 }} onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        Table properties &amp; expectations
        <span style={{ fontWeight: 400, color: "var(--text-secondary)" }}>
          {d.expectations.length ? ` · ${d.expectations.length} expectation${d.expectations.length === 1 ? "" : "s"}` : ""}
        </span>
      </button>
      {open && (
        <div className="flex max-h-60 flex-col gap-2 overflow-auto px-3 pb-3">
          <div className="flex flex-wrap gap-2">
            <Field label="Comment" className="min-w-60 flex-1">
              <Input value={d.comment} onChange={(e) => onPatch({ comment: e.target.value })} />
            </Field>
            <Field label="Partition by" className="w-52">
              <Input className="mono" value={d.partition_cols.join(", ")} onChange={(e) => onPatch({ partition_cols: e.target.value.split(",").map((c) => c.trim()).filter(Boolean) })} placeholder="order_date" />
            </Field>
            {d.type === "streaming_table" && (
              <Field label="Incremental key" className="w-44">
                <Input className="mono" value={d.incremental_key} onChange={(e) => onPatch({ incremental_key: e.target.value })} placeholder="event_time" />
              </Field>
            )}
          </div>
          <div>
            <div className="mb-1 flex items-center gap-2" style={{ fontSize: 12, fontWeight: 600 }}>
              Expectations
              <Button size="sm" icon={<Plus size={12} />} onClick={() => onPatch({ expectations: [...d.expectations, { name: `expect_${d.expectations.length + 1}`, condition: "", action: "warn" }] })}>
                Add
              </Button>
            </div>
            {d.expectations.map((e, i) => (
              <div key={i} className="mb-1.5 flex items-center gap-2">
                <Input className="mono w-40" value={e.name} onChange={(ev) => setExp(i, { name: ev.target.value })} placeholder="name" aria-label="Expectation name" />
                <Input className="mono flex-1" value={e.condition} onChange={(ev) => setExp(i, { condition: ev.target.value })} placeholder="amount > 0" aria-label="Expectation condition" />
                <Select
                  className="w-32"
                  value={e.action}
                  onChange={(v) => setExp(i, { action: v as Expectation["action"] })}
                  options={[
                    { value: "warn", label: "Warn" },
                    { value: "drop", label: "Drop row" },
                    { value: "fail", label: "Fail update" },
                  ]}
                />
                <IconButton title="Remove expectation" onClick={() => onPatch({ expectations: d.expectations.filter((_, j) => j !== i) })}>
                  <Trash2 size={13} />
                </IconButton>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function PreviewDialog({ pipelineId, name, onClose }: { pipelineId: string; name: string; onClose: () => void }) {
  const data = useAsync(() => api.pipelines.datasetPreview(pipelineId, name, 100), [pipelineId, name]);
  return (
    <Modal open onClose={onClose} title={name} width={960}>
      {data.loading && <Skeleton style={{ height: 200 }} />}
      {data.error && <ErrorBanner message={data.error} onRetry={data.reload} />}
      {data.data && (
        <div style={{ height: 420 }}>
          <ResultGrid result={data.data} />
        </div>
      )}
    </Modal>
  );
}

/* --------------------------------------------------------------- dialogs */

interface DialogProps {
  pipeline: Pipeline;
  saving: boolean;
  onClose: () => void;
  onSave: (patch: Partial<Pipeline>) => void;
}

/** "Pipeline settings": general, default location, configuration and notifications. */
function SettingsDialog({ pipeline, saving, onClose, onSave }: DialogProps) {
  const [form, setForm] = useState(() => structuredClone(pipeline));
  const [newKey, setNewKey] = useState("");
  const set = (patch: Partial<Pipeline>) => setForm((f) => ({ ...f, ...patch }));
  const config = Object.entries(form.configuration);
  const hooks = (field: "on_update_success" | "on_update_failure", label: string) => {
    const urls = form.notifications[field] ?? [];
    return (
      <Field label={label}>
        {urls.map((u, i) => (
          <div key={i} className="mb-1.5 flex gap-2">
            <Input className="mono flex-1" value={u} placeholder="https://hooks.example.com/…" onChange={(e) => set({ notifications: { ...form.notifications, [field]: urls.map((x, j) => (j === i ? e.target.value : x)) } })} />
            <IconButton title="Remove" onClick={() => set({ notifications: { ...form.notifications, [field]: urls.filter((_, j) => j !== i) } })}>
              <Trash2 size={13} />
            </IconButton>
          </div>
        ))}
        <div>
          <Button size="sm" icon={<Plus size={13} />} onClick={() => set({ notifications: { ...form.notifications, [field]: [...urls, ""] } })}>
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
      title="Pipeline settings"
      width={680}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!form.name.trim() || !form.target_catalog.trim() || !form.target_schema.trim()}
            onClick={() =>
              onSave({
                name: form.name.trim(),
                description: form.description,
                target_catalog: form.target_catalog.trim(),
                target_schema: form.target_schema.trim(),
                development: form.development,
                configuration: form.configuration,
                tags: form.tags,
                notifications: {
                  ...form.notifications,
                  on_update_success: form.notifications.on_update_success.filter((u) => u.trim()),
                  on_update_failure: form.notifications.on_update_failure.filter((u) => u.trim()),
                },
              })
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold" style={{ fontSize: 14 }}>General</h3>
          <Field label="Pipeline name" required>
            <Input value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Description">
            <Textarea rows={2} value={form.description} onChange={(e) => set({ description: e.target.value })} />
          </Field>
          <Field label="Pipeline mode">
            <Select
              value={form.development ? "dev" : "prod"}
              onChange={(v) => set({ development: v === "dev" })}
              options={[
                { value: "dev", label: "Development: run straight away, fail fast" },
                { value: "prod", label: "Production: validate every query first, retry a failed table twice" },
              ]}
            />
          </Field>
        </section>
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold" style={{ fontSize: 14 }}>Code assets</h3>
          <div className="flex gap-2">
            <Field label="Default catalog" className="flex-1" required>
              <Input className="mono" value={form.target_catalog} onChange={(e) => set({ target_catalog: e.target.value })} />
            </Field>
            <Field label="Default schema" className="flex-1" required>
              <Input className="mono" value={form.target_schema} onChange={(e) => set({ target_schema: e.target.value })} />
            </Field>
          </div>
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="font-semibold" style={{ fontSize: 14 }}>Configuration</h3>
          <p style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            Read in a query as <span className="mono">{"${key}"}</span>.
          </p>
          {config.map(([k, v]) => (
            <div key={k} className="flex items-center gap-2">
              <span className="mono w-48 truncate" style={{ fontSize: 12 }}>{k}</span>
              <Input className="mono flex-1" value={v} onChange={(e) => set({ configuration: { ...form.configuration, [k]: e.target.value } })} aria-label={`Value of ${k}`} />
              <IconButton
                title="Remove"
                onClick={() => {
                  const next = { ...form.configuration };
                  delete next[k];
                  set({ configuration: next });
                }}
              >
                <Trash2 size={13} />
              </IconButton>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Input className="mono w-48" value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="new key" aria-label="New configuration key" />
            <Button
              size="sm"
              icon={<Plus size={13} />}
              disabled={!newKey.trim() || newKey.trim() in form.configuration}
              onClick={() => {
                set({ configuration: { ...form.configuration, [newKey.trim()]: "" } });
                setNewKey("");
              }}
            >
              Add configuration
            </Button>
          </div>
        </section>
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold" style={{ fontSize: 14 }}>Notifications</h3>
          {hooks("on_update_success", "On update success")}
          {hooks("on_update_failure", "On update failure")}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="font-semibold" style={{ fontSize: 14 }}>Tags</h3>
          <Input value={form.tags.join(", ")} onChange={(e) => set({ tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })} placeholder="finance, nightly" aria-label="Tags" />
        </section>
      </div>
    </Modal>
  );
}

function ScheduleDialog({ pipeline, saving, onClose, onSave }: DialogProps) {
  const [schedule, setScheduleState] = useState<Schedule | null>(pipeline.schedule ?? (pipeline.continuous ? null : { kind: "cron", cron: "0 3 * * *", tz: "UTC" }));
  const [continuous, setContinuous] = useState(pipeline.continuous);
  const [paused, setPaused] = useState(pipeline.schedule || pipeline.continuous ? pipeline.paused : false);
  const has = Boolean(pipeline.schedule) || pipeline.continuous;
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
      title="Schedule"
      width={560}
      footer={
        <>
          {has && (
            <Button className="mr-auto" onClick={() => onSave({ schedule: null, continuous: false, paused: false })} disabled={saving}>
              Remove schedule
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={() => onSave({ schedule: continuous ? null : schedule, continuous, paused })}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Trigger type">
          <Select
            value={kind}
            onChange={(v) => {
              if (v === "continuous") {
                setContinuous(true);
                setScheduleState(null);
              } else if (v === "interval") setSchedule({ kind: "interval", every: 1, unit: "hours" });
              else if (v === "daily") setSchedule({ kind: "daily", at: "02:00" });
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
              <Input type="number" min={1} value={s.every ?? 1} onChange={(e) => setSchedule({ ...s, every: Number(e.target.value) })} />
            </Field>
            <Field label="Unit" className="w-40">
              <Select value={s.unit ?? "hours"} onChange={(v) => setSchedule({ ...s, unit: v as "minutes" | "hours" })} options={[{ value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }]} />
            </Field>
          </div>
        )}
        {s?.kind === "daily" && (
          <Field label="Time (UTC)" className="w-40">
            <Input type="time" value={s.at ?? "02:00"} onChange={(e) => setSchedule({ ...s, at: e.target.value })} />
          </Field>
        )}
        {s?.kind === "cron" && (
          <>
            <Field label="Quick presets">
              <Select value={s.cron ?? ""} onChange={(v) => setSchedule({ ...s, cron: v })} options={[{ value: s.cron ?? "", label: "Custom…" }, ...CRON_PRESETS.map((p) => ({ value: p.value, label: p.label }))]} />
            </Field>
            <div className="flex gap-2">
              <Field label="Cron syntax" className="flex-1">
                <Input className="mono" value={s.cron ?? ""} onChange={(e) => setSchedule({ ...s, cron: e.target.value })} />
              </Field>
              <Field label="Timezone" className="w-44">
                <Input value={s.tz ?? "UTC"} onChange={(e) => setSchedule({ ...s, tz: e.target.value })} />
              </Field>
            </div>
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{scheduleLabel(s)}</span>
          </>
        )}
        {continuous && (
          <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>The pipeline keeps running and picks up new data as it arrives.</p>
        )}
        <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
          <Switch label="Schedule status" checked={!paused} onChange={(v) => setPaused(!v)} />
          {paused ? "Paused" : "Active"}
        </label>
      </div>
    </Modal>
  );
}
