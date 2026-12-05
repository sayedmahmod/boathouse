"use client";

import { PlayCircle, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useMemo, useState } from "react";

import {
  JobsPipelinesHeader,
  errorCode,
  formatStart,
  KindLabel,
  launchedLabel,
  outcomeOf,
  RunStatusText,
  type RunKind,
} from "@/components/jobs/JobsPipelinesHeader";
import { Button, DataTable, EmptyState, ErrorBanner, SearchInput, SegmentedControl, Select, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { useAsync, useInterval } from "@/lib/useAsync";

/** One row of the unified runs list (job runs and pipeline updates). */
interface RunRow {
  kind: RunKind;
  id: string;
  ownerId: string;
  name: string;
  number: number;
  startedAt: string;
  durationMs?: number;
  status: string;
  launched: string;
  error?: string | null;
  params?: Record<string, string>;
  href: string;
  ownerHref: string;
}

export default function RunsPage() {
  const router = useRouter();
  const [kind, setKind] = useState<"all" | RunKind>("all");
  const [owner, setOwner] = useState("all");
  const [status, setStatus] = useState("all");
  const [runId, setRunId] = useState("");

  const jobs = useAsync(() => api.jobs.list(), []);
  const pipelines = useAsync(() => api.pipelines.list(), []);
  const jobRuns = useAsync(() => api.jobs.allRuns(200), []);
  const updates = useAsync(
    async () => {
      const list = pipelines.data ?? [];
      const all = await Promise.all(list.map((p) => api.pipelines.updates(p.id, 50).catch(() => [])));
      return all.flat().map((u) => ({ ...u, pipeline_name: u.pipeline_name ?? list.find((p) => p.id === u.pipeline_id)?.name }));
    },
    [pipelines.data],
  );

  const rows: RunRow[] = useMemo(
    () =>
      [
        ...(jobRuns.data ?? []).map(
          (r): RunRow => ({
            kind: "job",
            id: r.id,
            ownerId: r.job_id,
            name: r.job_name ?? r.job_id,
            number: r.run_number,
            startedAt: r.started_at,
            durationMs: r.duration_ms,
            status: r.status,
            launched: launchedLabel(r.trigger),
            error: r.error ?? r.end_state_message,
            params: r.trigger_params,
            href: `/job-runs/${r.id}`,
            ownerHref: `/jobs/${r.job_id}`,
          }),
        ),
        ...(updates.data ?? []).map(
          (u): RunRow => ({
            kind: "pipeline",
            id: u.id,
            ownerId: u.pipeline_id,
            name: u.pipeline_name ?? u.pipeline_id,
            number: u.update_number,
            startedAt: u.started_at,
            durationMs: u.duration_ms,
            status: u.status,
            launched: launchedLabel(u.cause),
            error: u.error,
            href: `/pipelines/${u.pipeline_id}/updates/${u.id}`,
            ownerHref: `/pipelines/${u.pipeline_id}`,
          }),
        ),
      ].sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? "")),
    [jobRuns.data, updates.data],
  );

  useInterval(() => {
    if (rows.some((r) => outcomeOf(r.status) === "running" || outcomeOf(r.status) === "pending")) {
      jobRuns.reload();
      updates.reload();
    }
  }, 3000);

  const needle = runId.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      (kind === "all" || r.kind === kind) &&
      (owner === "all" || `${r.kind}:${r.ownerId}` === owner) &&
      (status === "all" || outcomeOf(r.status) === status) &&
      (!needle || r.id.toLowerCase().startsWith(needle) || String(r.number) === needle),
  );

  const ownerOptions = [
    { value: "all", label: "Name" },
    ...(jobs.data ?? []).map((j) => ({ value: `job:${j.id}`, label: j.name })),
    ...(pipelines.data ?? []).map((p) => ({ value: `pipeline:${p.id}`, label: p.name })),
  ];

  const loading = !jobRuns.data && jobRuns.loading;

  return (
    <div className="pb-10">
      <JobsPipelinesHeader
        active="runs"
        actions={
          <Button
            icon={<RefreshCw size={14} />}
            onClick={() => {
              jobRuns.reload();
              updates.reload();
            }}
          >
            Refresh
          </Button>
        }
      />

      <div className="px-6 pt-4">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Select value={owner} onChange={setOwner} ariaLabel="Filter by job or pipeline" className="w-48" options={ownerOptions} />
          <SegmentedControl
            value={kind}
            onChange={(v) => setKind(v as "all" | RunKind)}
            options={[
              { value: "all", label: "All" },
              { value: "job", label: "Jobs" },
              { value: "pipeline", label: "Pipelines" },
            ]}
          />
          <Select
            value={status}
            onChange={setStatus}
            ariaLabel="Filter by run status"
            className="w-40"
            options={[
              { value: "all", label: "Run status" },
              { value: "success", label: "Succeeded" },
              { value: "failed", label: "Failed" },
              { value: "running", label: "Running" },
              { value: "canceled", label: "Canceled" },
              { value: "pending", label: "Queued" },
            ]}
          />
          <SearchInput value={runId} onChange={setRunId} placeholder="Run ID" className="w-44" />
        </div>

        {loading && <Skeleton style={{ height: 240 }} />}
        {jobRuns.error && <ErrorBanner message={jobRuns.error} onRetry={jobRuns.reload} />}

        {!loading && rows.length === 0 && (
          <EmptyState icon={<PlayCircle size={28} />} title="No runs yet" description="Run a job or start a pipeline update and it appears here." />
        )}

        {rows.length > 0 && (
          <>
            <RunsOverview rows={filtered} />
            <DataTable
              dense
              rows={filtered}
              keyOf={(r) => `${r.kind}-${r.id}`}
              onRowClick={(r) => router.push(r.href)}
              emptyMessage="No runs match the filters."
              columns={[
                {
                  key: "start",
                  header: "Start time",
                  width: 190,
                  render: (r) => (
                    <Link href={r.href} onClick={(e) => e.stopPropagation()}>
                      {formatStart(r.startedAt)}
                    </Link>
                  ),
                },
                {
                  key: "name",
                  header: "Name",
                  render: (r) => (
                    <Link href={r.ownerHref} onClick={(e) => e.stopPropagation()} style={{ color: "var(--text-primary)" }}>
                      {r.name}
                    </Link>
                  ),
                },
                { key: "type", header: "Type", width: 110, render: (r) => <KindLabel kind={r.kind} /> },
                { key: "launched", header: "Launched", width: 130, render: (r) => r.launched },
                { key: "duration", header: "Duration", width: 100, align: "right", render: (r) => formatDuration(r.durationMs) },
                { key: "status", header: "Status", width: 130, render: (r) => <RunStatusText status={r.status} /> },
                {
                  key: "error",
                  header: "Error code",
                  width: 210,
                  render: (r) => (
                    <span className="block truncate" title={r.error ?? ""}>
                      {errorCode(r.error, r.status)}
                    </span>
                  ),
                },
                {
                  key: "params",
                  header: "Run parameters",
                  width: 180,
                  render: (r) => (
                    <span className="mono block truncate" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                      {r.params && Object.keys(r.params).length
                        ? Object.entries(r.params)
                            .map(([k, v]) => `${k}=${v}`)
                            .join(", ")
                        : ""}
                    </span>
                  ),
                },
              ]}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** Finished runs per day as stacked bars, plus the top error codes. */
function RunsOverview({ rows }: { rows: RunRow[] }) {
  const days = useMemo(() => {
    const byDay = new Map<string, { failed: number; skipped: number; succeeded: number }>();
    const today = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      byDay.set(d.toISOString().slice(0, 10), { failed: 0, skipped: 0, succeeded: 0 });
    }
    for (const r of rows) {
      const bucket = byDay.get(new Date(r.startedAt).toISOString().slice(0, 10));
      if (!bucket) continue;
      const o = outcomeOf(r.status);
      if (o === "success") bucket.succeeded++;
      else if (o === "failed") bucket.failed++;
      else if (o === "canceled") bucket.skipped++;
    }
    return [...byDay.entries()];
  }, [rows]);

  const errors = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const code = errorCode(r.error, r.status);
      if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [rows]);

  const max = Math.max(1, ...days.map(([, d]) => d.failed + d.skipped + d.succeeded));
  const totalErrors = errors.reduce((n, [, c]) => n + c, 0);
  const colors = { failed: "var(--text-danger)", skipped: "var(--text-secondary)", succeeded: "var(--text-success)" };

  return (
    <div className="mb-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div>
        <div className="flex h-36 items-end gap-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
          {days.map(([day, d]) => {
            const total = d.failed + d.skipped + d.succeeded;
            return (
              <div
                key={day}
                className="flex flex-1 flex-col justify-end"
                style={{ height: "100%" }}
                title={`${day}: ${d.succeeded} succeeded, ${d.failed} failed, ${d.skipped} skipped`}
              >
                {(["failed", "skipped", "succeeded"] as const).map((k) =>
                  d[k] ? <div key={k} style={{ height: `${(d[k] / max) * 100}%`, background: colors[k], opacity: 0.85 }} /> : null,
                )}
                {total === 0 && <div style={{ height: 1 }} />}
              </div>
            );
          })}
        </div>
        <div className="mt-1 flex justify-between" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
          <span>{new Date(days[0][0]).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
          <span>{new Date(days[days.length - 1][0]).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
        </div>
        <div className="mt-2 flex gap-4" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          {(["failed", "skipped", "succeeded"] as const).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span style={{ width: 10, height: 10, background: colors[k], display: "inline-block" }} />
              {k[0].toUpperCase() + k.slice(1)}
            </span>
          ))}
        </div>
      </div>
      <div style={{ fontSize: 13 }}>
        <div className="mb-2">
          <span className="font-semibold">Top 5 error codes</span>{" "}
          <span style={{ color: "var(--text-secondary)" }}>
            ({totalErrors} error{totalErrors === 1 ? "" : "s"})
          </span>
        </div>
        {errors.length === 0 && <div style={{ color: "var(--text-secondary)" }}>No failed runs in this view.</div>}
        {errors.map(([code, count]) => (
          <div key={code} className="mb-2">
            <div className="flex justify-between gap-2">
              <span className="truncate">{code}</span>
              <span>{count}</span>
            </div>
            <div style={{ height: 3, background: "var(--action-primary-bg)", width: `${(count / errors[0][1]) * 100}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}
