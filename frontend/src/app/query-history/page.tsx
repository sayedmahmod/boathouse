"use client";

import {
  Ban,
  Bell,
  CircleCheck,
  CircleX,
  Copy,
  Database,
  FileCode2,
  History,
  LayoutDashboard,
  Loader2,
  NotebookText,
  RefreshCw,
  SquareTerminal,
  Upload,
  Waypoints,
  Workflow,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useState } from "react";

import { Button, DataTable, EmptyState, ErrorBanner, IconButton, SearchInput, Select, Skeleton, useToast } from "@/components/ui";
import { CLUSTER_NAME } from "@/components/compute/cluster";
import { api } from "@/lib/api";
import { formatDateTime, formatDuration, formatNumber } from "@/lib/format";
import type { HistoryEntry } from "@/lib/types";
import { useAsync, useInterval } from "@/lib/useAsync";

const RANGES: { value: string; label: string; hours: number | null }[] = [
  { value: "1h", label: "Last 1 hour", hours: 1 },
  { value: "24h", label: "Last 24 hours", hours: 24 },
  { value: "7d", label: "Last 7 days", hours: 24 * 7 },
  { value: "14d", label: "Last 14 days", hours: 24 * 14 },
  { value: "30d", label: "Last 30 days", hours: 24 * 30 },
  { value: "all", label: "All time", hours: null },
];

const SOURCES: Record<string, { label: string; icon: React.ReactNode }> = {
  editor: { label: "SQL editor", icon: <SquareTerminal size={13} /> },
  notebook: { label: "Notebook", icon: <NotebookText size={13} /> },
  job: { label: "Job", icon: <Workflow size={13} /> },
  pipeline: { label: "Pipeline", icon: <Waypoints size={13} /> },
  dashboard: { label: "Dashboard", icon: <LayoutDashboard size={13} /> },
  alert: { label: "Alert", icon: <Bell size={13} /> },
  catalog: { label: "Catalog Explorer", icon: <Database size={13} /> },
  ingestion: { label: "Data ingestion", icon: <Upload size={13} /> },
};

/** Link to the object that issued a statement, from its history source id. */
function sourceHref(row: HistoryEntry): string | null {
  const id = row.source_id ?? "";
  if (!id) return null;
  switch (row.source) {
    case "notebook": {
      const [nid, cell] = id.split(":");
      return `/notebooks/${nid}${cell ? `#cell-${cell}` : ""}`;
    }
    case "job": {
      const [, runId] = id.split(":");
      return runId ? `/job-runs/${runId}` : `/jobs/${id.split(":")[0]}`;
    }
    case "dashboard":
      return `/dashboards/${id}`;
    case "pipeline":
      return `/pipelines/${id}`;
    case "alert":
      return `/alerts/${id}`;
    default:
      return null;
  }
}

function StatusIcon({ status, size = 15 }: { status: string; size?: number }) {
  if (status === "FINISHED") return <CircleCheck size={size} style={{ color: "var(--text-success)" }} aria-label="Finished" />;
  if (status === "FAILED") return <CircleX size={size} style={{ color: "var(--text-danger)" }} aria-label="Failed" />;
  if (status === "RUNNING") return <Loader2 size={size} className="animate-spin" style={{ color: "var(--action-primary-bg)" }} aria-label="Running" />;
  return <Ban size={size} style={{ color: "var(--text-secondary)" }} aria-label={status.toLowerCase()} />;
}

const statusLabel = (s: string) => (s === "FINISHED" ? "Finished" : s === "FAILED" ? "Failed" : s === "RUNNING" ? "Running" : s.charAt(0) + s.slice(1).toLowerCase());

