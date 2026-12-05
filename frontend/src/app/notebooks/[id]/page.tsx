"use client";

import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  EllipsisVertical,
  GripVertical,
  Link2,
  Maximize2,
  Minimize2,
  NotebookText,
  Play,
  Plus,
  Square,
  Star,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import React, { useCallback, useEffect, useState } from "react";

import { AiEditButton } from "@/components/ai";
import { Markdown } from "@/components/notebook/Markdown";
import { ResultGrid } from "@/components/sql/ResultGrid";
import { SqlEditor, useCompletionData } from "@/components/sql/SqlEditor";
import {
  Button,
  Dropdown,
  ErrorBanner,
  Field,
  IconButton,
  Input,
  Modal,
  Select,
  Skeleton,
  Spinner,
  useToast,
  type DropdownItem,
} from "@/components/ui";
import { CLUSTER_HREF, CLUSTER_NAME } from "@/components/compute/cluster";
import { api } from "@/lib/api";
import { formatDuration, formatRelative } from "@/lib/format";
import { CRON_PRESETS, scheduleLabel } from "@/lib/schedule";
import type { Job, JobTask, Notebook, NotebookCell, QueryResult } from "@/lib/types";
import { useAsync, useInterval } from "@/lib/useAsync";

type Language = NotebookCell["language"];
type CodeLanguage = Exclude<Language, "markdown">;

const LANGUAGE_LABEL: Record<Language, string> = { sql: "SQL", python: "Python", markdown: "Markdown" };

const PLACEHOLDER: Record<Language, string> = {
  sql: "SELECT * FROM catalog.schema.table",
  python: 'df = spark.table("catalog.schema.table")\ndisplay(df)',
  markdown: "## Notes",
};

const LAYOUT_KEY = "lh.notebook.layout";

const failedStatus = (s?: string) => s === "FAILED" || s === "CANCELED" || s === "TIMED_OUT";

/** Script markers for the documented Databricks notebook import format. */
function sourceExport(nb: Notebook): { text: string; ext: string } {
  const lang = (nb.default_language === "python" ? "python" : "sql") as CodeLanguage;
  const comment = lang === "python" ? "#" : "--";
  const parts = nb.cells.map((c) => {
    if (c.language === lang) return c.source;
    const magic = c.language === "markdown" ? "%md" : c.language === "python" ? "%python" : "%sql";
    return [magic, ...c.source.split("\n")].map((l) => `${comment} MAGIC ${l}`.trimEnd()).join("\n");
  });
  const text = `${comment} Databricks notebook source\n${parts.join(`\n\n${comment} COMMAND ----------\n\n`)}\n`;
  return { text, ext: lang === "python" ? "py" : "sql" };
}

