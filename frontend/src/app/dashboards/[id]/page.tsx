"use client";

import {
  AreaChart, BarChart3, ChevronDown, Copy, Database, Download, Filter, Hash, LineChart, Link2, MoreVertical, PieChart, Play, Plus,
  RefreshCw, Star, Table2, Trash2, Type,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Chart, Counter, ResultTable, type ChartDatum } from "@/components/charts/Chart";
import { ResultGrid } from "@/components/sql/ResultGrid";
import { SqlEditor, useCompletionData } from "@/components/sql/SqlEditor";
import {
  Button, Dropdown, EmptyState, ErrorBanner, IconButton, Input, Modal, Select, Skeleton, Textarea, useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatCell, formatCompact, formatDuration, formatRelative, isNumericType } from "@/lib/format";
import type { DashboardData, DashboardDataset, DashboardDefinition, DashboardWidget, QueryResult, WidgetType } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

const VIZ: { value: WidgetType; label: string; icon: React.ReactNode }[] = [
  { value: "bar", label: "Bar", icon: <BarChart3 size={14} /> },
  { value: "line", label: "Line", icon: <LineChart size={14} /> },
  { value: "area", label: "Area", icon: <AreaChart size={14} /> },
  { value: "pie", label: "Pie", icon: <PieChart size={14} /> },
  { value: "counter", label: "Counter", icon: <Hash size={14} /> },
  { value: "table", label: "Table", icon: <Table2 size={14} /> },
];

type Mode = "published" | "draft";
type DatasetResult = DashboardData["data"][string];

function definition({ name, description, datasets, widgets }: DashboardDefinition): DashboardDefinition {
  return { name, description, datasets, widgets };
}

const previewKey = ({ key, sql }: DashboardDataset) => JSON.stringify([key, sql]);

/** Runs SQL through the warehouse and waits for the result. */
async function runSql(sql: string, dashboardId: string): Promise<QueryResult> {
  let result = await api.sql.execute({ sql, limit: 1000, source: "dashboard", source_id: dashboardId });
  for (let i = 0; i < 600 && result.status === "RUNNING"; i++) {
    await new Promise((r) => setTimeout(r, 500));
    result = await api.sql.status(result.id);
  }
  if (result.status === "RUNNING") throw new Error("Dataset is still running. Check Query History for its status.");
  return result;
}

export default function DashboardPage() {
  const { id } = useParams<{ id: string }>();
  return <DashboardEditor key={id} id={id} />;
}

