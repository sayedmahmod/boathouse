"use client";

import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  FileCode2,
  MoreVertical,
  Play,
  Plus,
  RefreshCw,
  Save,
  Square,
  Table2,
  X,
  XCircle,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AiEditButton } from "@/components/ai";
import { ResultGrid } from "@/components/sql/ResultGrid";
import { SqlEditor, useCompletionData } from "@/components/sql/SqlEditor";
import {
  Button,
  Dropdown,
  Field,
  IconButton,
  Input,
  Modal,
  SearchInput,
  Spinner,
  useResizable,
  useToast,
} from "@/components/ui";
import { ComputeIcon } from "@/components/integrations/ConnectionIcon";
import { api } from "@/lib/api";
import { formatDuration, formatRelative } from "@/lib/format";
import { COMPUTE_KINDS } from "@/lib/integrations";
import { tableQuery } from "@/lib/sql";
import type { QueryResult, UCColumn } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

const TABS_KEY = "lh.sqlEditor.tabs";
const LIMITS = [
  { value: 1000, label: "1000" },
  { value: 10000, label: "10000" },
];

interface EditorTab {
  id: string;
  title: string;
  sql: string;
  savedId: string | null;
  catalog: string;
  schema: string;
  limit: number;
  tableQueryKey?: string;
  computeId?: string;
}

interface TabRun {
  running: boolean;
  result: QueryResult | null;
  finishedAt?: number;
}