function ipynbExport(nb: Notebook): string {
  return JSON.stringify(
    {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: { language_info: { name: nb.default_language === "python" ? "python" : "sql" } },
      cells: nb.cells.map((c) => ({
        cell_type: c.language === "markdown" ? "markdown" : "code",
        id: c.id,
        metadata: c.title ? { title: c.title } : {},
        source: c.language === "sql" && nb.default_language === "python" ? `%sql\n${c.source}` : c.source,
        ...(c.language === "markdown" ? {} : { outputs: [], execution_count: null }),
      })),
    },
    null,
    1,
  );
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function NotebookPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const completion = useCompletionData();

  const notebook = useAsync(() => api.notebooks.get(id), [id]);
  const stored = useAsync(() => api.notebooks.outputs(id), [id]);
  const kernel = useAsync(() => api.notebooks.kernel(id), [id]);

  const [draft, setDraft] = useState<Notebook | null>(null);
  const [results, setResults] = useState<Record<string, QueryResult>>({});
  const [running, setRunning] = useState<Set<string>>(new Set());
  const [runningAll, setRunningAll] = useState(false);
  // The draft object last persisted; any edit replaces `draft`, so identity tells dirtiness.
  const [savedDraft, setSavedDraft] = useState<Notebook | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [editingMarkdown, setEditingMarkdown] = useState<Record<string, boolean>>({});
  const [selections, setSelections] = useState<Record<string, { from: number; to: number }>>({});
  const [selRects, setSelRects] = useState<Record<string, { top: number; left: number } | null>>({});
  const [focused, setFocused] = useState<string | null>(null);
  const [inserted, setInserted] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const [fullWidth, setFullWidth] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(LAYOUT_KEY) === "full";
    } catch {
      return false;
    }
  });
  const [, setTick] = useState(0);
  useInterval(() => setTick((t) => t + 1), 30000);

  const [syncedNotebook, setSyncedNotebook] = useState<Notebook | null>(null);
  if (notebook.data && notebook.data !== syncedNotebook) {
    setSyncedNotebook(notebook.data);
    const fresh = structuredClone(notebook.data);
    setDraft(fresh);
    setSavedDraft(fresh);
    setSavedAt(notebook.data.updated_at);
  }

  // Outputs from earlier runs, so a reload shows the last result of each cell.
  const [syncedOutputs, setSyncedOutputs] = useState<Record<string, QueryResult> | null>(null);
  if (stored.data && stored.data !== syncedOutputs) {
    setSyncedOutputs(stored.data);
    setResults((prev) => ({ ...stored.data, ...prev }));
  }

  const loadedId = notebook.data?.id;
  const loadedName = notebook.data?.name;
  useEffect(() => {
    if (!loadedId || !loadedName) return;
    api.workspace
      .trackRecent({ kind: "notebook", object_id: loadedId, name: loadedName, href: `/notebooks/${loadedId}` })
      .catch(() => {});
  }, [loadedId, loadedName]);

  const busy = runningAll || running.size > 0;
  useInterval(kernel.reload, busy ? 2000 : null);

  const mutate = (fn: (draft: Notebook) => Notebook) => {
    setDraft((prev) => (prev ? fn(structuredClone(prev)) : prev));
  };
  const dirty = draft !== null && savedDraft !== null && draft !== savedDraft;

  const save = useCallback(
    async (quiet = false) => {
      if (!draft) return;
      const snapshot = draft;
      try {
        const saved = await api.notebooks.update(id, {
          name: draft.name,
          cells: draft.cells,
          default_language: draft.default_language,
        });
        setSavedAt(saved.updated_at);
        setSavedDraft(snapshot);
        if (!quiet) toast("Notebook saved", "success");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not save", "danger");
      }
    },
    [draft, id, toast],
  );

  // Persist a second after the last edit.
  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => void save(true), 1000);
    return () => window.clearTimeout(timer);
  }, [dirty, draft, save]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
      if (e.key === "Escape") setFocusMode(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [save]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const mergeResults = (list: (QueryResult & { cell_id: string })[]) =>
    setResults((prev) => {
      const next = { ...prev };
      list.forEach((r) => {
        next[r.cell_id] = r;
      });
      return next;
    });

  const runCell = async (cell: NotebookCell) => {
    if (cell.language === "markdown") {
      setEditingMarkdown((prev) => ({ ...prev, [cell.id]: false }));
      return;
    }
    setRunning((s) => new Set(s).add(cell.id));
    try {
      const result = await api.notebooks.runCell(id, cell.id, { source: cell.source, language: cell.language });
      setResults((prev) => ({ ...prev, [cell.id]: { ...result, ran_at: result.ran_at ?? new Date().toISOString() } }));
      if (cell.hide_result) patchCell(cell.id, { hide_result: false });
    } catch (err) {
      toast(err instanceof Error ? err.message : "Cell failed", "danger");
    } finally {
      setRunning((s) => {
        const next = new Set(s);
        next.delete(cell.id);
        return next;
      });
      kernel.reload();
    }
  };

  /** Runs a slice of the notebook (all, above or below a cell) in order. */
  const runMany = async (cells: NotebookCell[], label: string) => {
    if (!cells.length) return;
    setRunningAll(true);
    setRunning(new Set(cells.filter((c) => c.language !== "markdown").map((c) => c.id)));
    try {
      const { results: all } = await api.notebooks.runAll(id, cells);
      const now = new Date().toISOString();
      mergeResults(all.map((r) => ({ ...r, ran_at: r.ran_at ?? now })));
      const failed = all.find((r) => failedStatus(r.status));
      toast(failed ? "A cell did not finish — the run stopped there" : `${label} finished`, failed ? "danger" : "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Run failed", "danger");
    } finally {
      setRunningAll(false);
      setRunning(new Set());
      kernel.reload();
    }
  };

  const interrupt = async () => {
    try {
      const { interrupted } = await api.notebooks.interruptKernel(id);
      toast(interrupted ? "Interrupt sent" : "Nothing is running", interrupted ? "success" : "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not interrupt", "danger");
    }
  };

  const restartKernel = async (clear = false) => {
    try {
      await api.notebooks.restartKernel(id);
      if (clear) {
        await api.notebooks.clearOutputs(id);
        setResults({});
      }
      toast(clear ? "State and outputs cleared" : "Python kernel restarted — variables cleared", "success");
      kernel.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not restart", "danger");
    }
  };

  const clearOutputs = async () => {
    try {
      await api.notebooks.clearOutputs(id);
      setResults({});
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not clear outputs", "danger");
    }
  };

  const patchCell = (cellId: string, patch: Partial<NotebookCell>) =>
    mutate((d) => ({ ...d, cells: d.cells.map((c) => (c.id === cellId ? { ...c, ...patch } : c)) }));

  /** Inserts a cell at `index` (0 = top) and focuses it. */
  const insertCell = (index: number, language: Language) => {
    const cellId = crypto.randomUUID();
    mutate((d) => {
      const cells = [...d.cells];
      cells.splice(index, 0, { id: cellId, language, source: "" });
      return { ...d, cells };
    });
    if (language === "markdown") setEditingMarkdown((prev) => ({ ...prev, [cellId]: true }));
    setFocused(cellId);
    setInserted(cellId);
  };

  const moveCell = (from: number, to: number) =>
    mutate((d) => {
      if (to < 0 || to >= d.cells.length || from === to) return d;
      const cells = [...d.cells];
      const [cell] = cells.splice(from, 1);
      cells.splice(to, 0, cell);
      return { ...d, cells };
    });

  const deleteCell = (cellId: string) => mutate((d) => ({ ...d, cells: d.cells.filter((c) => c.id !== cellId) }));

  const setAll = (patch: Partial<NotebookCell>) => mutate((d) => ({ ...d, cells: d.cells.map((c) => ({ ...c, ...patch })) }));

  const setSource = (cellId: string, value: string) => patchCell(cellId, { source: value });

  const toggleFavorite = async () => {
    if (!notebook.data) return;
    try {
      await api.notebooks.update(id, { favorite: !notebook.data.favorite });
      notebook.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update favorite", "danger");
    }
  };

  const createNotebook = async (clone: boolean) => {
    if (!draft) return;
    try {
      const nb = await api.notebooks.create(
        clone
          ? { name: `${draft.name} (clone)`, cells: draft.cells, default_language: draft.default_language }
          : { name: "Untitled Notebook", cells: [{ id: crypto.randomUUID(), language: draft.default_language as Language, source: "" }], default_language: draft.default_language },
      );
      toast(clone ? `Cloned to “${nb.name}”` : "Notebook created", "success");
      router.push(`/notebooks/${nb.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create notebook", "danger");
    }
  };

  const remove = async () => {
    try {
      await api.notebooks.remove(id);
      toast("Notebook deleted", "success");
      router.push("/notebooks");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete", "danger");
    }
  };

  const setLayout = (full: boolean) => {
    setFullWidth(full);
    try {
      window.localStorage.setItem(LAYOUT_KEY, full ? "full" : "centered");
    } catch {
      /* layout preference is optional */
    }
  };

  const copyLink = (hash = "") => {
    const url = `${window.location.origin}/notebooks/${id}${hash}`;
    navigator.clipboard?.writeText(url).then(
      () => toast("Link copied", "success"),
      () => toast(url, "info"),
    );
  };

  if (notebook.error) {
    return (
      <div className="p-6">
        <ErrorBanner message={notebook.error} onRetry={notebook.reload} />
      </div>
    );
  }
  if (!draft) return <Skeleton style={{ height: 320, margin: 24 }} />;

  const cells = draft.cells;
  const focusedIndex = cells.findIndex((c) => c.id === focused);
  const defaultLanguage: CodeLanguage = draft.default_language === "python" ? "python" : "sql";
  const anyCodeHidden = cells.some((c) => c.hide_code);
  const anyResultHidden = cells.some((c) => c.hide_result);
  const anyCollapsed = cells.some((c) => c.collapsed);
  const kernelInfo = kernel.data;
  const kernelStatus = kernelInfo?.status ?? "not started";

  const menus: { label: string; items: DropdownItem[] }[] = [
    {
      label: "Notebook",
      items: [
        { label: "New notebook", onClick: () => createNotebook(false) },
        { label: "Clone", onClick: () => createNotebook(true) },
        { label: "Rename", onClick: () => setRenaming(true) },
        { label: "Save now", hint: "⌘ S", onClick: () => save() },
        { label: "Export source for Databricks", divider: true, onClick: () => { const { text, ext } = sourceExport(draft); download(`${draft.name}.${ext}`, text, "text/plain"); } },
        { label: "Export IPython notebook", onClick: () => download(`${draft.name}.ipynb`, ipynbExport(draft), "application/json") },
        { label: "Copy link", onClick: () => copyLink() },
        { label: "Delete", divider: true, danger: true, onClick: () => setDeleting(true) },
      ],
    },
    {
      label: "Cells",
      items: [
        { label: "Insert cell above", hint: "A", disabled: focusedIndex < 0, onClick: () => insertCell(focusedIndex, defaultLanguage) },
        { label: "Insert cell below", hint: "B", disabled: focusedIndex < 0, onClick: () => insertCell(focusedIndex + 1, defaultLanguage) },
        { label: "Move cell up", disabled: focusedIndex <= 0, onClick: () => moveCell(focusedIndex, focusedIndex - 1) },
        { label: "Move cell down", disabled: focusedIndex < 0 || focusedIndex >= cells.length - 1, onClick: () => moveCell(focusedIndex, focusedIndex + 1) },
        { label: "Delete cell", disabled: focusedIndex < 0, onClick: () => focused && deleteCell(focused) },
        { label: "Clear all cell outputs", divider: true, onClick: clearOutputs },
      ],
    },
    {
      label: "Layout",
      items: [
        { label: "Centered layout", checked: !fullWidth, onClick: () => setLayout(false) },
        { label: "Full width", checked: fullWidth, onClick: () => setLayout(true) },
        { label: anyCodeHidden ? "Show all code" : "Hide all code", divider: true, onClick: () => setAll({ hide_code: !anyCodeHidden }) },
        { label: anyResultHidden ? "Show all results" : "Hide all results", onClick: () => setAll({ hide_result: !anyResultHidden }) },
        { label: anyCollapsed ? "Expand all cells" : "Collapse all cells", onClick: () => setAll({ collapsed: !anyCollapsed }) },
      ],
    },
    {
      label: "Execution",
      items: [
        { label: "Run all", onClick: () => runMany(cells, "Run all") },
        { label: "Run all above", hint: "⌥ ⇧ ↑", disabled: focusedIndex <= 0, onClick: () => runMany(cells.slice(0, focusedIndex), "Run all above") },
        { label: "Run all below", hint: "⌥ ⇧ ↓", disabled: focusedIndex < 0, onClick: () => runMany(cells.slice(focusedIndex), "Run all below") },
        { label: "Interrupt execution", divider: true, disabled: !busy, onClick: interrupt },
        { label: "Restart Python kernel", onClick: () => restartKernel(false) },
        { label: "Clear state and outputs", onClick: () => restartKernel(true) },
      ],
    },
    { label: "Shortcuts", items: [{ label: "Keyboard shortcuts", hint: "H", onClick: () => setShortcutsOpen(true) }] },
  ];

  const renderCell = (cell: NotebookCell, index: number, inFocusMode = false) => (
    <CellView
      key={cell.id}
      cell={cell}
      index={index}
      count={cells.length}
      result={results[cell.id]}
      isRunning={running.has(cell.id)}
      busy={busy}
      focused={focused === cell.id}
      inFocusMode={inFocusMode}
      autoFocus={inserted === cell.id}
      editingMd={cell.language === "markdown" && (!!editingMarkdown[cell.id] || !cell.source.trim())}
      completion={completion}
      selection={selections[cell.id]}
      selectionRect={selRects[cell.id]}
      dragging={dragging}
      onFocus={() => setFocused(cell.id)}
      onRun={() => runCell(cell)}
      onRunAbove={() => runMany(cells.slice(0, index), "Run all above")}
      onRunBelow={() => runMany(cells.slice(index), "Run all below")}
      onPatch={(p) => patchCell(cell.id, p)}
      onSource={(v) => setSource(cell.id, v)}
      onSelection={(sel, rect) => {
        setSelections((prev) => ({ ...prev, [cell.id]: sel }));
        if (rect !== undefined) setSelRects((prev) => ({ ...prev, [cell.id]: rect }));
      }}
      onEditMarkdown={(v) => setEditingMarkdown((prev) => ({ ...prev, [cell.id]: v }))}
      onDelete={() => deleteCell(cell.id)}
      onInsert={(where) => insertCell(where === "above" ? index : index + 1, defaultLanguage)}
      onMove={(dir) => moveCell(index, index + dir)}
      onCopyCell={() => {
        navigator.clipboard?.writeText(cell.source).catch(() => {});
        toast("Cell source copied", "success");
      }}
      onCopyLink={() => copyLink(`#cell-${cell.id}`)}
      onClearOutput={() =>
        setResults((prev) => {
          const next = { ...prev };
          delete next[cell.id];
          return next;
        })
      }
      onFocusMode={() => setFocusMode(inFocusMode ? null : cell.id)}
      onDragStart={() => setDragging(index)}
      onDragEnd={() => setDragging(null)}
      onDropAt={() => {
        if (dragging !== null) moveCell(dragging, index);
        setDragging(null);
      }}
    />
  );

  const focusCell = focusMode ? cells.find((c) => c.id === focusMode) : undefined;

  return (
    <div className="pb-24">
      {/* ---------------------------------------------------------------- header */}
      <div className="sticky top-0 z-20 border-b border-[var(--border-strong)] bg-[var(--bg-secondary)] px-6 pt-3">
        <div className="flex items-center gap-2">
          <NotebookText size={18} style={{ color: "var(--text-secondary)" }} />
          {renaming ? (
            <Input
              autoFocus
              defaultValue={draft.name}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                const name = e.currentTarget.value.trim();
                if (name && name !== draft.name) mutate((d) => ({ ...d, name }));
                setRenaming(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setRenaming(false);
              }}
              className="!h-8 max-w-md !text-lg font-semibold"
              aria-label="Notebook name"
            />
          ) : (
            <button
              className="truncate rounded-[4px] px-1 text-left text-lg font-semibold hover:bg-[var(--table-row-hover)]"
              onClick={() => setRenaming(true)}
              title="Rename notebook"
            >
              {draft.name}
            </button>
          )}
          <Dropdown
            align="left"
            trigger={
              <button
                className="inline-flex h-6 items-center gap-1 rounded-[4px] px-2 font-medium"
                style={{ fontSize: 12, background: "var(--bg-secondary)", border: "1px solid var(--border)" }}
                title="Default language for new cells"
              >
                {LANGUAGE_LABEL[defaultLanguage]}
                <ChevronDown size={12} />
              </button>
            }
            items={(["python", "sql"] as const).map((l) => ({
              label: LANGUAGE_LABEL[l],
              checked: defaultLanguage === l,
              onClick: () => mutate((d) => ({ ...d, default_language: l })),
            }))}
          />
          <IconButton title={notebook.data?.favorite ? "Remove from favorites" : "Add to favorites"} onClick={toggleFavorite}>
            <Star size={15} fill={notebook.data?.favorite ? "var(--text-warning, #f5b400)" : "none"} style={{ color: notebook.data?.favorite ? "#f5b400" : undefined }} />
          </IconButton>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--border)] pb-2 pt-2">
          {menus.map((m) => (
            <Dropdown
              key={m.label}
              align="left"
              trigger={
                <Button size="sm">
                  {m.label}<ChevronDown size={12} />
                </Button>
              }
              items={m.items}
            />
          ))}
          <span className="ml-2" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {dirty ? "Saving…" : savedAt ? `Last edit was ${formatRelative(savedAt)}` : ""}
          </span>

          <span className="ml-auto flex items-center gap-2">
            {busy ? (
              <Button size="sm" icon={<Square size={12} />} onClick={interrupt}>
                Interrupt
              </Button>
            ) : (
              <Button size="sm" icon={<Play size={12} />} onClick={() => runMany(cells, "Run all")} disabled={!cells.length}>
                Run all
              </Button>
            )}
            <Dropdown
              trigger={
                <Button size="sm" title="Compute">
                  <span
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ background: kernelStatus === "busy" ? "var(--text-warning)" : "var(--text-success)" }}
                  />
                  {CLUSTER_NAME}
                  <ChevronDown size={12} />
                </Button>
              }
              items={[
                {
                  label: `Python kernel: ${kernelStatus}${kernelInfo?.execution_count ? ` · ${kernelInfo.execution_count} executions` : ""}`,
                  disabled: true,
                  onClick: () => {},
                },
                ...(kernelInfo?.variables.length
                  ? [
                      {
                        label: `Variables: ${kernelInfo.variables.slice(0, 5).map((v) => v.name).join(", ")}${kernelInfo.variables.length > 5 ? ` +${kernelInfo.variables.length - 5}` : ""}`,
                        disabled: true,
                        onClick: () => {},
                      },
                    ]
                  : []),
                { label: "Interrupt", divider: true, disabled: !busy, onClick: interrupt },
                { label: "Restart Python kernel", onClick: () => restartKernel(false) },
                { label: "Open compute", onClick: () => router.push(CLUSTER_HREF) },
              ]}
            />
            <Button size="sm" icon={<CalendarClock size={13} />} onClick={() => setScheduleOpen(true)}>
              Schedule
            </Button>
            <Button size="sm" icon={<Link2 size={13} />} onClick={() => copyLink()}>
              Share
            </Button>
          </span>
        </div>
      </div>

      {/* ----------------------------------------------------------------- cells */}
      <div className="mx-auto px-4 pt-4" style={{ maxWidth: fullWidth ? undefined : 1120 }}>
        {cells.length === 0 && (
          <div className="py-10 text-center" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            This notebook is empty.
          </div>
        )}
        <InsertBar onAdd={(l) => insertCell(0, l === "code" ? defaultLanguage : "markdown")} alwaysVisible={cells.length === 0} />
        {cells.map((cell, index) => (
          <React.Fragment key={cell.id}>
            {renderCell(cell, index)}
            <InsertBar onAdd={(l) => insertCell(index + 1, l === "code" ? defaultLanguage : "markdown")} alwaysVisible={index === cells.length - 1} />
          </React.Fragment>
        ))}
      </div>

      {focusCell && (
        <div className="fixed inset-0 z-50 flex flex-col p-6" style={{ background: "var(--overlay)" }}>
          <div className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col overflow-auto rounded-[8px] p-4" style={{ background: "var(--bg-primary)" }}>
            <div className="mb-2 flex items-center justify-between" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              Cell focus · Esc to exit
              <IconButton title="Exit focus" onClick={() => setFocusMode(null)}>
                <X size={14} />
              </IconButton>
            </div>
            {renderCell(focusCell, cells.indexOf(focusCell), true)}
          </div>
        </div>
      )}

      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete notebook"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={remove}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <b>{draft.name}</b> and its stored outputs? Jobs that run this notebook will fail.
        </p>
      </Modal>

      <ScheduleDialog open={scheduleOpen} onClose={() => setScheduleOpen(false)} notebook={draft} />

      <Modal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title="Keyboard shortcuts">
        <div className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-2" style={{ fontSize: 13 }}>
          {[
            ["Run cell", "⌘ Enter"],
            ["Save notebook", "⌘ S"],
            ["Finish editing a Markdown cell", "⌘ Enter"],
            ["Exit cell focus", "Esc"],
            ["Trigger autocomplete", "Ctrl Space"],
            ["Comment line", "⌘ /"],
          ].map(([what, keys]) => (
            <React.Fragment key={what}>
              <span>{what}</span>
              <span className="mono" style={{ color: "var(--text-secondary)" }}>
                {keys}
              </span>
            </React.Fragment>
          ))}
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ insert */