function DashboardEditor({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();

  const dashboard = useAsync(() => api.dashboards.get(id), [id]);
  const [draft, setDraft] = useState<DashboardDefinition | null>(null);
  const [publishedData, setPublishedData] = useState<DashboardData | null>(null);
  const [publishedError, setPublishedError] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, DatasetResult>>({});
  const [previewedAt, setPreviewedAt] = useState<string | null>(null);
  const [refreshingDraft, setRefreshingDraft] = useState(false);
  const [refreshingPublished, setRefreshingPublished] = useState(false);
  const refreshGeneration = useRef(0);
  const initializedPublication = useRef(false);
  const tracked = useRef(false);
  const [selectedMode, setMode] = useState<Mode | null>(null);
  const [page, setPage] = useState<"data" | "canvas">("canvas");
  const [selected, setSelected] = useState<string | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<"draft" | "publish" | null>(null);
  const [favoriting, setFavoriting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (dashboard.data && draft === null) setDraft(definition(dashboard.data));
  const published = dashboard.data?.published;
  const mode = selectedMode ?? (published ? "published" : "draft");
  const dirty = Boolean(draft && dashboard.data && JSON.stringify(draft) !== JSON.stringify(definition(dashboard.data)));

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const loadedId = dashboard.data?.id;
  const loadedName = dashboard.data?.name;
  useEffect(() => {
    if (!loadedId || !loadedName || tracked.current) return;
    tracked.current = true;
    api.workspace
      .trackRecent({ kind: "dashboard", object_id: loadedId, name: loadedName, href: `/dashboards/${loadedId}` })
      .catch(() => {});
  }, [loadedId, loadedName]);

  const refreshPublished = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    setRefreshingPublished(true);
    setPublishedError(null);
    try {
      const result = await api.dashboards.refresh(id);
      if (generation === refreshGeneration.current) setPublishedData(result);
    } catch (err) {
      if (generation === refreshGeneration.current) setPublishedError(err instanceof Error ? err.message : "Refresh failed");
    } finally {
      if (generation === refreshGeneration.current) setRefreshingPublished(false);
    }
  }, [id]);

  const hasPublication = Boolean(published);
  useEffect(() => {
    if (!hasPublication || initializedPublication.current) return;
    initializedPublication.current = true;
    void refreshPublished();
  }, [hasPublication, refreshPublished]);

  const runDataset = async (dataset: DashboardDataset) => {
    if (!dataset.sql.trim()) return;
    let result: DatasetResult;
    try {
      const r = await runSql(dataset.sql, id);
      result = { status: r.status, columns: r.columns ?? [], rows: r.rows ?? [], row_count: r.row_count ?? 0, error: r.error ?? undefined, duration_ms: r.duration_ms ?? undefined };
    } catch (err) {
      result = { status: "FAILED", columns: [], rows: [], row_count: 0, error: err instanceof Error ? err.message : "Dataset run failed" };
    }
    setPreviews((prev) => ({ ...prev, [previewKey(dataset)]: result }));
    setPreviewedAt(new Date().toISOString());
  };

  const refreshDraft = async () => {
    if (!draft || refreshingDraft) return;
    setRefreshingDraft(true);
    try {
      for (const dataset of draft.datasets) await runDataset(dataset);
    } finally {
      setRefreshingDraft(false);
    }
  };

  const selectMode = (next: Mode) => {
    setMode(next);
    setSelected(null);
    setFilters({});
  };

  const save = async (action: "draft" | "publish") => {
    if (!draft || saving || favoriting) return;
    setSaving(action);
    try {
      const saved = await (action === "publish" ? api.dashboards.publish(id, draft) : api.dashboards.saveDraft(id, draft));
      dashboard.setData(saved);
      setDraft(definition(saved));
      if (action === "publish") {
        setPublishedData(null);
        selectMode("published");
        if (hasPublication) void refreshPublished();
      }
      toast(action === "publish" ? "Dashboard published" : "Draft saved", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save dashboard", "danger");
    } finally {
      setSaving(null);
    }
  };

  const toggleFavorite = async () => {
    if (!dashboard.data || saving || favoriting) return;
    setFavoriting(true);
    try {
      dashboard.setData(await api.dashboards.update(id, { favorite: !dashboard.data.favorite }));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update favorite", "danger");
    } finally {
      setFavoriting(false);
    }
  };

  const shown = mode === "published" ? published : draft;
  const clone = async () => {
    if (!shown) return;
    try {
      const copy = await api.dashboards.create({ ...shown, name: `${shown.name} (clone)`, draft_only: true });
      toast(`Cloned to “${copy.name}”`, "success");
      router.push(`/dashboards/${copy.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not clone", "danger");
    }
  };

  const exportFile = () => {
    if (!shown) return;
    const body = JSON.stringify({ format: "open-lakehouse-dashboard", version: 1, ...shown }, null, 2);
    const url = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${shown.name.replace(/[\\/:*?"<>|]+/g, "_") || "dashboard"}.lakehouse-dashboard.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const remove = async () => {
    try {
      await api.dashboards.remove(id);
      toast("Dashboard deleted", "success");
      router.push("/dashboards");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete", "danger");
    }
  };

  const patchWidget = (wid: string, patch: Partial<DashboardWidget>) =>
    setDraft((p) => (p ? { ...p, widgets: p.widgets.map((w) => (w.id === wid ? { ...w, ...patch } : w)) } : p));

  const addWidget = (type: WidgetType) => {
    if (!draft) return;
    const widget: DashboardWidget = {
      id: crypto.randomUUID(),
      type,
      title: type === "text" ? "" : type === "filter" ? "Filter" : "Untitled visualization",
      dataset_key: type === "text" ? null : draft.datasets[0]?.key ?? null,
      x: null,
      y: [],
      group_by: null,
      text: type === "text" ? "Text" : "",
      layout: { w: type === "filter" ? 4 : type === "text" ? 12 : 6 },
      options: { showTitle: type !== "text" },
    };
    setDraft({ ...draft, widgets: [...draft.widgets, widget] });
    setSelected(widget.id);
    setPage("canvas");
  };

  if (dashboard.error) return <div className="p-6"><ErrorBanner message={dashboard.error} onRetry={dashboard.reload} /></div>;
  if (!shown || !draft || !dashboard.data) return <div className="p-6"><Skeleton style={{ height: 320 }} /></div>;

  const publishedDatasets = new Map(published?.datasets.map((dataset) => [dataset.key, dataset.sql]));
  const draftResults: Record<string, DatasetResult> = {};
  for (const dataset of draft.datasets) {
    const result = previews[previewKey(dataset)] ??
      (publishedDatasets.get(dataset.key) === dataset.sql ? publishedData?.data[dataset.key] : undefined);
    if (result) draftResults[dataset.key] = result;
  }
  const data = mode === "published" ? publishedData : { data: draftResults, refreshed_at: previewedAt ?? publishedData?.refreshed_at ?? "" };
  const refreshing = mode === "published" ? refreshingPublished : refreshingDraft;
  const filterWidgets = shown.widgets.filter((w) => w.type === "filter");
  const contentWidgets = shown.widgets.filter((w) => w.type !== "filter");
  const filtered = applyFilters(data, shown.widgets, filters);
  const selectedWidget = mode === "draft" ? draft.widgets.find((w) => w.id === selected) ?? null : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header */}
      <div className="flex shrink-0 items-center gap-2 px-4 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
        <Link href="/dashboards" onNavigate={(event) => {
          if (dirty && !window.confirm("Leave without saving your dashboard changes?")) event.preventDefault();
        }} style={{ fontSize: 12 }}>Dashboards</Link>
        <span style={{ color: "var(--text-secondary)" }}>/</span>
        {mode === "draft" ? (
          <input
            aria-label="Dashboard name"
            value={draft.name}
            disabled={Boolean(saving)}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className="rounded-[4px] px-1 font-semibold"
            style={{ fontSize: 15, background: "transparent", border: "1px solid var(--border)", color: "var(--text-primary)", minWidth: 220 }}
          />
        ) : (
          <span className="font-semibold" style={{ fontSize: 15 }}>{shown.name}</span>
        )}
        <IconButton title={dashboard.data.favorite ? "Remove from favorites" : "Add to favorites"} onClick={toggleFavorite} disabled={Boolean(saving) || favoriting}>
          <Star size={15} fill={dashboard.data.favorite ? "var(--text-warning)" : "none"} style={{ color: dashboard.data.favorite ? "var(--text-warning)" : undefined }} />
        </IconButton>
        <Dropdown
          align="left"
          trigger={
            <button
              type="button"
              disabled={Boolean(saving)}
              className="inline-flex items-center gap-1.5 rounded-[4px] px-2 py-1"
              style={{ fontSize: 12.5, fontWeight: 500, background: "var(--bg-secondary)" }}
              aria-label="Dashboard version"
            >
              <span style={{ width: 8, height: 8, borderRadius: 4, background: mode === "published" ? "var(--text-success)" : "var(--text-secondary)" }} />
              {mode === "published" ? "Published" : "Draft"}
              <ChevronDown size={13} />
            </button>
          }
          items={[
            { label: `${mode === "published" ? "✓ " : ""}Published`, disabled: !published, onClick: () => selectMode("published") },
            { label: `${mode === "draft" ? "✓ " : ""}Draft`, onClick: () => selectMode("draft") },
          ]}
        />
        <span className="ml-auto flex items-center gap-1.5">
          <button type="button" onClick={mode === "published" ? refreshPublished : refreshDraft} disabled={refreshing || !shown.datasets.some((dataset) => dataset.sql.trim())} title="Refresh all datasets" className="inline-flex items-center gap-1 rounded-[4px] px-1.5 py-1" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            <RefreshCw size={14} className={refreshing ? "lh-spin" : undefined} />
            {data?.refreshed_at ? formatRelative(data.refreshed_at) : "Refresh"}
          </button>
          <Dropdown
            trigger={
              <IconButton title="More actions" disabled={Boolean(saving)}>
                <MoreVertical size={16} />
              </IconButton>
            }
            items={[
              { label: "Clone", icon: <Copy size={13} />, onClick: clone },
              { label: "Export dashboard", icon: <Download size={13} />, onClick: exportFile },
              { label: "Delete", icon: <Trash2 size={13} />, danger: true, onClick: () => setDeleting(true) },
            ]}
          />
          {mode === "draft" ? (
            <>
              <Button onClick={() => { setDraft(definition(dashboard.data!)); setSelected(null); setFilters({}); }} disabled={!dirty || Boolean(saving)}>
                Discard changes
              </Button>
              <Button onClick={() => save("draft")} loading={saving === "draft"} disabled={!dirty || !draft.name.trim() || Boolean(saving) || favoriting}>
                Save draft
              </Button>
              <Button variant="primary" onClick={() => save("publish")} loading={saving === "publish"} disabled={!draft.name.trim() || Boolean(saving) || favoriting}>
                Publish
              </Button>
            </>
          ) : (
            <>
              <Button
                icon={<Link2 size={14} />}
                onClick={() =>
                  navigator.clipboard
                    ?.writeText(window.location.href)
                    .then(() => toast("Link copied", "info"))
                    .catch(() => toast("Could not copy the link", "danger"))
                }
              >
                Share
              </Button>
              <Button variant="primary" onClick={() => selectMode("draft")}>
                Edit draft
              </Button>
            </>
          )}
        </span>
      </div>

      {mode === "draft" && (
        <div className="flex shrink-0 items-center gap-4 px-4" style={{ borderBottom: "1px solid var(--border)", background: "var(--bg-secondary)" }}>
          {(["data", "canvas"] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={page === p}
              onClick={() => setPage(p)}
              className="inline-flex items-center gap-1.5 py-2"
              style={{
                fontSize: 13,
                fontWeight: page === p ? 600 : 500,
                color: page === p ? "var(--text-primary)" : "var(--text-secondary)",
                borderBottom: page === p ? "2px solid var(--action-primary-bg)" : "2px solid transparent",
              }}
            >
              {p === "data" ? <Database size={14} /> : <BarChart3 size={14} />}
              {p === "data" ? "Data" : "Canvas"}
            </button>
          ))}
          {dirty && <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>Unsaved changes</span>}
        </div>
      )}
      {mode === "published" && publishedError && <ErrorBanner message={publishedError} onRetry={refreshPublished} />}

      {mode === "draft" && page === "data" ? (
        <DataPage
          datasets={draft.datasets}
          onChange={(datasets) => {
            const keys = new Set(datasets.map((dataset) => dataset.key));
            setDraft({ ...draft, datasets, widgets: draft.widgets.map((widget) =>
              widget.dataset_key && !keys.has(widget.dataset_key) ? { ...widget, dataset_key: null, x: null, y: [], group_by: null } : widget,
            ) });
          }}
          results={draftResults}
          onRun={runDataset}
          saving={Boolean(saving)}
        />
      ) : (
        <div className="flex min-h-0 flex-1" inert={Boolean(saving)}>
          <div className="relative min-w-0 flex-1 overflow-y-auto px-4 pb-24 pt-4" onClick={() => setSelected(null)}>
            {shown.widgets.length === 0 && (
              <EmptyState
                icon={<BarChart3 size={28} />}
                title="Empty canvas"
                description={mode === "draft" ? "Add a visualization, text box or filter from the toolbar below." : "Edit the draft to add visualizations."}
                action={mode === "published" ? <Button variant="primary" onClick={() => selectMode("draft")}>Edit draft</Button> : undefined}
              />
            )}
            <div className="grid grid-cols-12 gap-3">
              {[...filterWidgets, ...contentWidgets].map((widget) => {
                const span = Math.min(12, Math.max(2, widget.layout?.w ?? 6));
                const isSel = widget.id === selected;
                const showTitle = widget.options?.showTitle !== false && widget.type !== "text";
                return (
                  <div
                    key={widget.id}
                    className="lh-card group relative overflow-hidden"
                    style={{
                      gridColumn: `span ${span} / span ${span}`,
                      // Filters keep their own height instead of stretching to the row.
                      alignSelf: widget.type === "filter" ? "start" : undefined,
                      outline: isSel ? "2px solid var(--action-primary-bg)" : undefined,
                      cursor: mode === "draft" ? "pointer" : undefined,
                    }}
                    onClick={(e) => {
                      if (mode !== "draft") return;
                      e.stopPropagation();
                      setSelected(widget.id);
                    }}
                  >
                    {showTitle && widget.type !== "filter" && (
                      <div className="flex items-center gap-2 px-3 pt-2.5">
                        <span className="truncate font-semibold" style={{ fontSize: 13 }}>{widget.title}</span>
                      </div>
                    )}
                    {mode === "draft" && (
                      <span className="absolute right-1.5 top-1.5 hidden gap-0.5 group-hover:flex" style={{ background: "var(--bg-primary)" }} onClick={(e) => e.stopPropagation()}>
                        <IconButton title="Duplicate widget" onClick={() => setDraft({ ...draft, widgets: [...draft.widgets, { ...structuredClone(widget), id: crypto.randomUUID() }] })}>
                          <Copy size={13} />
                        </IconButton>
                        <IconButton
                          title="Delete widget"
                          onClick={() => {
                            setDraft({ ...draft, widgets: draft.widgets.filter((w) => w.id !== widget.id) });
                            if (selected === widget.id) setSelected(null);
                          }}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      </span>
                    )}
                    {widget.type === "filter" ? (
                      <FilterWidget
                        widget={widget}
                        result={widget.dataset_key ? data?.data[widget.dataset_key] : undefined}
                        value={filters[widget.id] ?? ""}
                        onChange={(v) => setFilters((f) => ({ ...f, [widget.id]: v }))}
                      />
                    ) : (
                      <WidgetBody widget={widget} result={widget.dataset_key ? filtered[widget.dataset_key] : undefined} loading={refreshing} />
                    )}
                  </div>
                );
              })}
            </div>

            {mode === "draft" && (
              <div
                className="sticky bottom-4 mx-auto mt-6 flex w-fit items-center gap-1 rounded-[8px] px-1.5 py-1"
                style={{ background: "var(--bg-primary)", border: "1px solid var(--border-strong)", boxShadow: "var(--shadow-md)" }}
                onClick={(e) => e.stopPropagation()}
              >
                <Button size="sm" variant="tertiary" icon={<BarChart3 size={14} />} onClick={() => addWidget("bar")}>
                  Add a visualization
                </Button>
                <Button size="sm" variant="tertiary" icon={<Type size={14} />} onClick={() => addWidget("text")}>
                  Add a text box
                </Button>
                <Button size="sm" variant="tertiary" icon={<Filter size={14} />} onClick={() => addWidget("filter")}>
                  Add a filter
                </Button>
              </div>
            )}
          </div>

          {selectedWidget && (
            <ConfigPanel
              widget={selectedWidget}
              datasets={draft.datasets}
              result={selectedWidget.dataset_key ? data?.data[selectedWidget.dataset_key] : undefined}
              onPatch={(patch) => {
                patchWidget(selectedWidget.id, patch);
              }}
              onClose={() => setSelected(null)}
            />
          )}
        </div>
      )}

      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete dashboard"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={remove}>Delete</Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <span className="font-medium">{dashboard.data.name}</span>? This cannot be undone.
        </p>
      </Modal>
    </div>
  );
}

/* --------------------------------------------------------------- filtering */

/** Applies the filter widgets' current values to every dataset that has the
 *  filtered field. */
function applyFilters(
  data: DashboardData | null,
  widgets: DashboardWidget[],
  values: Record<string, string>,
): Record<string, DatasetResult> {
  const out: Record<string, DatasetResult> = {};
  if (!data) return out;
  const active = widgets.filter((w) => w.type === "filter" && w.x && values[w.id]);
  for (const [key, result] of Object.entries(data.data)) {
    if (result.status !== "FINISHED" || active.length === 0) {
      out[key] = result;
      continue;
    }
    const names = result.columns.map((c) => c.name);
    let rows = result.rows;
    for (const f of active) {
      const i = names.indexOf(f.x!);
      if (i < 0) continue;
      rows = rows.filter((r) => formatCell(r[i]) === values[f.id]);
    }
    out[key] = { ...result, rows, row_count: rows.length };
  }
  return out;
}

function FilterWidget({
  widget,
  result,
  value,
  onChange,
}: {
  widget: DashboardWidget;
  result?: DatasetResult;
  value: string;
  onChange: (v: string) => void;
}) {
  const options = useMemo(() => {
    if (!result || result.status !== "FINISHED" || !widget.x) return [];
    const i = result.columns.findIndex((c) => c.name === widget.x);
    if (i < 0) return [];
    return [...new Set(result.rows.map((r) => formatCell(r[i])))].sort().slice(0, 500);
  }, [result, widget.x]);
  return (
    <div className="flex items-center gap-2 px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
      <span className="shrink-0 truncate font-semibold" style={{ fontSize: 13, maxWidth: 140 }} title={widget.title}>
        {widget.title || widget.x || "Filter"}
      </span>
      {widget.x ? (
        <Select
          className="min-w-0 flex-1"
          value={value}
          onChange={onChange}
          options={[{ value: "", label: "All" }, ...options.map((o) => ({ value: o, label: o }))]}
        />
      ) : (
        <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>Pick a field in the configuration panel</span>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- widget body */

function WidgetBody({ widget, result, loading }: { widget: DashboardWidget; result?: DatasetResult; loading: boolean }) {
  if (widget.type === "text") {
    return (
      <div className="p-3" style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>
        {widget.text || "—"}
      </div>
    );
  }
  if (loading && !result) return <div className="p-3"><Skeleton style={{ height: 160 }} /></div>;
  if (!result) {
    return (
      <div className="px-3 py-8 text-center" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        Select a dataset in the configuration panel.
      </div>
    );
  }
  if (result.status !== "FINISHED") {
    return (
      <pre className="mono m-3 overflow-x-auto whitespace-pre-wrap rounded-[4px] p-2" style={{ fontSize: 12, background: "var(--bg-danger)" }}>
        {result.error}
      </pre>
    );
  }

  const names = result.columns.map((c) => c.name);

  if (widget.type === "counter") {
    const column = widget.y[0] ?? names[0];
    const index = names.indexOf(column);
    const value = index >= 0 && result.rows[0] ? result.rows[0][index] : null;
    return (
      <Counter
        value={typeof value === "number" ? formatCompact(value) : formatCell(value)}
        label={column}
        sublabel={`${result.row_count} row${result.row_count === 1 ? "" : "s"} · ${formatDuration(result.duration_ms)}`}
      />
    );
  }

  if (widget.type === "table") {
    const cols = widget.y.length ? widget.y.filter((c) => names.includes(c)) : names;
    const idx = cols.map((c) => names.indexOf(c));
    return (
      <div className="p-2">
        <ResultTable columns={idx.map((i) => result.columns[i])} rows={result.rows.map((r) => idx.map((i) => r[i]))} maxHeight={320} />
      </div>
    );
  }

  const xIndex = widget.x ? names.indexOf(widget.x) : 0;
  const ySeries = widget.y.length > 0 ? widget.y : names.filter((_, i) => i !== xIndex && isNumericType(result.columns[i]?.type)).slice(0, 4);
  const yIndexes = ySeries.map((name) => names.indexOf(name)).filter((i) => i >= 0);

  if (yIndexes.length === 0) {
    return (
      <div className="px-3 py-8 text-center" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        Choose a numeric Y axis field.
      </div>
    );
  }

  const chartData: ChartDatum[] = result.rows.slice(0, 200).map((row) => ({
    label: formatCell(xIndex >= 0 ? row[xIndex] : ""),
    values: yIndexes.map((i) => {
      const v = row[i];
      return typeof v === "number" ? v : Number(v);
    }),
  }));

  return (
    <div className="p-2">
      <Chart type={widget.type as "bar" | "line" | "area" | "pie"} data={chartData} seriesNames={yIndexes.map((i) => names[i])} />
    </div>
  );
}

/* --------------------------------------------------------------- config panel */

/** Right-hand widget configuration: Widget, Dataset, Visualization, axes. */
function ConfigPanel({
  widget,
  datasets,
  result,
  onPatch,
  onClose,
}: {
  widget: DashboardWidget;
  datasets: DashboardDataset[];
  result?: DatasetResult;
  onPatch: (patch: Partial<DashboardWidget>) => void;
  onClose: () => void;
}) {
  const columns = result?.columns ?? [];
  const section = (title: string, children: React.ReactNode, extra?: React.ReactNode) => (
    <div className="flex flex-col gap-2 px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
      <div className="flex items-center justify-between font-semibold" style={{ fontSize: 13 }}>
        {title}
        {extra}
      </div>
      {children}
    </div>
  );
  const colOptions = columns.map((c) => ({ value: c.name, label: c.name }));
  const showTitle = widget.options?.showTitle !== false;

  return (
    <aside className="w-72 shrink-0 overflow-y-auto" style={{ borderLeft: "1px solid var(--border)", background: "var(--bg-primary)" }}>
      <div className="flex items-center justify-between px-4 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
        <span className="font-semibold" style={{ fontSize: 13 }}>
          {widget.type === "text" ? "Text box" : widget.type === "filter" ? "Filter" : "Visualization"}
        </span>
        <Button size="sm" variant="tertiary" onClick={onClose}>
          Done
        </Button>
      </div>

      {widget.type === "text" ? (
        section(
          "Text",
          <Textarea rows={8} value={widget.text} onChange={(e) => onPatch({ text: e.target.value })} aria-label="Text box content" />,
        )
      ) : (
        <>
          {section(
            "Widget",
            <>
              <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
                <input type="checkbox" checked={showTitle} onChange={(e) => onPatch({ options: { ...widget.options, showTitle: e.target.checked } })} />
                Title
              </label>
              {(showTitle || widget.type === "filter") && (
                <Input value={widget.title} onChange={(e) => onPatch({ title: e.target.value })} aria-label="Widget title" />
              )}
            </>,
          )}
          {section(
            "Dataset",
            <Select
              value={widget.dataset_key ?? ""}
              onChange={(v) => onPatch({ dataset_key: v || null, x: null, y: [] })}
              options={[{ value: "", label: "Select a dataset" }, ...datasets.map((d) => ({ value: d.key, label: d.name }))]}
            />,
          )}
          {widget.type === "filter" ? (
            section(
              "Fields",
              columns.length ? (
                <Select value={widget.x ?? ""} onChange={(v) => onPatch({ x: v || null })} options={[{ value: "", label: "Select a field" }, ...colOptions]} />
              ) : (
                <NoColumns />
              ),
            )
          ) : (
            <>
              {section(
                "Visualization",
                <Select value={widget.type} onChange={(v) => onPatch({ type: v as WidgetType })} options={VIZ.map((v) => ({ value: v.value, label: v.label }))} />,
              )}
              {!columns.length ? (
                section("Fields", <NoColumns />)
              ) : widget.type === "table" ? (
                section("Columns", <ColumnPicker columns={columns} value={widget.y} onChange={(y) => onPatch({ y })} hint="None selected shows every column." />)
              ) : widget.type === "counter" ? (
                section("Value", <Select value={widget.y[0] ?? ""} onChange={(v) => onPatch({ y: v ? [v] : [] })} options={[{ value: "", label: "First column" }, ...colOptions]} />)
              ) : (
                <>
                  {section("X axis", <Select value={widget.x ?? ""} onChange={(v) => onPatch({ x: v || null })} options={[{ value: "", label: "First column" }, ...colOptions]} />)}
                  {section(
                    "Y axis",
                    <ColumnPicker
                      columns={columns.filter((c) => c.name !== widget.x)}
                      value={widget.y}
                      onChange={(y) => onPatch({ y })}
                      hint="None selected plots every numeric column."
                    />,
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      {section(
        "Layout",
        <Select
          value={String(widget.layout?.w ?? 6)}
          onChange={(v) => onPatch({ layout: { ...widget.layout, w: Number(v) } })}
          options={[2, 3, 4, 6, 8, 12].map((w) => ({ value: String(w), label: `${w} of 12 columns` }))}
        />,
      )}
    </aside>
  );
}

function NoColumns() {
  return (
    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
      Run the dataset (Data tab) or refresh the dashboard so its fields are known.
    </span>
  );
}

function ColumnPicker({
  columns,
  value,
  onChange,
  hint,
}: {
  columns: { name: string; type?: string }[];
  value: string[];
  onChange: (next: string[]) => void;
  hint: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      {columns.map((c) => (
        <label key={c.name} className="flex items-center gap-2" style={{ fontSize: 13 }}>
          <input
            type="checkbox"
            checked={value.includes(c.name)}
            onChange={(e) => onChange(e.target.checked ? [...value, c.name] : value.filter((v) => v !== c.name))}
          />
          <span className="mono truncate">{c.name}</span>
          <span className="ml-auto" style={{ fontSize: 11, color: "var(--text-secondary)" }}>{c.type}</span>
        </label>
      ))}
      <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>{hint}</span>
    </div>
  );
}

/* --------------------------------------------------------------- data page */

/** Data tab: dataset list on the left, SQL editor and result on the right. */
function DataPage({
  datasets,
  onChange,
  results,
  onRun,
  saving,
}: {
  datasets: DashboardDataset[];
  onChange: (next: DashboardDataset[]) => void;
  results: Record<string, DatasetResult>;
  onRun: (dataset: DashboardDataset) => Promise<void>;
  saving: boolean;
}) {
  const completion = useCompletionData();
  const [activeKey, setActiveKey] = useState<string | null>(datasets[0]?.key ?? null);
  const [running, setRunning] = useState(false);
  const active = datasets.find((d) => d.key === activeKey) ?? datasets[0] ?? null;

  const patch = (key: string, p: Partial<DashboardDataset>) => onChange(datasets.map((d) => (d.key === key ? { ...d, ...p } : d)));
  const create = () => {
    let n = datasets.length + 1;
    while (datasets.some((d) => d.key === `ds${n}`)) n++;
    const ds = { key: crypto.randomUUID(), name: `Untitled dataset ${n}`, sql: "" };
    onChange([...datasets, ds]);
    setActiveKey(ds.key);
  };
  const run = async () => {
    if (!active?.sql.trim() || running || saving) return;
    setRunning(true);
    try {
      await onRun(active);
    } finally {
      setRunning(false);
    }
  };

  const shownResult = active ? results[active.key] : undefined;

  return (
    <div className="flex min-h-0 flex-1" inert={saving}>
      <aside className="flex w-64 shrink-0 flex-col" style={{ borderRight: "1px solid var(--border)", background: "var(--bg-secondary)" }}>
        <div className="flex items-center justify-between px-3 py-2" style={{ fontSize: 13, fontWeight: 600 }}>
          Datasets
          <Button size="sm" icon={<Plus size={12} />} onClick={create}>
            Create from SQL
          </Button>
        </div>
        <div className="flex flex-col">
          {datasets.map((d) => (
            <div
              key={d.key}
              className="group flex cursor-pointer items-center gap-1.5 px-3 py-1.5"
              style={{ background: d.key === active?.key ? "var(--bg-primary)" : undefined, borderLeft: d.key === active?.key ? "2px solid var(--action-primary-bg)" : "2px solid transparent", fontSize: 13 }}
              onClick={() => setActiveKey(d.key)}
            >
              <Database size={13} style={{ color: "var(--text-secondary)" }} />
              <span className="truncate">{d.name}</span>
              <span className="ml-auto opacity-0 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
                <IconButton
                  title={`Delete ${d.name}`}
                  onClick={() => {
                    onChange(datasets.filter((x) => x.key !== d.key));
                    if (activeKey === d.key) setActiveKey(datasets.find((x) => x.key !== d.key)?.key ?? null);
                  }}
                >
                  <Trash2 size={12} />
                </IconButton>
              </span>
            </div>
          ))}
          {datasets.length === 0 && (
            <span className="px-3 py-2" style={{ fontSize: 12, color: "var(--text-secondary)" }}>No datasets yet.</span>
          )}
        </div>
      </aside>

      {active ? (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 px-3 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
            <Input className="w-72" value={active.name} onChange={(e) => patch(active.key, { name: e.target.value })} aria-label="Dataset name" />
            <span className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>{active.key}</span>
            <Button variant="primary" size="sm" className="ml-auto" icon={<Play size={12} />} onClick={run} loading={running} disabled={!active.sql.trim()}>
              Run
            </Button>
          </div>
          <div className="min-h-0" style={{ flex: "1 1 45%" }}>
            <SqlEditor value={active.sql} onChange={(sql) => patch(active.key, { sql })} onRun={run} completion={completion} placeholder="SELECT … FROM unity.gold.revenue_by_region" />
          </div>
          <div className="min-h-0 overflow-hidden" style={{ flex: "1 1 55%", borderTop: "1px solid var(--border)" }}>
            {shownResult ? (
              shownResult.status === "FINISHED" ? (
                <ResultGrid result={{ ...shownResult, id: active.key, status: "FINISHED" }} />
              ) : (
                <pre className="mono m-3 whitespace-pre-wrap rounded-[4px] p-2" style={{ fontSize: 12, background: "var(--bg-danger)" }}>{shownResult.error}</pre>
              )
            ) : (
              <div className="p-4" style={{ fontSize: 13, color: "var(--text-secondary)" }}>Run the query to see its result.</div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
          Create a dataset from SQL to start.
        </div>
      )}
    </div>
  );
}