function newTabTitle(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `New Query ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function makeTab(partial: Partial<EditorTab> = {}): EditorTab {
  return {
    id: Math.random().toString(36).slice(2, 10),
    title: newTabTitle(),
    sql: "",
    savedId: null,
    catalog: "unity",
    schema: "default",
    limit: 1000,
    ...partial,
  };
}

function loadTabs(): EditorTab[] {
  try {
    const raw = window.localStorage.getItem(TABS_KEY);
    const parsed = raw ? (JSON.parse(raw) as EditorTab[]) : [];
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch {
    /* storage unavailable: start fresh */
  }
  return [makeTab()];
}

function storeTabs(tabs: EditorTab[]) {
  try {
    window.localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
  } catch {
    /* per-browser convenience only */
  }
}

/** "2 minutes ago (<1s)" — the run status next to the Run button. */
function runStamp(run: TabRun | undefined): string | null {
  if (!run?.result || run.running) return null;
  const took = run.result.duration_ms ?? 0;
  return `${formatRelative(run.finishedAt ?? Date.now())} (${took < 1000 ? "<1s" : formatDuration(took)})`;
}

function SqlEditorInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const completion = useCompletionData();
  const tree = useAsync(() => api.catalog.tree(), []);
  const compute = useAsync(api.integrations.compute, []);

  // Rendered client-only (see SqlEditorClient), so reading storage here is safe.
  const [tabs, setTabs] = useState<EditorTab[]>(loadTabs);
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id);
  const [runs, setRuns] = useState<Record<string, TabRun>>({});
  const [selection, setSelection] = useState<{ from: number; to: number }>({ from: 0, to: 0 });
  const [selRect, setSelRect] = useState<{ top: number; left: number } | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const polls = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [, setTick] = useState(0);

  const { size: sidebarWidth, handle: sidebarHandle } = useResizable(260, 180, 460, "x");
  const { size: editorHeight, handle: editorHandle } = useResizable(280, 120, 700, "y");

  const tab = tabs.find((t) => t.id === activeId) ?? tabs[0];
  const computeTarget = compute.data?.targets.find((target) => target.id === (tab.computeId || compute.data?.default_id));
  const catalogs = tree.data ?? [];
  const catalogSelection = catalogs.find((catalog) => catalog.name === tab.catalog) ?? catalogs[0];
  const catalogName = catalogSelection?.name ?? tab.catalog;
  const schemas = catalogSelection?.schemas ?? [];
  const schemaName = !catalogSelection ? tab.schema
    : schemas.includes(tab.schema) ? tab.schema : schemas.includes("default") ? "default" : schemas[0] ?? "";
  const run = runs[tab.id];
  // A selection belongs to one tab's text; drop it when switching tabs.
  const [selectionTab, setSelectionTab] = useState(tab.id);
  if (selectionTab !== tab.id) {
    setSelectionTab(tab.id);
    setSelection({ from: 0, to: 0 });
    setSelRect(null);
  }
  const running = !!run?.running;

  useEffect(() => storeTabs(tabs), [tabs]);
  // Keep "x minutes ago" fresh.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const current = polls.current;
    return () => Object.values(current).forEach(clearTimeout);
  }, []);

  const updateTab = useCallback((id: string, patch: Partial<EditorTab>) => {
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const openTab = useCallback((t: EditorTab) => {
    setTabs((prev) => [...prev, t]);
    setActiveId(t.id);
  }, []);

  const openTableQuery = (query: ReturnType<typeof tableQuery>) => {
    const existing = tabs.find((t) => t.tableQueryKey === query.tableQueryKey && !t.savedId);
    if (existing) setActiveId(existing.id);
    else openTab(makeTab(query));
  };

  // ?query=<saved id> opens that query (reusing its tab); ?sql= opens a new tab.
  const queryParam = searchParams.get("query");
  const sqlParam = searchParams.get("sql");
  const tableParam = searchParams.get("table");
  const catalogParam = searchParams.get("catalog");
  const schemaParam = searchParams.get("schema");
  const versionParam = searchParams.get("version");
  const newParam = searchParams.get("new") === "1";
  const [seenParams, setSeenParams] = useState("");
  const paramKey = searchParams.toString();
  if (paramKey !== seenParams) {
    setSeenParams(paramKey);
    if (queryParam) {
      const existing = tabs.find((t) => t.savedId === queryParam);
      if (existing) setActiveId(existing.id);
    } else if (tableParam && catalogParam && schemaParam && (versionParam === null || /^\d+$/.test(versionParam))) {
      openTableQuery(tableQuery(catalogParam, schemaParam, tableParam, versionParam ?? undefined));
    } else if (sqlParam || newParam) {
      openTab(makeTab({ sql: sqlParam ?? "" }));
    }
  }
  useEffect(() => {
    if (!queryParam) return;
    if (tabs.some((t) => t.savedId === queryParam)) return;
    api.sql
      .getSaved(queryParam)
      .then((saved) => {
        openTab(makeTab({ title: saved.name, sql: saved.sql, savedId: saved.id }));
        api.workspace
          .trackRecent({ kind: "query", object_id: saved.id, name: saved.name, href: `/sql-editor?query=${saved.id}` })
          .catch(() => {});
      })
      .catch(() => toast("Could not load that saved query", "danger"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryParam]);

  const poll = useCallback(
    (tabId: string, queryId: string) => {
      const tick = async () => {
        try {
          const next = await api.sql.status(queryId);
          const done = next.status !== "RUNNING";
          setRuns((prev) => ({ ...prev, [tabId]: { running: !done, result: next, finishedAt: done ? Date.now() : undefined } }));
          if (!done) polls.current[tabId] = setTimeout(tick, 400);
        } catch (err) {
          setRuns((prev) => ({ ...prev, [tabId]: { ...prev[tabId], running: false } }));
          toast(err instanceof Error ? err.message : "Lost track of the query", "danger");
        }
      };
      polls.current[tabId] = setTimeout(tick, 300);
    },
    [toast],
  );

  const selectedText = selection.to > selection.from ? tab.sql.slice(selection.from, selection.to) : "";

  const execute = useCallback(async () => {
    const text = (selectedText || tab.sql).trim();
    if (!text || running) return;
    clearTimeout(polls.current[tab.id]);
    setRuns((prev) => ({ ...prev, [tab.id]: { running: true, result: null } }));
    try {
      const started = await api.sql.execute({
        sql: text,
        limit: tab.limit,
        source: "editor",
        source_id: tab.savedId ?? undefined,
        catalog: catalogName || undefined,
        schema_name: schemaName || undefined,
        compute_id: tab.computeId || undefined,
      });
      const done = started.status !== "RUNNING";
      setRuns((prev) => ({ ...prev, [tab.id]: { running: !done, result: started, finishedAt: done ? Date.now() : undefined } }));
      if (!done) poll(tab.id, started.id);
    } catch (err) {
      setRuns((prev) => ({ ...prev, [tab.id]: { running: false, result: null } }));
      toast(err instanceof Error ? err.message : "Could not start the query", "danger");
    }
  }, [selectedText, tab, catalogName, schemaName, running, poll, toast]);

  const cancel = async () => {
    if (!run?.result) return;
    try {
      await api.sql.cancel(run.result.id);
      toast("Cancellation requested", "info");
    } catch {
      toast("Could not cancel the query", "danger");
    }
  };

  const save = async (asNew = false) => {
    try {
      if (tab.savedId && !asNew) {
        await api.sql.updateSaved(tab.savedId, { sql: tab.sql, name: tab.title });
        toast(`Saved “${tab.title}”`, "success");
      } else {
        const created = await api.sql.createSaved({ name: saveName.trim() || tab.title, sql: tab.sql });
        updateTab(tab.id, { savedId: created.id, title: created.name });
        toast(`Saved “${created.name}”`, "success");
      }
      setSaveOpen(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save", "danger");
    }
  };

  const rename = async () => {
    const name = saveName.trim();
    if (!name) return;
    updateTab(tab.id, { title: name });
    if (tab.savedId) {
      try {
        await api.sql.updateSaved(tab.savedId, { name });
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not rename", "danger");
      }
    }
    setRenameOpen(false);
  };

  const closeTab = (id: string) => {
    clearTimeout(polls.current[id]);
    setTabs((prev) => {
      const rest = prev.filter((t) => t.id !== id);
      const next = rest.length ? rest : [makeTab()];
      if (id === activeId) {
        const idx = prev.findIndex((t) => t.id === id);
        setActiveId(next[Math.max(0, Math.min(idx, next.length - 1))].id);
      }
      return next;
    });
  };

  const stamp = runStamp(run);
  const status = run?.result?.status;

  return (
    <div className="flex h-full min-h-0">
      <SchemaBrowser
        width={sidebarWidth}
        tree={tree}
        onQuery={(catalog, schema, table) => openTableQuery(tableQuery(catalog, schema, table))}
      />
      {sidebarHandle}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Query tabs */}
        <div className="flex shrink-0 items-end overflow-x-auto" style={{ borderBottom: "1px solid var(--border)", background: "var(--bg-secondary)" }}>
          {tabs.map((t) => {
            const active = t.id === tab.id;
            return (
              <div
                key={t.id}
                role="tab"
                aria-selected={active}
                onClick={() => setActiveId(t.id)}
                onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
                className="group flex h-9 max-w-[240px] shrink-0 cursor-pointer items-center gap-1.5 pl-3 pr-1.5"
                style={{
                  fontSize: 12,
                  background: active ? "var(--bg-primary)" : "transparent",
                  borderRight: "1px solid var(--border)",
                  boxShadow: active ? "inset 0 2px 0 var(--action-primary-bg)" : undefined,
                  color: active ? "var(--text-primary)" : "var(--text-secondary)",
                }}
                title={t.title}
              >
                <FileCode2 size={13} className="shrink-0" />
                <span className="truncate">{t.title}</span>
                {runs[t.id]?.running && <Spinner size={11} />}
                <button
                  type="button"
                  title="Close tab"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(t.id);
                  }}
                  className={`ml-0.5 rounded p-0.5 ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          <IconButton title="New query" className="mx-1 mb-1" onClick={() => openTab(makeTab({ catalog: tab.catalog, schema: tab.schema, computeId: tab.computeId }))}>
            <Plus size={14} />
          </IconButton>
        </div>

        {/* Toolbar: Run all (limit) | status | catalog.schema … kebab, save */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="flex">
            <Button
              variant="primary"
              icon={<Play size={13} />}
              onClick={execute}
              disabled={running || !tab.sql.trim()}
              style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
            >
              {selectedText ? "Run selected" : "Run all"} ({tab.limit})
            </Button>
            <Dropdown
              align="left"
              trigger={
                <Button
                  variant="primary"
                  title="Row limit"
                  aria-label="Row limit"
                  style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeft: "1px solid rgba(255,255,255,0.35)", paddingLeft: 6, paddingRight: 6 }}
                >
                  <ChevronDown size={13} />
                </Button>
              }
              items={LIMITS.map((l) => ({
                label: `${tab.limit === l.value ? "✓ " : ""}Limit ${l.label}`,
                onClick: () => updateTab(tab.id, { limit: l.value }),
              }))}
            />
          </div>
          {running && (
            <Button icon={<Square size={13} />} onClick={cancel}>
              Cancel
            </Button>
          )}
          <span className="flex items-center gap-1.5" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {running && (
              <>
                <Spinner size={13} /> Running…
              </>
            )}
            {stamp && status === "FINISHED" && (
              <>
                <CheckCircle2 size={14} style={{ color: "var(--text-success)" }} /> {stamp}
              </>
            )}
            {stamp && status === "FAILED" && (
              <>
                <XCircle size={14} style={{ color: "var(--text-danger)" }} /> {stamp}
              </>
            )}
          </span>

          <span className="flex items-center gap-0.5" title="Default catalog and schema for unqualified names">
            <Database size={13} style={{ color: "var(--text-secondary)" }} />
            <select
              aria-label="Catalog"
              value={catalogName}
              onChange={(e) => {
                const cat = catalogs.find((c) => c.name === e.target.value);
                updateTab(tab.id, { catalog: e.target.value, schema: cat?.schemas.includes("default") ? "default" : cat?.schemas[0] ?? "" });
              }}
              className="h-7 bg-transparent px-1 outline-none"
              style={{ fontSize: 12, color: "var(--text-primary)" }}
            >
              {(catalogs.length ? catalogs.map((c) => c.name) : [tab.catalog]).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <span style={{ color: "var(--text-secondary)" }}>.</span>
            <select
              aria-label="Schema"
              value={schemaName}
              onChange={(e) => updateTab(tab.id, { schema: e.target.value })}
              className="h-7 bg-transparent px-1 outline-none"
              style={{ fontSize: 12, color: "var(--text-primary)" }}
            >
              {(schemas.length ? schemas : [schemaName]).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </span>

          <span className="ml-auto flex items-center gap-1">
            <Dropdown trigger={
              <Button size="sm" title="SQL compute target" aria-label="SQL compute target" disabled={!compute.data || running}
                icon={<ComputeIcon kind={computeTarget?.kind ?? "local"} />}>
                {computeTarget?.name ?? (tab.computeId ? "Compute unavailable" : "Workspace default")}
                <ChevronDown size={12} />
              </Button>
            } items={[
              { label: "Workspace default", checked: !tab.computeId, onClick: () => updateTab(tab.id, { computeId: undefined }) },
              ...(compute.data?.targets ?? []).map((target) => ({
                label: target.name,
                icon: <ComputeIcon kind={target.kind} />,
                checked: target.id === tab.computeId,
                hint: COMPUTE_KINDS[target.kind],
                onClick: () => updateTab(tab.id, { computeId: target.id }),
              })),
              { label: "Manage compute targets", divider: true, onClick: () => router.push("/settings#compute-targets") },
            ]} />
            <Dropdown
              trigger={
                <IconButton title="More actions">
                  <MoreVertical size={15} />
                </IconButton>
              }
              items={[
                {
                  label: "Rename",
                  onClick: () => {
                    setSaveName(tab.title);
                    setRenameOpen(true);
                  },
                },
                {
                  label: "Save as new query",
                  onClick: () => {
                    setSaveName(`${tab.title} (copy)`);
                    setSaveOpen(true);
                  },
                },
                { label: "Open saved queries", onClick: () => router.push("/queries") },
                { label: "Close tab", onClick: () => closeTab(tab.id) },
              ]}
            />
            <IconButton
              title={tab.savedId ? "Save" : "Save query"}
              onClick={() => {
                if (tab.savedId) void save();
                else {
                  setSaveName(tab.title);
                  setSaveOpen(true);
                }
              }}
            >
              <Save size={15} />
            </IconButton>
          </span>
        </div>

        <div style={{ height: editorHeight }} className="relative min-h-0 shrink-0 overflow-hidden">
          <AiEditButton
            value={tab.sql}
            language="sql"
            selection={selection}
            selectionRect={selRect}
            onApply={(sql) => updateTab(tab.id, { sql })}
            surface="sql-editor"
            context={{ tables: completion.tables }}
            floating
          />
          <SqlEditor
            key={tab.id}
            value={tab.sql}
            onChange={(sql) => updateTab(tab.id, { sql })}
            onRun={execute}
            onSelectionChange={(s) => {
              setSelection({ from: s.from, to: s.to });
              setSelRect(s.rect);
            }}
            completion={completion}
            height="100%"
            placeholder="SELECT * FROM unity.default.my_table LIMIT 100"
          />
        </div>

        {editorHandle}

        <div className="min-h-0 flex-1 overflow-hidden">
          {!run?.result && !running && (
            <div className="flex h-full items-center justify-center px-6 text-center" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              Run a query (⌘↵) to see its results here. Select part of the text to run only that statement.
            </div>
          )}
          {running && !run?.result?.columns?.length && (
            <div className="flex h-full flex-col items-center justify-center gap-2" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              <Spinner size={20} />
              Executing on the Spark cluster…
            </div>
          )}
          {run?.result && run.result.status !== "RUNNING" && <ResultGrid key={run.result.id} result={run.result} />}
        </div>
      </div>

      <Modal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="Save query"
        footer={
          <>
            <Button onClick={() => setSaveOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => save(true)}>
              Save
            </Button>
          </>
        }
      >
        <Field label="Query name" required>
          <Input value={saveName} onChange={(e) => setSaveName(e.target.value)} autoFocus />
        </Field>
      </Modal>

      <Modal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename query"
        footer={
          <>
            <Button onClick={() => setRenameOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={rename} disabled={!saveName.trim()}>
              Rename
            </Button>
          </>
        }
      >
        <Field label="Name" required>
          <Input value={saveName} onChange={(e) => setSaveName(e.target.value)} autoFocus />
        </Field>
      </Modal>
    </div>
  );
}

function SchemaBrowser({ width, tree, onQuery }: {
  width: number;
  tree: ReturnType<typeof useAsync<Awaited<ReturnType<typeof api.catalog.tree>>>>;
  onQuery: (catalog: string, schema: string, table: string) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    if (!search.trim()) return tree.data ?? [];
    const needle = search.toLowerCase();
    return (tree.data ?? [])
      .map((cat) => ({ ...cat, schemas: cat.schemas.filter((s) => s.toLowerCase().includes(needle) || cat.name.toLowerCase().includes(needle)) }))
      .filter((cat) => cat.schemas.length > 0 || cat.name.toLowerCase().includes(needle));
  }, [tree.data, search]);

  return (
    <aside
      className="flex shrink-0 flex-col overflow-hidden"
      style={{ width, background: "var(--bg-secondary)", borderRight: "1px solid var(--border)" }}
    >
      <div className="flex items-center gap-2 px-2 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
        <span className="font-semibold" style={{ fontSize: 12 }}>
          Catalog
        </span>
        <IconButton title="Refresh" className="ml-auto" onClick={() => {
          tree.reload();
          setRefresh((value) => value + 1);
        }}>
          <RefreshCw size={13} />
        </IconButton>
      </div>
      <div className="px-2 py-2">
        <SearchInput value={search} onChange={setSearch} placeholder="Filter" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {tree.loading && <div className="px-3 py-2"><Spinner size={14} /></div>}
        {tree.error && (
          <div className="px-3 py-2" style={{ fontSize: 12, color: "var(--text-danger)" }}>
            {tree.error}
          </div>
        )}
        {filtered.map((cat) => (
          <div key={cat.name}>
            <div className="flex items-center gap-1.5 px-2 py-1" style={{ fontSize: 12, fontWeight: 600 }}>
              <Database size={13} style={{ color: "var(--action-icon-default)" }} />
              {cat.name}
            </div>
            {cat.schemas.map((schema) => {
              const key = JSON.stringify([cat.name, schema]);
              const open = !!expanded[key];
              return (
                <div key={key}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))}
                    className="flex w-full items-center gap-1 px-2 py-1 pl-4 text-left"
                    style={{ fontSize: 12, color: "var(--text-primary)" }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.background = "var(--table-row-hover)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = "transparent";
                    }}
                  >
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span className="truncate">{schema}</span>
                  </button>
                  {open && (
                    <SchemaTables
                      catalog={cat.name}
                      schema={schema}
                      refresh={refresh}
                      selectedTable={selectedTable}
                      onSelect={(key) => setSelectedTable((current) => current === key ? null : key)}
                      onQuery={onQuery}
                    />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </aside>
  );
}

function SchemaTables({ catalog, schema, refresh, selectedTable, onSelect, onQuery }: {
  catalog: string;
  schema: string;
  refresh: number;
  selectedTable: string | null;
  onSelect: (key: string) => void;
  onQuery: (catalog: string, schema: string, table: string) => void;
}) {
  const { data, error, loading, reload } = useAsync(() => api.catalog.objects(catalog, schema), [catalog, schema, refresh]);
  if (loading) return <div className="py-1 pl-9"><Spinner size={13} /></div>;
  if (error) return (
    <div className="px-2 py-1 pl-9 text-xs" style={{ color: "var(--text-danger)" }}>
      {error}{" "}
      <button type="button" className="text-[var(--link)] underline" onClick={reload}>Retry</button>
    </div>
  );
  if (!data?.tables.length) return <div className="px-2 py-1 pl-9 text-xs" style={{ color: "var(--text-secondary)" }}>No tables</div>;

  return data.tables.map((table) => {
    const key = JSON.stringify([catalog, schema, table.name]);
    const selected = selectedTable === key;
    return (
      <div key={key}>
        <button
          type="button"
          aria-expanded={selected}
          onClick={() => onSelect(key)}
          className="flex w-full items-center gap-1.5 px-2 py-1 pl-8 text-left text-xs hover:bg-[var(--table-row-hover)]"
          style={{ color: "var(--text-secondary)", background: selected ? "var(--table-row-hover)" : undefined }}
        >
          {selected ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />}
          <Table2 size={12} className="shrink-0" />
          <span className="truncate">{table.name}</span>
        </button>
        {selected && (
          <div className="py-1 pr-2 pl-[62px] text-xs" style={{ color: "var(--text-secondary)" }}>
            <Button size="sm" variant="tertiary" className="-ml-2" onClick={() => onQuery(catalog, schema, table.name)}>
              Open query
            </Button>
            {table.columns?.length
              ? <ColumnNames columns={table.columns} />
              : <TableColumns fullName={`${catalog}.${schema}.${table.name}`} refresh={refresh} />}
          </div>
        )}
      </div>
    );
  });
}

function TableColumns({ fullName, refresh }: { fullName: string; refresh: number }) {
  const { data, loading } = useAsync(() => api.catalog.table(fullName), [fullName, refresh]);
  if (loading) return <Spinner size={12} />;
  if (!data?.columns?.length) return <div className="py-0.5">Column details unavailable</div>;
  return <ColumnNames columns={data.columns} />;
}

function ColumnNames({ columns }: { columns: UCColumn[] }) {
  return columns.map((column) => (
    <div key={column.name} className="flex justify-between gap-2 py-0.5">
      <span className="truncate" title={column.name}>{column.name}</span>
      <span className="truncate" title={column.type_text}>{column.type_text ?? column.type_name}</span>
    </div>
  ));
}

// Open tabs live in this browser's storage, so the editor renders on the client only.
const SqlEditorClient = dynamic(() => Promise.resolve(SqlEditorInner), {
  ssr: false,
  loading: () => (
    <div className="p-6">
      <Spinner />
    </div>
  ),
});

export default function SqlEditorPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <SqlEditorClient />
    </Suspense>
  );
}