/** Dotted divider between cells with "+ Code" / "+ Text", shown on hover. */
function InsertBar({ onAdd, alwaysVisible }: { onAdd: (kind: "code" | "text") => void; alwaysVisible?: boolean }) {
  return (
    <div className={`group/ins flex items-center gap-2 py-1 pl-7 ${alwaysVisible ? "" : "opacity-0 hover:opacity-100 focus-within:opacity-100"}`}>
      <span className="flex-1" style={{ borderTop: "1px dashed var(--border-strong)" }} />
      <button
        className="inline-flex items-center gap-1 rounded-[4px] px-2 py-0.5 hover:bg-[var(--table-row-hover)]"
        style={{ fontSize: 12, color: "var(--text-link, var(--action-primary-bg))" }}
        onClick={() => onAdd("code")}
      >
        <Plus size={12} /> Code
      </button>
      <button
        className="inline-flex items-center gap-1 rounded-[4px] px-2 py-0.5 hover:bg-[var(--table-row-hover)]"
        style={{ fontSize: 12, color: "var(--text-secondary)" }}
        onClick={() => onAdd("text")}
      >
        <Plus size={12} /> Text
      </button>
      <span className="flex-1" style={{ borderTop: "1px dashed var(--border-strong)" }} />
    </div>
  );
}