export default function QueryHistoryPage() {
  const [range, setRange] = useState("7d");
  const [status, setStatus] = useState("all");
  const [source, setSource] = useState("all");
  const [type, setType] = useState("all");
  const [minDuration, setMinDuration] = useState("0");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<HistoryEntry | null>(null);
  // Cut-off of the date-range filter, fixed when the range or a refresh changes it.
  const [since, setSince] = useState<string | undefined>(() => new Date(Date.now() - 7 * 24 * 3600_000).toISOString());

  const pickRange = (value: string) => {
    setRange(value);
    const hours = RANGES.find((r) => r.value === value)?.hours ?? null;
    setSince(hours ? new Date(Date.now() - hours * 3600_000).toISOString() : undefined);
  };

  const history = useAsync(
    () => api.sql.history({ limit: 500, status, search, source, since, minDurationMs: Number(minDuration) }),
    [status, search, source, since, minDuration],
  );

  useInterval(() => {
    if ((history.data ?? []).some((h) => h.status === "RUNNING")) history.reload();
  }, 2000);

  const types = [...new Set((history.data ?? []).map((h) => h.statement_type).filter(Boolean) as string[])].sort();
  const rows = (history.data ?? []).filter((h) => type === "all" || h.statement_type === type);

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto pb-10">
        <div className="flex items-center justify-between px-6 pb-3 pt-5">
          <h1 className="font-semibold" style={{ fontSize: 20 }}>
            Query history
          </h1>
          <Button icon={<RefreshCw size={14} />} onClick={() => pickRange(range)}>
            Refresh
          </Button>
        </div>

        <div className="px-6">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Select value={range} onChange={pickRange} ariaLabel="Date range" className="w-40" options={RANGES.map((r) => ({ value: r.value, label: r.label }))} />
            <Select
              value={status}
              onChange={setStatus}
              ariaLabel="Status"
              className="w-36"
              options={[
                { value: "all", label: "Status" },
                { value: "finished", label: "Finished" },
                { value: "failed", label: "Failed" },
                { value: "running", label: "Running" },
                { value: "canceled", label: "Canceled" },
              ]}
            />
            <Select
              value={source}
              onChange={setSource}
              ariaLabel="Source"
              className="w-40"
              options={[{ value: "all", label: "Source" }, ...Object.entries(SOURCES).map(([k, v]) => ({ value: k, label: v.label }))]}
            />
            <Select
              value={type}
              onChange={setType}
              ariaLabel="Statement type"
              className="w-36"
              options={[{ value: "all", label: "Statement" }, ...types.map((t) => ({ value: t, label: t }))]}
            />
            <Select
              value={minDuration}
              onChange={setMinDuration}
              ariaLabel="Duration"
              className="w-36"
              options={[
                { value: "0", label: "Duration" },
                { value: "1000", label: "≥ 1 second" },
                { value: "10000", label: "≥ 10 seconds" },
                { value: "60000", label: "≥ 1 minute" },
              ]}
            />
            <SearchInput value={search} onChange={setSearch} placeholder="Filter queries" className="w-64" />
          </div>

          {history.loading && !history.data && <Skeleton style={{ height: 200 }} />}
          {history.error && <ErrorBanner message={history.error} onRetry={history.reload} />}

          {history.data && rows.length === 0 && (
            <EmptyState icon={<History size={28} />} title="No queries match" description="Statements run in this range and with these filters show up here." />
          )}

          {rows.length > 0 && (
            <>
              <DataTable
                dense
                rows={rows}
                keyOf={(row) => row.id}
                onRowClick={(row) => setSelected(row)}
                selectedKey={selected?.id}
                columns={[
                  {
                    key: "query",
                    header: "Query",
                    render: (row) => (
                      <span className="flex min-w-0 items-center gap-2">
                        <StatusIcon status={row.status} />
                        <span className="mono truncate" style={{ fontSize: 12, maxWidth: selected ? 340 : 560 }} title={row.sql}>
                          {row.sql.replace(/\s+/g, " ")}
                        </span>
                      </span>
                    ),
                  },
                  { key: "started", header: "Started at", width: 170, render: (row) => formatDateTime(row.started_at) },
                  { key: "duration", header: "Duration", align: "right", width: 90, render: (row) => formatDuration(row.duration_ms) },
                  {
                    key: "source",
                    header: "Source",
                    width: 160,
                    render: (row) => {
                      const meta = SOURCES[row.source] ?? { label: row.source, icon: <FileCode2 size={13} /> };
                      return (
                        <span className="inline-flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                          {meta.icon}
                          {meta.label}
                        </span>
                      );
                    },
                  },
                  { key: "type", header: "Statement", width: 100, render: (row) => <span style={{ color: "var(--text-secondary)" }}>{row.statement_type ?? ""}</span> },
                  { key: "rows", header: "Rows", align: "right", width: 80, render: (row) => (row.row_count === null || row.row_count === undefined ? "" : formatNumber(row.row_count)) },
                  { key: "compute", header: "Compute", width: 110, render: () => <span style={{ color: "var(--text-secondary)" }}>{CLUSTER_NAME}</span> },
                ]}
              />
              <div className="mt-2" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {formatNumber(rows.length)} {rows.length === 1 ? "query" : "queries"}
                {history.data && history.data.length >= 500 ? " (latest 500 shown — narrow the filters to see older ones)" : ""}
              </div>
            </>
          )}
        </div>
      </div>

      {selected && <QueryDetails row={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function QueryDetails({ row, onClose }: { row: HistoryEntry; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const lines = row.sql.split("\n");
  const shown = expanded ? row.sql : lines.slice(0, 8).join("\n");
  const href = sourceHref(row);
  const meta = SOURCES[row.source] ?? { label: row.source, icon: <FileCode2 size={13} /> };

  const copy = (text: string, what: string) =>
    navigator.clipboard?.writeText(text).then(
      () => toast(`${what} copied`, "success"),
      () => toast(text, "info"),
    );

  return (
    <aside className="fixed inset-y-12 right-0 bottom-0 z-30 flex w-full max-w-[26rem] shrink-0 flex-col overflow-y-auto shadow-xl xl:static xl:z-auto xl:w-[380px] xl:shadow-none" style={{ borderLeft: "1px solid var(--border)", background: "var(--bg-primary)" }} aria-label="Query details">
      <div className="flex items-center gap-2 px-4 pt-3">
        <StatusIcon status={row.status} size={16} />
        <span className="font-semibold" style={{ fontSize: 14 }}>
          {statusLabel(row.status)}
        </span>
        <span className="ml-auto" />
        <IconButton title="Close" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      <div className="px-4 pb-3" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        Compute: {CLUSTER_NAME}
      </div>

      <div className="mx-4 rounded-[6px]" style={{ border: "1px solid var(--border)" }}>
        <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: "1px solid var(--border)", background: "var(--bg-secondary)" }}>
          <span className="mono truncate font-semibold" style={{ fontSize: 12 }}>
            ID: {row.id}
          </span>
          <IconButton title="Copy query ID" onClick={() => copy(row.id, "Query ID")}>
            <Copy size={13} />
          </IconButton>
        </div>
        <pre className="mono overflow-x-auto whitespace-pre-wrap px-3 py-2" style={{ fontSize: 12, margin: 0 }}>
          {shown}
        </pre>
        {lines.length > 8 && (
          <button className="px-3 pb-2" style={{ fontSize: 12, color: "var(--link)" }} onClick={() => setExpanded(!expanded)}>
            {expanded ? "Show less" : `…${lines.length - 8} more lines`}
          </button>
        )}
      </div>

      {row.error && (
        <pre className="mono mx-4 mt-3 overflow-x-auto whitespace-pre-wrap rounded-[6px] p-3" style={{ fontSize: 12, background: "var(--bg-danger)", margin: undefined }}>
          {row.error}
        </pre>
      )}

      <div className="mx-4 mt-3 grid grid-cols-2 gap-2">
        {[
          ["Rows returned", row.row_count === null || row.row_count === undefined ? "—" : formatNumber(row.row_count)],
          ["Statement type", row.statement_type ?? "—"],
          ["Tables read", formatNumber(row.referenced_tables.length)],
          ["Duration", formatDuration(row.duration_ms)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-[6px] px-3 py-2" style={{ border: "1px solid var(--border)" }}>
            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{label}</div>
            <div className="font-semibold" style={{ fontSize: 14 }}>
              {value}
            </div>
          </div>
        ))}
      </div>

      <Section title="Query wall-clock duration">
        <div className="flex justify-between" style={{ fontSize: 13 }}>
          <span>Total wall-clock duration</span>
          <span className="font-semibold">{formatDuration(row.duration_ms)}</span>
        </div>
        <div className="mt-1 h-1.5 rounded-full" style={{ background: row.status === "FAILED" ? "var(--text-danger)" : "var(--action-primary-bg)" }} />
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1" style={{ fontSize: 13 }}>
          <dt style={{ color: "var(--text-secondary)" }}>Start time</dt>
          <dd className="text-right">{formatDateTime(row.started_at)}</dd>
          <dt style={{ color: "var(--text-secondary)" }}>End time</dt>
          <dd className="text-right">{row.ended_at ? formatDateTime(row.ended_at) : "—"}</dd>
        </dl>
      </Section>

      <Section title="Query source">
        <span className="inline-flex items-center gap-1.5" style={{ fontSize: 13 }}>
          {meta.icon}
          {href ? <Link href={href}>{meta.label}</Link> : meta.label}
          {row.source_id && row.source !== "editor" && (
            <span className="mono truncate" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
              {row.source_id.split(":")[0].slice(0, 12)}
            </span>
          )}
        </span>
      </Section>

      {row.referenced_tables.length > 0 && (
        <Section title="Tables">
          <div className="flex flex-col gap-1" style={{ fontSize: 13 }}>
            {row.referenced_tables.map((t) => {
              const [c, s, ...rest] = t.split(".");
              return rest.length ? (
                <Link key={t} href={`/catalog/${encodeURIComponent(c)}/${encodeURIComponent(s)}/${encodeURIComponent(rest.join("."))}`} className="mono">
                  {t}
                </Link>
              ) : (
                <span key={t} className="mono">
                  {t}
                </span>
              );
            })}
          </div>
        </Section>
      )}

      <div className="mt-auto flex gap-2 p-4">
        <Button className="flex-1" onClick={() => copy(row.sql, "Query text")}>
          Copy query
        </Button>
        <Button variant="primary" className="flex-1" onClick={() => router.push(`/sql-editor?sql=${encodeURIComponent(row.sql)}`)}>
          Open in SQL editor
        </Button>
      </div>
    </aside>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-4 mt-4 pt-3" style={{ borderTop: "1px solid var(--border)" }}>
      <div className="mb-2 font-semibold" style={{ fontSize: 13 }}>
        {title}
      </div>
      {children}
    </div>
  );
}
