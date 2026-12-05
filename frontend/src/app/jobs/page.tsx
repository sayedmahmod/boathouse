"use client";

import { ChevronDown, MoreVertical, Pause, Play, Trash2, Waypoints, Workflow } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useMemo, useState } from "react";

import { CreatePipelineDialog } from "@/components/jobs/CreatePipelineDialog";
import { JobsPipelinesHeader, KindLabel, RecentRuns, type RunKind } from "@/components/jobs/JobsPipelinesHeader";
import {
  Badge, Button, DataTable, Dropdown, EmptyState, ErrorBanner, Field, IconButton, Input, Modal, SegmentedControl,
  Select, SearchInput, Skeleton, Spinner, Textarea, useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { scheduleLabel } from "@/lib/schedule";
import type { TaskType } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

/** One row of the unified Jobs & pipelines list. */
interface Row {
  kind: RunKind;
  id: string;
  name: string;
  tags: string[];
  trigger: string;
  paused: boolean;
  schedulable: boolean;
  recent: string[];
  href: string;
}

function JobsInner() {
  const jobs = useAsync(() => api.jobs.list(), []);
  const pipelines = useAsync(() => api.pipelines.list(), []);
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("all");
  const [kind, setKind] = useState<"all" | RunKind>("all");
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [creatingPipeline, setCreatingPipeline] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [firstType, setFirstType] = useState<TaskType>("sql");
  const [sqlText, setSqlText] = useState("");
  const [busy, setBusy] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();

  // `?new=1` (from the top bar's "New" menu) opens the create dialog.
  // ?new=1 opens "Create job", ?new=pipeline "Create pipeline", ?type=pipeline filters the list.
  const wantsNew = params.get("new");
  const [seenNew, setSeenNew] = useState<string | null>(null);
  if (wantsNew !== seenNew) {
    setSeenNew(wantsNew);
    if (wantsNew === "1" || wantsNew === "job") setCreating(true);
    if (wantsNew === "pipeline") setCreatingPipeline(true);
  }
  const wantsType = params.get("type");
  const [seenType, setSeenType] = useState<string | null>(null);
  if (wantsType !== seenType) {
    setSeenType(wantsType);
    if (wantsType === "job" || wantsType === "pipeline") setKind(wantsType);
  }

  const all: Row[] = useMemo(
    () =>
      [
        ...(jobs.data ?? []).map(
          (j): Row => ({
            kind: "job",
            id: j.id,
            name: j.name,
            tags: j.tags,
            trigger: j.continuous ? "Continuous" : j.schedule ? scheduleLabel(j.schedule) : "",
            paused: j.paused,
            schedulable: !!j.schedule || j.continuous,
            recent: j.recent_statuses ?? [],
            href: `/jobs/${j.id}`,
          }),
        ),
        ...(pipelines.data ?? []).map(
          (p): Row => ({
            kind: "pipeline",
            id: p.id,
            name: p.name,
            tags: p.tags ?? [],
            trigger: p.continuous ? "Continuous" : p.schedule ? scheduleLabel(p.schedule) : "",
            paused: p.paused,
            schedulable: !!p.schedule || p.continuous,
            recent: p.recent_statuses ?? [],
            href: `/pipelines/${p.id}`,
          }),
        ),
      ].sort((a, b) => a.name.localeCompare(b.name)),
    [jobs.data, pipelines.data],
  );

  const allTags = useMemo(() => [...new Set(all.flatMap((r) => r.tags))].sort(), [all]);

  const needle = search.trim().toLowerCase();
  const rows = all.filter(
    (r) =>
      (!needle || r.name.toLowerCase().includes(needle) || r.id.toLowerCase().startsWith(needle)) &&
      (tag === "all" || r.tags.includes(tag)) &&
      (kind === "all" || r.kind === kind),
  );

  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const job = await api.jobs.create({
        name: name.trim(),
        tasks: [
          {
            key: "task_1",
            name: "task_1",
            type: firstType,
            sql: firstType === "sql" ? sqlText : "",
            depends_on: [],
            run_if: "ALL_SUCCESS",
            retry: { max_retries: 0, min_retry_interval_millis: 0, retry_on_timeout: false },
            timeout_seconds: 0,
            parameters: {},
            capture_output: false,
            disabled: false,
          },
        ],
        paused: true,
      });
      toast(`Job “${job.name}” created`, "success");
      setCreating(false);
      setName("");
      setSqlText("");
      router.push(`/jobs/${job.id}?tab=tasks`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create job", "danger");
    } finally {
      setBusy(false);
    }
  };

  const runNow = async (row: Row) => {
    const id = row.id;
    setRunningId(id);
    try {
      if (row.kind === "pipeline") {
        const update = await api.pipelines.start(id);
        toast(`Update #${update.update_number} started`, "info");
        router.push(`/pipelines/${id}/updates/${update.id}`);
        return;
      }
      const run = await api.jobs.run(id);
      toast(`Run #${run.run_number} started`, "info");
      router.push(`/job-runs/${run.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Run failed", "danger");
    } finally {
      setRunningId(null);
    }
  };

  const togglePause = async (row: Row) => {
    try {
      if (row.kind === "pipeline") {
        await api.pipelines.update(row.id, { paused: !row.paused });
        pipelines.reload();
      } else {
        await api.jobs.update(row.id, { paused: !row.paused });
        jobs.reload();
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update", "danger");
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      if (deleting.kind === "pipeline") {
        await api.pipelines.remove(deleting.id);
        pipelines.reload();
      } else {
        await api.jobs.remove(deleting.id);
        jobs.reload();
      }
      toast(`${deleting.kind === "job" ? "Job" : "Pipeline"} “${deleting.name}” deleted`, "success");
      setDeleting(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete", "danger");
    } finally {
      setBusy(false);
    }
  };

  const loading = (jobs.loading && !jobs.data) || (pipelines.loading && !pipelines.data);
  const error = jobs.error || pipelines.error;

  return (
    <div className="pb-10">
      <JobsPipelinesHeader active="list" />

      <div className="px-6 pt-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={setSearch} placeholder="Filter by name or ID" className="w-64" />
          <SegmentedControl
            value={kind}
            onChange={(v) => setKind(v as "all" | RunKind)}
            options={[
              { value: "all", label: "All" },
              { value: "job", label: "Jobs" },
              { value: "pipeline", label: "Pipelines" },
            ]}
          />
          {allTags.length > 0 && (
            <Select
              value={tag}
              onChange={setTag}
              ariaLabel="Filter by tag"
              className="w-40"
              options={[{ value: "all", label: "Tags" }, ...allTags.map((t) => ({ value: t, label: t }))]}
            />
          )}
          <span className="ml-auto" />
          <Dropdown
            trigger={
              <Button variant="primary">
                Create <ChevronDown size={14} />
              </Button>
            }
            items={[
              { label: "Job", icon: <Workflow size={14} />, onClick: () => setCreating(true) },
              { label: "Pipeline", icon: <Waypoints size={14} />, onClick: () => setCreatingPipeline(true) },
            ]}
          />
        </div>

        {loading && <Skeleton style={{ height: 180 }} />}
        {error && <ErrorBanner message={error} onRetry={() => { jobs.reload(); pipelines.reload(); }} />}

        {!loading && !error && all.length === 0 && (
          <EmptyState
            icon={<Workflow size={28} />}
            title="No jobs or pipelines yet"
            description="A job chains SQL, notebook, condition and for-each tasks into a dependency graph; a pipeline keeps a set of tables up to date."
            action={<Button variant="primary" onClick={() => setCreating(true)}>Create job</Button>}
          />
        )}

        {all.length > 0 && (
          <DataTable
            rows={rows}
            keyOf={(row) => `${row.kind}-${row.id}`}
            onRowClick={(row) => router.push(row.href)}
            emptyMessage="No jobs or pipelines match the filter."
            columns={[
              {
                key: "name",
                header: "Name",
                render: (row) => (
                  <Link href={row.href} onClick={(e) => e.stopPropagation()}>
                    {row.name}
                  </Link>
                ),
              },
              { key: "type", header: "Type", width: 120, render: (row) => <KindLabel kind={row.kind} /> },
              {
                key: "tags",
                header: "Tags",
                width: 180,
                render: (row) => (
                  <span className="flex flex-wrap gap-1">
                    {row.tags.map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </span>
                ),
              },
              {
                key: "trigger",
                header: "Trigger",
                width: 200,
                render: (row) => (
                  <span className="block truncate" style={{ color: "var(--text-secondary)" }} title={row.trigger}>
                    {row.trigger ? `${row.paused ? "Paused - " : ""}${row.trigger}` : ""}
                  </span>
                ),
              },
              { key: "recent", header: "Recent runs", width: 150, render: (row) => <RecentRuns statuses={row.recent} /> },
              {
                key: "actions",
                header: "",
                width: 72,
                render: (row) => (
                  <span className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
                    <IconButton
                      title={row.kind === "job" ? "Run now" : "Start update"}
                      disabled={runningId === row.id}
                      onClick={() => runNow(row)}
                    >
                      {runningId === row.id ? <Spinner size={13} /> : <Play size={13} />}
                    </IconButton>
                    <Dropdown
                      trigger={
                        <IconButton title="More actions">
                          <MoreVertical size={14} />
                        </IconButton>
                      }
                      items={[
                        ...(row.schedulable
                          ? [
                              {
                                label: row.paused ? "Resume schedule" : "Pause schedule",
                                icon: <Pause size={14} />,
                                onClick: () => togglePause(row),
                              },
                            ]
                          : []),
                        { label: "Delete", icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting(row) },
                      ]}
                    />
                  </span>
                ),
              },
            ]}
          />
        )}
      </div>

      <CreatePipelineDialog open={creatingPipeline} onClose={() => setCreatingPipeline(false)} />

      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting?.kind === "pipeline" ? "pipeline" : "job"}`}
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" onClick={remove} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <span className="font-medium">{deleting?.name}</span> and its run history? This cannot be undone.
        </p>
      </Modal>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="Create job"
        width={640}
        footer={
          <>
            <Button onClick={() => setCreating(false)}>Cancel</Button>
            <Button variant="primary" onClick={create} loading={busy} disabled={!name.trim()}>
              Create
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Job name" required>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nightly gold refresh" autoFocus />
          </Field>
          <Field label="First task type">
            <Select
              value={firstType}
              onChange={(v) => setFirstType(v as TaskType)}
              options={[
                { value: "sql", label: "SQL" },
                { value: "notebook", label: "Notebook" },
                { value: "saved_query", label: "Saved query" },
                { value: "dashboard", label: "Dashboard refresh" },
                { value: "condition", label: "Condition (if/else)" },
                { value: "for_each", label: "For each" },
                { value: "run_job", label: "Run job" },
                { value: "pipeline", label: "Pipeline" },
              ]}
            />
          </Field>
          {firstType === "sql" && (
            <Field label="SQL" hint="You can add more tasks, dependencies, retries and a schedule after the job is created.">
              <Textarea
                value={sqlText}
                onChange={(e) => setSqlText(e.target.value)}
                rows={6}
                className="mono"
                placeholder="INSERT INTO unity.gold.daily_orders SELECT ..."
              />
            </Field>
          )}
        </div>
      </Modal>
    </div>
  );
}

export default function JobsPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <JobsInner />
    </Suspense>
  );
}