/* -------------------------------------------------------------------- cell */

function CellView({
  cell,
  index,
  count,
  result,
  isRunning,
  busy,
  focused,
  inFocusMode,
  autoFocus,
  editingMd,
  completion,
  selection,
  selectionRect,
  dragging,
  onFocus,
  onRun,
  onRunAbove,
  onRunBelow,
  onPatch,
  onSource,
  onSelection,
  onEditMarkdown,
  onDelete,
  onInsert,
  onMove,
  onCopyCell,
  onCopyLink,
  onClearOutput,
  onFocusMode,
  onDragStart,
  onDragEnd,
  onDropAt,
}: {
  cell: NotebookCell;
  index: number;
  count: number;
  result?: QueryResult;
  isRunning: boolean;
  busy: boolean;
  focused: boolean;
  inFocusMode: boolean;
  autoFocus: boolean;
  editingMd: boolean;
  completion: ReturnType<typeof useCompletionData>;
  selection?: { from: number; to: number };
  selectionRect?: { top: number; left: number } | null;
  dragging: number | null;
  onFocus: () => void;
  onRun: () => void;
  onRunAbove: () => void;
  onRunBelow: () => void;
  onPatch: (p: Partial<NotebookCell>) => void;
  onSource: (v: string) => void;
  onSelection: (sel: { from: number; to: number }, rect?: { top: number; left: number } | null) => void;
  onEditMarkdown: (editing: boolean) => void;
  onDelete: () => void;
  onInsert: (where: "above" | "below") => void;
  onMove: (dir: -1 | 1) => void;
  onCopyCell: () => void;
  onCopyLink: () => void;
  onClearOutput: () => void;
  onFocusMode: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDropAt: () => void;
}) {
  const [editingTitle, setEditingTitle] = useState(false);
  const isMd = cell.language === "markdown";
  const showOutput = !isMd && result && result.status !== "SKIPPED";
  const lines = cell.source.split("\n").length;

  const kebab: DropdownItem[] = [
    { label: "Copy cell", hint: "⌘ C", onClick: onCopyCell },
    { label: "Delete cell", hint: "D, D", onClick: onDelete },
    { label: "Insert cell above", hint: "A", divider: true, onClick: () => onInsert("above") },
    { label: "Insert cell below", hint: "B", onClick: () => onInsert("below") },
    { label: "Move up", hint: "⌃ ⌥ ↑", disabled: index === 0, onClick: () => onMove(-1) },
    { label: "Move down", hint: "⌃ ⌥ ↓", disabled: index === count - 1, onClick: () => onMove(1) },
    { label: cell.title ? "Edit title" : "Add title", divider: true, onClick: () => setEditingTitle(true) },
    ...(cell.title ? [{ label: "Remove title", onClick: () => onPatch({ title: "" }) }] : []),
    { label: cell.collapsed ? "Expand cell" : "Collapse cell", onClick: () => onPatch({ collapsed: !cell.collapsed }) },
    ...(!isMd
      ? [
          { label: cell.hide_code ? "Show code" : "Hide code", onClick: () => onPatch({ hide_code: !cell.hide_code }) },
          { label: cell.hide_result ? "Show result" : "Hide result", hint: "O", onClick: () => onPatch({ hide_result: !cell.hide_result }) },
          { label: "Clear output", disabled: !result, onClick: onClearOutput },
        ]
      : []),
    { label: "Copy link to cell", divider: true, onClick: onCopyLink },
  ];

  const ranAt = result?.ran_at ? new Date(result.ran_at) : null;

  return (
    <div
      id={`cell-${cell.id}`}
      className="group/cell relative flex gap-1"
      onDragOver={(e) => {
        if (dragging !== null) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDropAt();
      }}
    >
      {/* gutter: drag handle and collapse toggle */}
      <div className="flex w-6 shrink-0 flex-col items-center gap-1 pt-2">
        {!inFocusMode && (
          <span
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              onDragStart();
            }}
            onDragEnd={onDragEnd}
            className="cursor-grab opacity-0 group-hover/cell:opacity-100"
            title="Drag to move cell"
            style={{ color: "var(--text-secondary)" }}
          >
            <GripVertical size={15} />
          </span>
        )}
        <button
          className="opacity-0 group-hover/cell:opacity-100"
          style={{ color: "var(--text-secondary)", opacity: cell.collapsed ? 1 : undefined }}
          title={cell.collapsed ? "Expand cell" : "Collapse cell"}
          onClick={() => onPatch({ collapsed: !cell.collapsed })}
        >
          {cell.collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
        </button>
      </div>

      <div
        className="min-w-0 flex-1 rounded-[6px]"
        onMouseDown={onFocus}
        onFocusCapture={onFocus}
        style={{
          border: `1px solid ${focused ? "var(--action-primary-bg)" : isMd && !editingMd ? "transparent" : "var(--border)"}`,
          background: isMd && !editingMd ? "transparent" : "var(--bg-secondary)",
          opacity: dragging === index ? 0.5 : 1,
        }}
      >
        {/* cell header */}
        <div
          className={`flex h-9 items-center gap-2 px-2 ${isMd && !editingMd && !focused ? "opacity-0 group-hover/cell:opacity-100" : ""}`}
          style={isMd && !editingMd ? { position: "absolute", right: 0, left: 28, zIndex: 2 } : undefined}
        >
          {!isMd ? (
            <span className="inline-flex shrink-0">
              <button
                className="inline-flex h-6 w-7 items-center justify-center rounded-l-[4px] disabled:opacity-50"
                style={{ background: "var(--action-primary-bg)", color: "var(--action-primary-text, #fff)" }}
                title="Run cell (⌘ Enter)"
                disabled={busy}
                onClick={onRun}
              >
                {isRunning ? <Spinner size={12} /> : <Play size={12} fill="currentColor" />}
              </button>
              <Dropdown
                align="left"
                trigger={
                  <button
                    className="inline-flex h-6 w-5 items-center justify-center rounded-r-[4px]"
                    style={{ background: "var(--action-primary-bg)", color: "var(--action-primary-text, #fff)", borderLeft: "1px solid rgba(0,0,0,0.25)" }}
                    title="More run options"
                    aria-label="More run options"
                  >
                    <ChevronDown size={12} />
                  </button>
                }
                items={[
                  { label: "Run cell", hint: "⌘ Enter", disabled: busy, onClick: onRun },
                  { label: "Run all above", hint: "⌥ ⇧ ↑", disabled: busy || index === 0, onClick: onRunAbove },
                  { label: "Run all below", hint: "⌥ ⇧ ↓", disabled: busy, onClick: onRunBelow },
                ]}
              />
            </span>
          ) : null}

          {!isMd && (isRunning ? (
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>Running…</span>
          ) : result && result.status !== "SKIPPED" ? (
            <span
              className="inline-flex items-center gap-1 whitespace-nowrap"
              style={{ fontSize: 12, color: "var(--text-secondary)" }}
              title={ranAt ? `${ranAt.toLocaleString()} · ${formatDuration(result.duration_ms)}` : undefined}
            >
              {failedStatus(result.status) ? <X size={13} style={{ color: "var(--text-danger)" }} /> : <Check size={13} style={{ color: "var(--text-success)" }} />}
              {ranAt ? ranAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""} ({formatDuration(result.duration_ms)})
            </span>
          ) : null)}

          <span className="min-w-0 flex-1 truncate text-center" style={{ fontSize: 13 }}>
            {editingTitle ? (
              <input
                autoFocus
                defaultValue={cell.title ?? ""}
                placeholder="Cell title"
                className="h-6 w-64 rounded-[4px] px-2 text-center outline-none"
                style={{ fontSize: 13, background: "var(--bg-primary)", border: "1px solid var(--border-strong)", color: "var(--text-primary)" }}
                onBlur={(e) => {
                  onPatch({ title: e.currentTarget.value.trim() });
                  setEditingTitle(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") setEditingTitle(false);
                }}
              />
            ) : cell.title ? (
              <button onDoubleClick={() => setEditingTitle(true)} title="Double-click to rename">
                <span style={{ color: "var(--text-secondary)" }}>{index + 1}: </span>
                <span className="font-semibold">{cell.title}</span>
              </button>
            ) : null}
          </span>

          <span className={`flex shrink-0 items-center gap-0.5 ${focused || inFocusMode ? "" : "opacity-0 group-hover/cell:opacity-100"}`}>
            <Dropdown
              trigger={
                <button className="h-6 rounded-[4px] px-2" style={{ fontSize: 12, background: "var(--bg-tertiary, var(--table-header-bg))" }} title="Cell language">
                  {LANGUAGE_LABEL[cell.language]}
                </button>
              }
              items={(["python", "sql", "markdown"] as const).map((l) => ({
                label: LANGUAGE_LABEL[l],
                checked: cell.language === l,
                onClick: () => onPatch({ language: l }),
              }))}
            />
            <IconButton title="Delete cell" onClick={onDelete}>
              <Trash2 size={14} />
            </IconButton>
            <IconButton title={inFocusMode ? "Exit focus" : "Cell focus"} onClick={onFocusMode}>
              {inFocusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </IconButton>
            <Dropdown
              trigger={
                <IconButton title="Cell actions">
                  <EllipsisVertical size={14} />
                </IconButton>
              }
              items={kebab}
            />
          </span>
        </div>

        {/* cell body */}
        {cell.collapsed ? (
          <button className="block w-full px-4 pb-2 text-left" style={{ fontSize: 12, color: "var(--text-secondary)" }} onClick={() => onPatch({ collapsed: false })}>
            <span className="mono">{cell.source.split("\n")[0] || "(empty)"}</span>
            {lines > 1 ? ` … ${lines - 1} more line${lines > 2 ? "s" : ""} hidden` : ""}
          </button>
        ) : isMd ? (
          editingMd ? (
            <div className="relative px-1 pb-1">
              <AiEditButton
                value={cell.source}
                language="markdown"
                selection={selection}
                onApply={onSource}
                context={{ tables: completion.tables }}
                surface="notebook"
                floating
              />
              <textarea
                value={cell.source}
                autoFocus
                onChange={(e) => onSource(e.target.value)}
                onSelect={(e) => onSelection({ from: e.currentTarget.selectionStart, to: e.currentTarget.selectionEnd })}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey || e.shiftKey) && e.key === "Enter") {
                    e.preventDefault();
                    onEditMarkdown(false);
                  }
                }}
                onBlur={() => cell.source.trim() && onEditMarkdown(false)}
                rows={Math.max(3, lines + 1)}
                placeholder={PLACEHOLDER.markdown}
                className="mono w-full resize-y rounded-[4px] p-3 outline-none"
                style={{ background: "var(--bg-primary)", color: "var(--text-primary)", fontSize: 13, border: "none" }}
              />
            </div>
          ) : (
            <div className="cursor-text px-4 py-2" onDoubleClick={() => onEditMarkdown(true)} title="Double-click to edit">
              <Markdown source={cell.source} />
            </div>
          )
        ) : cell.hide_code ? (
          <button className="block w-full px-4 pb-2 text-left" style={{ fontSize: 12, color: "var(--text-secondary)" }} onClick={() => onPatch({ hide_code: false })}>
            Code hidden — show code
          </button>
        ) : (
          <div className="relative [&_.cm-editor]:!bg-transparent [&_.cm-gutters]:!bg-transparent">
            <AiEditButton
              value={cell.source}
              language={cell.language}
              selection={selection}
              selectionRect={selectionRect}
              onApply={onSource}
              context={{ tables: completion.tables }}
              surface="notebook"
              floating
            />
            <SqlEditor
              language={cell.language as CodeLanguage}
              value={cell.source}
              onChange={onSource}
              onRun={() => {
                if (!busy) onRun();
              }}
              onSelectionChange={(s) => onSelection({ from: s.from, to: s.to }, s.rect)}
              completion={completion}
              placeholder={PLACEHOLDER[cell.language]}
              height="auto"
              autoFocus={autoFocus}
            />
          </div>
        )}

        {/* output */}
        {showOutput && !cell.collapsed && (cell.hide_result ? (
          <button className="block w-full px-4 py-2 text-left" style={{ fontSize: 12, color: "var(--text-secondary)", borderTop: "1px solid var(--border)" }} onClick={() => onPatch({ hide_result: false })}>
            Result hidden — show result
          </button>
        ) : (
          <CellOutput result={result} />
        ))}
      </div>
    </div>
  );
}

