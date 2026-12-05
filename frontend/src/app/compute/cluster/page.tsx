"use client";

import { Download, ExternalLink, MoreVertical, RefreshCw, RotateCcw } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useEffect, useRef, useState } from "react";

import { Chart, type ChartDatum } from "@/components/charts/Chart";
import { CLUSTER_NAME, DetailList, StateDot, clusterState, clusterStateLabel, runtimeLabel } from "@/components/compute/cluster";
import { PageHeader } from "@/components/shell/PageHeader";
import {
  Badge,
  Button,
  DataTable,
  Dropdown,
  ErrorBanner,
  IconButton,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
  Spinner,
  StatusBadge,
  Tabs,
  useToast,
  type Tone,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatBytes, formatDateTime, formatMB, formatNumber, formatRelative } from "@/lib/format";
import type { AttachedNotebook, ClusterOverview, ComputeSample } from "@/lib/types";
import { useAsync, useInterval } from "@/lib/useAsync";

const TABS = ["configuration", "notebooks", "event-log", "spark-ui", "driver-logs", "metrics", "apps"] as const;
const muted = { color: "var(--text-secondary)" } as const;

type AsyncList<T> = { data: T[] | null; error: string | null; reload: () => void };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="lh-card p-4">
      <h2 className="mb-3 font-semibold" style={{ fontSize: 14 }}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------ Configuration */