function gridHeight(rows: number) {
  // toolbar 36 + header 32 + rows 30 + footer 32 + borders
  return Math.min(440, 36 + 32 + Math.max(1, rows) * 30 + 38);
}

function CellOutput({ result }: { result: QueryResult }) {
  const failed = failedStatus(result.status);
  const hasTable = result.columns.length > 0;
  const text = result.stdout ?? "";
  return (
    <div className="px-2 pb-2" style={{ borderTop: "1px solid var(--border)" }}>
      {text && (
        <pre className="mono max-h-80 overflow-auto whitespace-pre-wrap px-2 py-2" style={{ fontSize: 12, margin: 0 }}>
          {text}
        </pre>
      )}
      {result.displays?.map((table, i) => (
        <div key={i} className="mt-2 overflow-hidden rounded-[4px]" style={{ border: "1px solid var(--border)", background: "var(--bg-primary)", height: gridHeight(table.rows.length) }}>
          <ResultGrid
            localExport
            result={{ id: "", status: "FINISHED", columns: table.columns, rows: table.rows, row_count: table.row_count, truncated: table.truncated, ran_at: result.ran_at }}
          />
        </div>
      ))}
      {failed ? (
        <pre
          className="mono mt-2 overflow-x-auto whitespace-pre-wrap rounded-[4px] p-3"
          style={{ fontSize: 12, margin: 0, background: "var(--bg-danger)", color: "var(--text-primary)" }}
        >
          {result.error || result.status}
        </pre>
      ) : hasTable ? (
        <div className="mt-2 overflow-hidden rounded-[4px]" style={{ border: "1px solid var(--border)", background: "var(--bg-primary)", height: gridHeight(result.rows.length) }}>
          <ResultGrid result={result} />
        </div>
      ) : result.value ? (
        <pre className="mono overflow-x-auto whitespace-pre-wrap px-2 py-2" style={{ fontSize: 12, margin: 0 }}>
          {result.value}
        </pre>
      ) : (
        !text &&
        !result.displays?.length && (
          <div className="px-2 py-2" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {result.statement_type === "PYTHON" ? "Command" : "Statement"} completed in {formatDuration(result.duration_ms)} — no output.
          </div>
        )
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- schedule */

/** Schedules the notebook as a job with one notebook task and lists the jobs
 *  that already run it. */
function ScheduleDialog({ open, onClose, notebook }: { open: boolean; onClose: () => void; notebook: Notebook }) {
  const toast = useToast();
  const router = useRouter();
  const jobs = useAsync(() => (open ? api.jobs.list() : Promise.resolve([] as Job[])), [open]);
  const [name, setName] = useState(notebook.name);
  const [cron, setCron] = useState("0 9 * * *");
  const [saving, setSaving] = useState(false);

  const existing = (jobs.data ?? []).filter((j) => j.tasks.some((t) => t.type === "notebook" && t.notebook_id === notebook.id));

  const create = async () => {
    setSaving(true);
    try {
      const task = { key: "notebook", type: "notebook", notebook_id: notebook.id, sql: "" } as unknown as JobTask;
      const job = await api.jobs.create({ name: name.trim() || notebook.name, tasks: [task], schedule: { kind: "cron", cron, tz: "UTC" } });
      toast(`Scheduled as job “${job.name}”`, "success");
      onClose();
      router.push(`/jobs/${job.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create schedule", "danger");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Schedule ${notebook.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={create}>
            Create
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {existing.length > 0 && (
          <div className="rounded-[4px] p-2" style={{ border: "1px solid var(--border)", fontSize: 13 }}>
            <div className="mb-1 font-semibold">Existing schedules</div>
            {existing.map((j) => (
              <div key={j.id} className="flex items-center justify-between py-0.5">
                <Link href={`/jobs/${j.id}`}>{j.name}</Link>
                <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                  {j.schedule ? `${scheduleLabel(j.schedule)}${j.paused ? " · paused" : ""}` : "Manual"}
                </span>
              </div>
            ))}
          </div>
        )}
        <Field label="Job name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Schedule">
          <Select value={cron} onChange={setCron} options={CRON_PRESETS.map((p) => ({ value: p.value, label: p.label }))} />
        </Field>
        <Field label="Cron expression (UTC)">
          <Input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} />
        </Field>
        <p style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          Runs the saved version of this notebook on serverless compute. Manage it later under Jobs &amp; Pipelines.
        </p>
      </div>
    </Modal>
  );
}