function ConfigurationTab({ data }: { data: ClusterOverview }) {
  const config = useAsync(() => api.config(), []);
  const metrics = useAsync(() => api.compute.metrics(2), []);
  const [advanced, setAdvanced] = useState(false);
  const master = data.master;
  const driver = metrics.data?.samples.at(-1)?.driver;
  const worker = master.workers[0];

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex flex-col gap-4">
        <Section title="Performance">
          <DetailList
            items={[
              ["Runtime", runtimeLabel(data)],
              ["Cluster mode", master.alive_workers > 0 ? "Multi node (Spark standalone)" : "Single node"],
              [
                "Driver",
                driver
                  ? `Spark Connect server · local mode · ${formatNumber(driver.cores)} cores · ${formatBytes(driver.storage_max)} storage memory`
                  : "Spark Connect server (driver UI not reachable)",
              ],
              ["Worker type", worker ? `${formatNumber(worker.cores)} cores · ${formatMB(worker.memory_mb)}` : "—"],
              ["Workers", master.reachable ? formatNumber(master.alive_workers) : "Master unreachable"],
              ["Total worker capacity", master.reachable ? `${formatNumber(master.cores_total)} cores · ${formatMB(master.memory_total_mb)}` : "—"],
              ["Terminate after", "Never (always-on standalone cluster)"],
            ]}
          />
        </Section>
        <Section title="Connection">
          <DetailList
            items={[
              ["Spark Connect", <span key="sc" className="mono">{data.connect.remote}</span>],
              ["Master URL", <span key="m" className="mono">{master.master_url ?? "—"}</span>],
              ["Unity Catalog", <span key="uc" className="mono">{config.data?.unity_catalog_url ?? "—"}</span>],
              ["Warehouse root", <span key="w" className="mono">{config.data?.warehouse_root ?? "—"}</span>],
            ]}
          />
        </Section>
        <section className="lh-card">
          <button
            className="flex w-full items-center justify-between px-4 py-3 text-left font-semibold"
            style={{ fontSize: 14 }}
            aria-expanded={advanced}
            onClick={() => setAdvanced((v) => !v)}
          >
            Advanced options
            <span style={{ ...muted, fontSize: 12, fontWeight: 400 }}>{advanced ? "Hide" : "Show"}</span>
          </button>
          {advanced && config.data && (
            <div className="px-4 pb-4">
              <h3 className="mb-2 font-medium" style={{ fontSize: 13 }}>
                Workspace settings
              </h3>
              <pre className="mono overflow-x-auto rounded p-3" style={{ fontSize: 12, background: "var(--bg-secondary)" }}>
                {Object.entries(config.data)
                  .map(([k, v]) => `${k} ${String(v)}`)
                  .join("\n")}
              </pre>
            </div>
          )}
        </section>
      </div>
      <div className="flex flex-col gap-4">
        <Section title="Services">
          <div className="flex flex-col gap-2" style={{ fontSize: 13 }}>
            {[
              ["Spark Connect", data.connect.reachable, data.connect.reachable ? `v${data.connect.version}` : data.connect.error],
              ["Spark master", master.reachable, master.reachable ? master.status : master.error],
              ["Spark worker", data.worker.reachable, data.worker.reachable ? "Reachable" : data.worker.error],
            ].map(([name, ok, detail]) => (
              <div key={String(name)} className="flex items-center justify-between gap-2">
                <span>{name}</span>
                <Badge tone={ok ? "success" : "danger"}>{ok ? "Healthy" : "Unreachable"}</Badge>
                <span className="sr-only">{String(detail ?? "")}</span>
              </div>
            ))}
          </div>
        </Section>
        <Section title="Tags">
          <div className="flex flex-wrap gap-1.5">
            <Badge>Source: Spark standalone</Badge>
            <Badge>ClusterName: {CLUSTER_NAME}</Badge>
            {(metrics.data?.containers ?? []).map((c) => (
              <Badge key={c}>Container: {c}</Badge>
            ))}
          </div>
        </Section>
        <Section title="Spark UIs">
          <div className="flex flex-col gap-1.5" style={{ fontSize: 13 }}>
            {Object.entries({ "Driver UI": data.links.driver_ui, "Master UI": data.links.master_ui, "Worker UI": data.links.worker_ui }).map(([label, href]) => (
              <a key={label} href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5">
                {label} <ExternalLink size={11} />
              </a>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Notebooks */

function NotebooksTab({ notebooks }: { notebooks: AsyncList<AttachedNotebook> }) {
  const toast = useToast();

  const detach = async (id: string, name: string) => {
    try {
      await api.notebooks.restartKernel(id);
      toast(`Detached “${name}”. Its Python state was cleared.`, "success");
      notebooks.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not detach", "danger");
    }
  };

  if (notebooks.error) return <ErrorBanner message={notebooks.error} onRetry={notebooks.reload} />;
  if (!notebooks.data) return <Skeleton style={{ height: 140 }} />;
  return (
    <div className="lh-card overflow-hidden">
      <DataTable
        rows={notebooks.data}
        keyOf={(row) => row.id}
        emptyMessage="No notebooks are attached. A notebook attaches when it runs its first Python cell."
        columns={[
          {
            key: "name",
            header: "Notebook",
            render: (row) => (
              <Link href={`/notebooks/${row.id}`} style={{ color: "var(--link)" }} className="hover:underline">
                {row.name}
              </Link>
            ),
          },
          { key: "status", header: "Status", width: 120, render: (row) => <Badge tone={row.status === "busy" ? "info" : "success"}>{row.status === "busy" ? "Running" : "Idle"}</Badge> },
          { key: "count", header: "Commands run", width: 130, align: "right", render: (row) => formatNumber(row.execution_count) },
          { key: "attached", header: "Attached", width: 170, render: (row) => <span style={muted}>{formatDateTime(row.attached_at)}</span> },
          { key: "last", header: "Last activity", width: 140, render: (row) => <span style={muted}>{formatRelative(row.last_used_at)}</span> },
          {
            key: "detach",
            header: "",
            width: 90,
            align: "right",
            render: (row) => (
              <Button size="sm" onClick={() => void detach(row.id, row.name)}>
                Detach
              </Button>
            ),
          },
        ]}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- Event log */

const EVENT_TONES: Record<string, Tone> = {
  RUNNING: "success",
  DRIVER_HEALTHY: "success",
  WORKERS_ADDED: "info",
  MONITORING_STARTED: "neutral",
  RESTARTING: "warning",
  WORKERS_LOST: "danger",
  DRIVER_NOT_RESPONDING: "danger",
  RESTART_FAILED: "danger",
};

function EventLogTab() {
  const events = useAsync(() => api.compute.events(500), []);
  const [type, setType] = useState("all");
  useInterval(() => events.reload(), 15000);
  if (events.error) return <ErrorBanner message={events.error} onRetry={events.reload} />;
  if (!events.data) return <Skeleton style={{ height: 140 }} />;
  const types = Array.from(new Set(events.data.map((e) => e.type))).sort();
  const rows = events.data.filter((e) => type === "all" || e.type === type);
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <Select
          ariaLabel="Event type filter"
          value={type}
          onChange={setType}
          className="w-64"
          options={[{ value: "all", label: "All event types" }, ...types.map((t) => ({ value: t, label: t }))]}
        />
        <span style={{ ...muted, fontSize: 12 }}>Events from the last 30 days.</span>
      </div>
      <div className="lh-card overflow-hidden">
        <DataTable
          dense
          rows={rows}
          keyOf={(row) => row.id}
          emptyMessage="No events."
          columns={[
            { key: "type", header: "Event type", width: 220, render: (row) => <Badge tone={EVENT_TONES[row.type] ?? "neutral"}>{row.type}</Badge> },
            { key: "time", header: "Time", width: 190, render: (row) => <span style={muted}>{formatDateTime(row.time)}</span> },
            { key: "message", header: "Message", render: (row) => row.message },
          ]}
        />
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- Spark UI */

function SparkUiTab({ data }: { data: ClusterOverview }) {
  const [view, setView] = useState("jobs");
  const jobs = useAsync(() => (view === "jobs" ? api.compute.sparkJobs(100) : Promise.resolve(null)), [view]);
  const executors = useAsync(() => (view === "executors" ? api.compute.executors() : Promise.resolve(null)), [view]);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          value={view}
          onChange={setView}
          options={[
            { value: "jobs", label: "Jobs" },
            { value: "executors", label: "Executors" },
            { value: "workers", label: "Workers" },
          ]}
        />
        <a href={data.links.driver_ui} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1" style={{ fontSize: 13 }}>
          Open Spark UI in new tab <ExternalLink size={12} />
        </a>
      </div>
      <div className="lh-card overflow-hidden">
        {view === "jobs" &&
          (jobs.data ? (
            <DataTable
              dense
              rows={jobs.data}
              keyOf={(row) => String(row.job_id)}
              emptyMessage="No Spark jobs reported by the driver."
              columns={[
                { key: "id", header: "Job Id", width: 80, render: (row) => <span className="mono font-medium">{row.job_id}</span> },
                {
                  key: "name",
                  header: "Description",
                  render: (row) => (
                    <span className="flex min-w-0 items-center gap-2">
                      {row.source && <Badge>{row.source}</Badge>}
                      <span className="mono truncate" style={{ fontSize: 12 }} title={row.name}>
                        {row.name}
                      </span>
                    </span>
                  ),
                },
                { key: "status", header: "Status", width: 110, render: (row) => <StatusBadge status={row.status} /> },
                { key: "stages", header: "Stages", width: 80, align: "right", render: (row) => formatNumber(row.stage_ids.length) },
                { key: "tasks", header: "Tasks (done/total)", align: "right", width: 150, render: (row) => `${row.completed_tasks} / ${row.num_tasks}` },
                { key: "submitted", header: "Submitted", width: 150, render: (row) => <span style={muted}>{formatRelative(row.submitted_at)}</span> },
              ]}
            />
          ) : (
            <div className="p-3">{jobs.error ? <ErrorBanner message={jobs.error} /> : <Skeleton style={{ height: 140 }} />}</div>
          ))}
        {view === "executors" &&
          (executors.data ? (
            <DataTable
              dense
              rows={executors.data}
              keyOf={(row) => row.id}
              emptyMessage="The driver reported no executors."
              columns={[
                { key: "id", header: "Executor ID", width: 110, render: (row) => <span className="mono font-medium">{row.id}</span> },
                { key: "host", header: "Address", render: (row) => <span className="mono" style={{ fontSize: 12 }}>{row.host_port}</span> },
                { key: "active", header: "Status", width: 90, render: (row) => <Badge tone={row.is_active ? "success" : "neutral"}>{row.is_active ? "Active" : "Dead"}</Badge> },
                { key: "mem", header: "Storage memory", align: "right", width: 170, render: (row) => `${formatBytes(row.memory_used)} / ${formatBytes(row.max_memory)}` },
                { key: "cores", header: "Cores", align: "right", width: 70, render: (row) => formatNumber(row.total_cores) },
                { key: "active_tasks", header: "Active tasks", align: "right", width: 100, render: (row) => formatNumber(row.active_tasks) },
                { key: "tasks", header: "Complete / failed", align: "right", width: 140, render: (row) => `${formatNumber(row.completed_tasks)} / ${formatNumber(row.failed_tasks)}` },
                { key: "input", header: "Input", align: "right", width: 100, render: (row) => formatBytes(row.total_input_bytes) },
                { key: "shuffle", header: "Shuffle read / write", align: "right", width: 160, render: (row) => `${formatBytes(row.total_shuffle_read)} / ${formatBytes(row.total_shuffle_write)}` },
              ]}
            />
          ) : (
            <div className="p-3">{executors.error ? <ErrorBanner message={executors.error} /> : <Skeleton style={{ height: 140 }} />}</div>
          ))}
        {view === "workers" && (
          <DataTable
            dense
            rows={data.master.workers}
            keyOf={(row) => row.id}
            emptyMessage="No workers registered with the master."
            columns={[
              { key: "id", header: "Worker Id", render: (row) => <span className="mono" style={{ fontSize: 12 }}>{row.id}</span> },
              { key: "host", header: "Address", width: 170, render: (row) => <span className="mono" style={{ fontSize: 12 }}>{row.host}:{row.port}</span> },
              { key: "state", header: "State", width: 100, render: (row) => <StatusBadge status={row.state} /> },
              { key: "cores", header: "Cores (used)", align: "right", width: 120, render: (row) => `${row.cores} (${row.cores_used} used)` },
              { key: "mem", header: "Memory (used)", align: "right", width: 180, render: (row) => `${formatMB(row.memory_mb)} (${formatMB(row.memory_used_mb)} used)` },
              { key: "hb", header: "Last heartbeat", width: 140, render: (row) => <span style={muted}>{formatRelative(row.last_heartbeat)}</span> },
            ]}
          />
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- Driver logs */

const LEVEL_COLORS: Record<string, string> = {
  ERROR: "var(--text-danger)",
  WARN: "var(--text-warning)",
};

function DriverLogsTab() {
  const [lines, setLines] = useState("500");
  const [level, setLevel] = useState("all");
  const [search, setSearch] = useState("");
  const logs = useAsync(() => api.compute.driverLogs(Number(lines)), [lines]);
  const boxRef = useRef<HTMLDivElement>(null);
  const term = search.trim().toLowerCase();
  const rows = (logs.data?.lines ?? []).filter(
    (l) => (level === "all" || (level === "WARN" ? l.level === "WARN" || l.level === "ERROR" : l.level === level)) && (!term || l.text.toLowerCase().includes(term)),
  );

  useEffect(() => {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [logs.data]);

  const download = () => {
    const blob = new Blob([(logs.data?.lines ?? []).map((l) => `${l.time} ${l.text}`).join("\n")], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${logs.data?.container ?? "driver"}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput value={search} onChange={setSearch} placeholder="Search log" className="w-72" />
        <Select
          ariaLabel="Log level"
          value={level}
          onChange={setLevel}
          className="w-40"
          options={[
            { value: "all", label: "All levels" },
            { value: "ERROR", label: "Errors" },
            { value: "WARN", label: "Warnings and errors" },
            { value: "INFO", label: "Info" },
          ]}
        />
        <Select
          ariaLabel="Log lines"
          value={lines}
          onChange={setLines}
          className="w-36"
          options={["200", "500", "2000", "5000"].map((n) => ({ value: n, label: `Last ${n} lines` }))}
        />
        <Button icon={<RefreshCw size={14} />} onClick={logs.reload} loading={logs.loading}>
          Refresh
        </Button>
        <Button icon={<Download size={14} />} onClick={download} disabled={!logs.data?.lines.length}>
          Download
        </Button>
      </div>
      {logs.error && <ErrorBanner message={logs.error} onRetry={logs.reload} />}
      {logs.data && !logs.data.available && (
        <ErrorBanner message={`Driver logs are not available from container “${logs.data.container}”: ${logs.data.error}`} onRetry={logs.reload} />
      )}
      {logs.data?.available && (
        <div className="lh-card overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2" style={{ fontSize: 12, borderBottom: "1px solid var(--border)", ...muted }}>
            <span>
              Log4j output · container <span className="mono">{logs.data.container}</span>
            </span>
            <span>
              {formatNumber(rows.length)} of {formatNumber(logs.data.lines.length)} lines
            </span>
          </div>
          <div ref={boxRef} className="mono overflow-auto p-3" style={{ fontSize: 12, lineHeight: 1.55, height: "60vh", background: "var(--bg-secondary)" }}>
            {rows.length === 0 && <div style={muted}>No lines match.</div>}
            {rows.map((l, i) => (
              <div key={i} className="whitespace-pre-wrap break-all" style={{ color: (l.level && LEVEL_COLORS[l.level]) || "var(--text-primary)" }}>
                {l.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Metrics */

function timeLabel(sample: ComputeSample): string {
  return new Date(sample.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function MetricCard({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="lh-card p-3">
      <h3 className="font-semibold" style={{ fontSize: 13 }}>
        {title}
      </h3>
      {subtitle && <p style={{ ...muted, fontSize: 12 }}>{subtitle}</p>}
      <div className="mt-2">{children}</div>
    </section>
  );
}

function MetricsTab() {
  const [range, setRange] = useState("60");
  const metrics = useAsync(() => api.compute.metrics(Number(range)), [range]);
  useInterval(() => metrics.reload(), 15000);
  if (metrics.error) return <ErrorBanner message={metrics.error} onRetry={metrics.reload} />;
  if (!metrics.data) return <Skeleton style={{ height: 300 }} />;
  const { samples, containers, interval_seconds } = metrics.data;
  const names = containers;
  const cpu: ChartDatum[] = samples.map((s) => ({
    label: timeLabel(s),
    values: names.map((n) => (s.containers[n] ? s.containers[n].cpu_pct / (s.cpus ?? 1) : 0)),
  }));
  const mem: ChartDatum[] = samples.map((s) => ({ label: timeLabel(s), values: names.map((n) => (s.containers[n]?.mem_used ?? 0) / 1024 ** 3) }));
  const tasks: ChartDatum[] = samples.map((s) => ({ label: timeLabel(s), values: [s.driver?.active_tasks ?? 0] }));
  const rate: ChartDatum[] = samples.map((s) => ({ label: timeLabel(s), values: [s.tasks_per_min ?? 0] }));
  const storage: ChartDatum[] = samples.map((s) => ({ label: timeLabel(s), values: [(s.driver?.storage_used ?? 0) / 1024 ** 2] }));
  const last = samples.at(-1);
  const tooFew = samples.length < 2;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Select
          ariaLabel="Time range"
          value={range}
          onChange={setRange}
          className="w-44"
          options={[
            { value: "15", label: "Last 15 minutes" },
            { value: "60", label: "Last hour" },
            { value: "120", label: "Last 2 hours" },
            { value: "360", label: "Last 6 hours" },
            { value: "1440", label: "Last 24 hours" },
          ]}
        />
        <span style={{ ...muted, fontSize: 12 }}>
          Sampled every {interval_seconds} s while the workspace API runs, kept for 24 hours · {formatNumber(samples.length)} samples
          {last && ` · last ${formatRelative(last.time)}`}
        </span>
      </div>
      {tooFew ? (
        <div className="lh-card px-4 py-10 text-center" style={{ ...muted, fontSize: 13 }}>
          Collecting metrics. The first chart points appear after two samples ({interval_seconds * 2} s).
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          <MetricCard title="CPU utilization" subtitle={`Share of ${last?.cpus ?? "all"} Docker CPUs, per container`}>
            <Chart type="line" data={cpu} seriesNames={names} height={220} valueFormat={(v) => (v === 0 ? "0%" : `${v.toFixed(v < 1 ? 2 : 1)}%`)} />
          </MetricCard>
          <MetricCard title="Memory usage" subtitle="Container memory, per container">
            <Chart type="line" data={mem} seriesNames={names} height={220} valueFormat={(v) => (v === 0 ? "0 GB" : `${v.toFixed(v < 1 ? 2 : 1)} GB`)} />
          </MetricCard>
          <MetricCard title="Active tasks" subtitle="Tasks running on the Spark Connect driver">
            <Chart type="line" data={tasks} seriesNames={["Active tasks"]} height={200} valueFormat={(v) => formatNumber(v)} />
          </MetricCard>
          <MetricCard title="Completed tasks per minute">
            <Chart type="line" data={rate} seriesNames={["Tasks / min"]} height={200} valueFormat={(v) => formatNumber(v, 1)} />
          </MetricCard>
          <MetricCard title="Storage memory used" subtitle="Cached blocks on the driver">
            <Chart type="area" data={storage} seriesNames={["Storage memory"]} height={200} valueFormat={(v) => `${formatNumber(v, v < 10 ? 1 : 0)} MB`} />
          </MetricCard>
        </div>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------- Apps */

function AppsTab({ data }: { data: ClusterOverview }) {
  const apps = [...data.master.active_apps, ...data.master.completed_apps];
  return (
    <div className="lh-card overflow-hidden">
      <DataTable
        dense
        rows={apps}
        keyOf={(row, i) => row.id ?? String(i)}
        emptyMessage="No applications are registered with the standalone master. The Spark Connect server runs its driver in local mode, so its tasks run on the driver (see Spark UI › Executors)."
        columns={[
          { key: "name", header: "Name", render: (row) => <span className="font-medium">{row.name}</span> },
          { key: "id", header: "Application ID", width: 230, render: (row) => <span className="mono" style={{ fontSize: 12 }}>{row.id}</span> },
          { key: "state", header: "State", width: 110, render: (row) => <StatusBadge status={row.state} /> },
          { key: "cores", header: "Cores", align: "right", width: 80, render: (row) => formatNumber(row.cores) },
          { key: "mem", header: "Memory per executor", align: "right", width: 160, render: (row) => formatMB(row.memory_per_executor_mb) },
          { key: "submitted", header: "Submitted", width: 150, render: (row) => <span style={muted}>{formatRelative(row.submitted_at)}</span> },
        ]}
      />
    </div>
  );
}

/* --------------------------------------------------------------------- Page */

function ClusterInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const requested = params.get("tab") ?? "configuration";
  const tab = (TABS as readonly string[]).includes(requested) ? requested : "configuration";
  const cluster = useAsync(() => api.compute.cluster(), []);
  const notebooks = useAsync(() => api.compute.notebooks(), []);
  const [restarting, setRestarting] = useState(false);
  useInterval(() => {
    cluster.reload();
    notebooks.reload();
  }, 15000);

  const setTab = (id: string) => router.replace(id === "configuration" ? pathname : `${pathname}?tab=${id}`, { scroll: false });

  const restart = async () => {
    setRestarting(true);
    try {
      const result = await api.compute.restartSession();
      toast(result.reachable ? `Spark Connect session restarted (Apache Spark ${result.version})` : "Session restart failed", result.reachable ? "success" : "danger");
      cluster.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Restart failed", "danger");
    } finally {
      setRestarting(false);
    }
  };

  const data = cluster.data;
  const state = clusterState(data, restarting);

  return (
    <div className="pb-10">
      <PageHeader
        breadcrumbs={[{ label: "Compute", href: "/compute" }]}
        title={
          <span className="inline-flex items-center gap-2.5">
            {data || restarting ? <StateDot state={state} size={12} /> : <Spinner size={12} />}
            {CLUSTER_NAME}
          </span>
        }
        description={data ? `${clusterStateLabel(state)} · ${runtimeLabel(data)}` : undefined}
        actions={
          <>
            <Dropdown
              trigger={
                <IconButton title="More actions">
                  <MoreVertical size={16} />
                </IconButton>
              }
              items={[
                { label: "Open Spark UI", onClick: () => data && window.open(data.links.driver_ui, "_blank") },
                { label: "Open master UI", onClick: () => data && window.open(data.links.master_ui, "_blank") },
                { label: "Open worker UI", onClick: () => data && window.open(data.links.worker_ui, "_blank") },
                { label: "Refresh", divider: true, onClick: () => cluster.reload() },
              ]}
            />
            <Button icon={<RotateCcw size={14} />} onClick={restart} loading={restarting}>
              Restart
            </Button>
          </>
        }
      />
      <div className="px-6">
        <Tabs
          active={tab}
          onChange={setTab}
          className="mb-4"
          tabs={[
            { id: "configuration", label: "Configuration" },
            { id: "notebooks", label: "Notebooks", count: notebooks.data?.length },
            { id: "event-log", label: "Event log" },
            { id: "spark-ui", label: "Spark UI" },
            { id: "driver-logs", label: "Driver logs" },
            { id: "metrics", label: "Metrics" },
            { id: "apps", label: "Apps" },
          ]}
        />
        {cluster.error && <ErrorBanner message={cluster.error} onRetry={cluster.reload} />}
        {tab === "notebooks" && <NotebooksTab notebooks={notebooks} />}
        {tab === "event-log" && <EventLogTab />}
        {tab === "driver-logs" && <DriverLogsTab />}
        {tab === "metrics" && <MetricsTab />}
        {["configuration", "spark-ui", "apps"].includes(tab) && !data && !cluster.error && <Skeleton style={{ height: 240 }} />}
        {tab === "configuration" && data && <ConfigurationTab data={data} />}
        {tab === "spark-ui" && data && <SparkUiTab data={data} />}
        {tab === "apps" && data && <AppsTab data={data} />}
      </div>
    </div>
  );
}

export default function ClusterPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <ClusterInner />
    </Suspense>
  );
}
