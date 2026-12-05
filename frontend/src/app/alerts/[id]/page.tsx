"use client";

import { BellRing, CalendarClock, Check, ChevronDown, ChevronRight, MoreVertical, Pencil, Play, Star, Trash2, X } from "lucide-react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useEffect, useState } from "react";

import { ALERT_STATES, AlertStatus } from "@/components/alerts/alertState";
import { PageHeader } from "@/components/shell/PageHeader";
import { ResultGrid } from "@/components/sql/ResultGrid";
import { SqlEditor, useCompletionData } from "@/components/sql/SqlEditor";
import {
  Button,
  DataTable,
  Dropdown,
  ErrorBanner,
  Field,
  IconButton,
  Input,
  Modal,
  Select,
  Skeleton,
  Spinner,
  Switch,
  Textarea,
  useToast,
} from "@/components/ui";
import Link from "next/link";
import { CLUSTER_HREF, CLUSTER_NAME } from "@/components/compute/cluster";
import { api } from "@/lib/api";
import { formatDateTime, formatDuration, formatRelative } from "@/lib/format";
import { CRON_PRESETS, scheduleLabel } from "@/lib/schedule";
import type { Alert, AlertAggregation, AlertEvent, ConditionResult, QueryResult, Schedule } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

const AGGREGATIONS: { value: AlertAggregation; label: string; sql: string }[] = [
  { value: "first", label: "First row", sql: "" },
  { value: "sum", label: "Sum", sql: "SUM" },
  { value: "avg", label: "Average", sql: "AVG" },
  { value: "min", label: "Min", sql: "MIN" },
  { value: "max", label: "Max", sql: "MAX" },
  { value: "count", label: "Count", sql: "COUNT" },
  { value: "count_distinct", label: "Count distinct", sql: "COUNT DISTINCT" },
];
const OPERATORS = [
  { value: ">", label: ">" },
  { value: ">=", label: ">=" },
  { value: "<", label: "<" },
  { value: "<=", label: "<=" },
  { value: "==", label: "=" },
  { value: "!=", label: "!=" },
];

/** Plain-language condition, e.g. "SUM(amount) > 4000". */
function conditionText(a: Pick<Alert, "aggregation" | "column_name" | "operator" | "threshold" | "threshold_type">) {
  const agg = AGGREGATIONS.find((x) => x.value === (a.aggregation ?? "first"));
  const col = a.column_name || "first column";
  const left = agg?.sql ? `${agg.sql}(${col})` : `${col} (first row)`;
  const op = OPERATORS.find((o) => o.value === a.operator)?.label ?? a.operator;
  const right = a.threshold_type === "column" ? (agg?.sql ? `${agg.sql}(${a.threshold})` : `${a.threshold} (first row)`) : a.threshold;
  return `${left} ${op} ${right}`;
}

async function runSql(sql: string, alertId: string): Promise<QueryResult> {
  let result = await api.sql.execute({ sql, limit: 1000, source: "alert", source_id: alertId });
  for (let i = 0; i < 600 && result.status === "RUNNING"; i++) {
    await new Promise((r) => setTimeout(r, 500));
    result = await api.sql.status(result.id);
  }
  return result;
}

export default function AlertPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <AlertInner />
    </Suspense>
  );
}

function AlertInner() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const alert = useAsync(() => api.alerts.get(id), [id]);
  const events = useAsync(() => api.alerts.events(id, 50), [id]);
  const deliveries = useAsync(() => api.alerts.notifications(id, 20), [id]);
  const editing = params.get("edit") === "1";
  const [running, setRunning] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const setEditing = (on: boolean) => router.replace(on ? `/alerts/${id}?edit=1` : `/alerts/${id}`);

  const runNow = async () => {
    setRunning(true);
    try {
      const result = await api.alerts.evaluate(id);
      const label = ALERT_STATES[result.state]?.label ?? result.state;
      toast(
        `Alert evaluated: ${label}${result.value != null ? ` (value ${String(result.value)})` : ""}${result.notified ? " — notifications sent" : ""}`,
        result.state === "ok" ? "success" : "danger",
      );
      alert.reload();
      events.reload();
      deliveries.reload();
      setTimeout(() => deliveries.reload(), 1500);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Evaluation failed", "danger");
    } finally {
      setRunning(false);
    }
  };

  const remove = async () => {
    try {
      await api.alerts.remove(id);
      toast("Alert deleted", "success");
      router.push("/alerts");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete", "danger");
    }
  };

  const clone = async () => {
    try {
      const copy = await api.alerts.clone(id);
      toast(`Cloned to “${copy.name}”`, "success");
      router.push(`/alerts/${copy.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not clone", "danger");
    }
  };

  if (alert.error) {
    return (
      <div className="p-6">
        <ErrorBanner message={alert.error} onRetry={alert.reload} />
      </div>
    );
  }
  if (!alert.data) {
    return (
      <div className="p-6">
        <Skeleton style={{ height: 240 }} />
      </div>
    );
  }

  const deleteModal = (
    <Modal
      open={deleting}
      onClose={() => setDeleting(false)}
      title="Delete alert"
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
        Delete <b>{alert.data.name}</b> and its evaluation history? This cannot be undone.
      </p>
    </Modal>
  );

  if (editing) {
    return (
      <>
        <AlertEditor
          key={alert.data.id}
          initial={alert.data}
          running={running}
          onDone={(saved) => {
            alert.setData(saved);
            setEditing(false);
          }}
          onRunAlert={async (saved) => {
            alert.setData(saved);
            await runNow();
          }}
          onDelete={() => setDeleting(true)}
        />
        {deleteModal}
      </>
    );
  }

  return (
    <>
      <AlertDetails
        alert={alert.data}
        events={events.data ?? []}
        eventsLoading={events.loading && !events.data}
        deliveries={deliveries.data ?? []}
        running={running}
        onRunNow={runNow}
        onEdit={() => setEditing(true)}
        onClone={clone}
        onDelete={() => setDeleting(true)}
        onPatch={async (body) => {
          try {
            alert.setData(await api.alerts.update(id, body));
          } catch (err) {
            toast(err instanceof Error ? err.message : "Could not update", "danger");
          }
        }}
      />
      {deleteModal}
    </>
  );
}

/* ------------------------------------------------------------------ details */

function AlertDetails({
  alert,
  events,
  eventsLoading,
  deliveries,
  running,
  onRunNow,
  onEdit,
  onClone,
  onDelete,
  onPatch,
}: {
  alert: Alert;
  events: AlertEvent[];
  eventsLoading: boolean;
  deliveries: { id: string; created_at: string; event: string; url: string; status: string; detail?: string | null }[];
  running: boolean;
  onRunNow: () => void;
  onEdit: () => void;
  onClone: () => void;
  onDelete: () => void;
  onPatch: (body: Partial<Alert>) => void;
}) {
  const [selected, setSelected] = useState<AlertEvent | null>(null);
  const urls = alert.notifications ?? [];
  return (
    <div className="pb-10">
      <PageHeader
        title={alert.name}
        breadcrumbs={[{ label: "Alerts", href: "/alerts" }, { label: alert.name }]}
        objectIcon={<BellRing size={18} />}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AlertStatus state={alert.state} />
            {alert.last_checked_at && <span>Last evaluated {formatRelative(alert.last_checked_at)}</span>}
          </span>
        }
        actions={
          <>
            <IconButton
              title={alert.favorite ? "Remove from favorites" : "Add to favorites"}
              active={alert.favorite}
              onClick={() => onPatch({ favorite: !alert.favorite })}
            >
              <Star size={15} fill={alert.favorite ? "currentColor" : "none"} />
            </IconButton>
            <Button icon={<Play size={14} />} onClick={onRunNow} loading={running}>
              Run now
            </Button>
            <Button variant="primary" icon={<Pencil size={14} />} onClick={onEdit}>
              Edit
            </Button>
            <Dropdown
              trigger={
                <IconButton title="More actions">
                  <MoreVertical size={15} />
                </IconButton>
              }
              items={[
                { label: "Clone", onClick: onClone },
                { label: "Delete", danger: true, divider: true, onClick: onDelete },
              ]}
            />
          </>
        }
      />
      <div className="grid gap-4 px-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="lh-card p-4">
            <h2 className="mb-2 font-semibold" style={{ fontSize: 14 }}>
              Condition
            </h2>
            <p style={{ fontSize: 13 }}>
              Trigger when <span className="mono">{conditionText(alert)}</span>
            </p>
            {alert.description && (
              <p className="mt-2" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                {alert.description}
              </p>
            )}
          </section>

          <section className="lh-card overflow-hidden">
            <div className="flex items-center px-4 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
              <h2 className="font-semibold" style={{ fontSize: 14 }}>
                Query
              </h2>
            </div>
            <pre className="mono overflow-x-auto p-4" style={{ fontSize: 12, maxHeight: 260 }}>
              {alert.sql}
            </pre>
          </section>

          <section className="lh-card overflow-hidden">
            <div className="px-4 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
              <h2 className="font-semibold" style={{ fontSize: 14 }}>
                History
              </h2>
            </div>
            {eventsLoading ? (
              <div className="p-4">
                <Spinner size={14} />
              </div>
            ) : (
              <DataTable
                dense
                rows={events}
                keyOf={(row) => row.id}
                selectedKey={selected?.id}
                onRowClick={setSelected}
                emptyMessage="Not evaluated yet. Click Run now to evaluate the alert."
                columns={[
                  { key: "when", header: "Evaluated at", width: 200, render: (row) => formatDateTime(row.checked_at) },
                  { key: "state", header: "Status", width: 110, render: (row) => <AlertStatus state={row.state} /> },
                  { key: "value", header: "Value", width: 140, render: (row) => <span className="mono" style={{ fontSize: 12 }}>{row.value ?? "—"}</span> },
                  {
                    key: "error",
                    header: "Details",
                    render: (row) => <span style={{ fontSize: 12, color: row.error ? "var(--text-danger)" : "var(--text-secondary)" }}>{row.error ?? "View evaluation details"}</span>,
                  },
                ]}
              />
            )}
          </section>
        </div>

        <aside className="flex flex-col gap-4">
          <section className="lh-card p-4" style={{ fontSize: 13 }}>
            <h2 className="mb-3 font-semibold" style={{ fontSize: 14 }}>
              Details
            </h2>
            <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-2 gap-y-2">
              <dt style={{ color: "var(--text-secondary)" }}>Schedule</dt>
              <dd>
                {alert.schedule ? (
                  <span className="flex flex-col gap-1">
                    <span>{scheduleLabel(alert.schedule)}</span>
                    <span className="flex items-center gap-2" style={{ color: "var(--text-secondary)" }}>
                      <Switch label="Schedule status" checked={!alert.paused} onChange={(v) => onPatch({ paused: !v })} />
                      {alert.paused ? "Paused" : "Active"}
                    </span>
                  </span>
                ) : (
                  <span style={{ color: "var(--text-secondary)" }}>Manual only</span>
                )}
              </dd>
              <dt style={{ color: "var(--text-secondary)" }}>Last value</dt>
              <dd className="mono">{alert.last_value ?? "—"}</dd>
              <dt style={{ color: "var(--text-secondary)" }}>Last triggered</dt>
              <dd>{alert.last_triggered_at ? formatDateTime(alert.last_triggered_at) : "Never"}</dd>
              <dt style={{ color: "var(--text-secondary)" }}>Notify</dt>
              <dd>
                {urls.length === 0 ? (
                  <span style={{ color: "var(--text-secondary)" }}>No destinations</span>
                ) : (
                  <span className="flex flex-col gap-0.5">
                    {urls.map((u) => (
                      <span key={u} className="mono truncate" style={{ fontSize: 12 }} title={u}>
                        {u}
                      </span>
                    ))}
                    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      {alert.notify_mode === "each" ? "Each time alert is evaluated" : "Once"} until OK
                      {alert.notify_on_ok ? " · also when back to OK" : ""}
                    </span>
                  </span>
                )}
              </dd>
              <dt style={{ color: "var(--text-secondary)" }}>Empty result</dt>
              <dd>{ALERT_STATES[alert.empty_result_state ?? "error"]?.label}</dd>
              <dt style={{ color: "var(--text-secondary)" }}>Compute</dt>
              <dd>
                <Link href={CLUSTER_HREF} style={{ color: "var(--link)" }}>
                  {CLUSTER_NAME}
                </Link>
              </dd>
              <dt style={{ color: "var(--text-secondary)" }}>Created</dt>
              <dd>{formatDateTime(alert.created_at)}</dd>
              <dt style={{ color: "var(--text-secondary)" }}>Updated</dt>
              <dd>{formatDateTime(alert.updated_at)}</dd>
            </dl>
          </section>

          {deliveries.length > 0 && (
            <section className="lh-card p-4" style={{ fontSize: 13 }}>
              <h2 className="mb-2 font-semibold" style={{ fontSize: 14 }}>
                Notification deliveries
              </h2>
              <ul className="flex flex-col gap-2">
                {deliveries.map((d) => (
                  <li key={d.id} className="flex flex-col">
                    <span className="flex items-center gap-1.5">
                      {d.status === "SENT" ? <Check size={13} style={{ color: "var(--text-success, #3ba776)" }} /> : <X size={13} style={{ color: "var(--text-danger)" }} />}
                      <span className="mono" style={{ fontSize: 12 }}>{d.event}</span>
                      <span className="ml-auto" style={{ fontSize: 12, color: "var(--text-secondary)" }}>{formatRelative(d.created_at)}</span>
                    </span>
                    <span className="truncate" style={{ fontSize: 12, color: "var(--text-secondary)" }} title={`${d.url} — ${d.detail ?? ""}`}>
                      {d.detail ?? d.url}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      <Modal open={!!selected} onClose={() => setSelected(null)} title="Evaluation details">
        {selected && (
          <dl className="grid grid-cols-[130px_1fr] gap-x-2 gap-y-2" style={{ fontSize: 13 }}>
            <dt style={{ color: "var(--text-secondary)" }}>Status</dt>
            <dd>
              <AlertStatus state={selected.state} />
            </dd>
            <dt style={{ color: "var(--text-secondary)" }}>Evaluated at</dt>
            <dd>{formatDateTime(selected.checked_at)}</dd>
            <dt style={{ color: "var(--text-secondary)" }}>Condition</dt>
            <dd className="mono">{conditionText(alert)}</dd>
            <dt style={{ color: "var(--text-secondary)" }}>Observed value</dt>
            <dd className="mono">{selected.value ?? "—"}</dd>
            {selected.error && (
              <>
                <dt style={{ color: "var(--text-secondary)" }}>Error</dt>
                <dd style={{ color: "var(--text-danger)" }}>{selected.error}</dd>
              </>
            )}
          </dl>
        )}
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ editor */

type EditorFields = Pick<
  Alert,
  | "name"
  | "description"
  | "sql"
  | "column_name"
  | "operator"
  | "threshold"
  | "aggregation"
  | "threshold_type"
  | "schedule"
  | "paused"
  | "notifications"
  | "notify_mode"
  | "notify_on_ok"
  | "empty_result_state"
>;

function fieldsOf(a: Alert): EditorFields {
  return {
    name: a.name,
    description: a.description ?? "",
    sql: a.sql,
    column_name: a.column_name,
    operator: a.operator,
    threshold: a.threshold,
    aggregation: a.aggregation ?? "first",
    threshold_type: a.threshold_type ?? "static",
    schedule: a.schedule,
    paused: a.paused,
    notifications: a.notifications ?? [],
    notify_mode: a.notify_mode ?? "once",
    notify_on_ok: a.notify_on_ok ?? false,
    empty_result_state: a.empty_result_state ?? "error",
  };
}

/** Alert editor laid out like the product's: the query editor and its result on the
 *  left; Condition, Notifications and Advanced settings in the right-hand "Alert" panel.
 *  Changes save automatically. */
function AlertEditor({
  initial,
  running,
  onDone,
  onRunAlert,
  onDelete,
}: {
  initial: Alert;
  running: boolean;
  onDone: (saved: Alert) => void;
  onRunAlert: (saved: Alert) => Promise<void>;
  onDelete: () => void;
}) {
  const toast = useToast();
  const completion = useCompletionData();
  const [draft, setDraft] = useState<EditorFields>(() => fieldsOf(initial));
  const [saved, setSaved] = useState<EditorFields>(() => fieldsOf(initial));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [queryRunning, setQueryRunning] = useState(false);
  const [test, setTest] = useState<ConditionResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [columns, setColumns] = useState<string[]>([]);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [newUrl, setNewUrl] = useState("");

  const dirty = draft !== saved;
  const patch = (p: Partial<EditorFields>) => setDraft((d) => ({ ...d, ...p }));

  const persist = async (fields: EditorFields): Promise<Alert> => {
    const body = { ...fields, schedule: fields.schedule ?? undefined, clear_schedule: !fields.schedule };
    const updated = await api.alerts.update(initial.id, body);
    setSaved(fields);
    setSaveError(null);
    return updated;
  };

  // Autosave one second after the last edit.
  useEffect(() => {
    if (!dirty || !draft.name.trim()) return;
    const handle = setTimeout(() => {
      const snapshot = draft;
      setSaving(true);
      persist(snapshot)
        .catch((err) => setSaveError(err instanceof Error ? err.message : "Could not save"))
        .finally(() => setSaving(false));
    }, 1000);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty]);

  const saveNow = async () => {
    if (!draft.name.trim()) {
      toast("The alert needs a name", "danger");
      return null;
    }
    try {
      return await persist(draft);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save", "danger");
      return null;
    }
  };

  const runQuery = async () => {
    setQueryRunning(true);
    try {
      const r = await runSql(draft.sql, initial.id);
      setResult(r);
      if (r.status === "FINISHED") {
        const cols = r.columns.map((c) => c.name);
        setColumns(cols);
        if (!draft.column_name && cols[0]) patch({ column_name: cols[0] });
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Query failed", "danger");
    } finally {
      setQueryRunning(false);
    }
  };

  const testCondition = async () => {
    setTesting(true);
    try {
      const r = await api.alerts.testCondition(draft);
      setTest(r);
      if (r.columns.length) setColumns(r.columns);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not test the condition", "danger");
    } finally {
      setTesting(false);
    }
  };

  const addUrl = () => {
    const url = newUrl.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) {
      toast("Webhook destinations must start with http:// or https://", "danger");
      return;
    }
    if (!(draft.notifications ?? []).includes(url)) patch({ notifications: [...(draft.notifications ?? []), url] });
    setNewUrl("");
  };

  const columnOptions = Array.from(new Set([...columns, ...(draft.column_name ? [draft.column_name] : [])]));
  const thresholdColumns = Array.from(new Set([...columns, ...(draft.threshold_type === "column" && draft.threshold ? [draft.threshold] : [])]));

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* top bar */}
      <div className="flex items-center gap-2 px-4 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
        <BellRing size={16} style={{ color: "var(--text-secondary)" }} />
        <input
          aria-label="Alert name"
          className="min-w-0 flex-1 rounded px-1.5 py-1 font-semibold outline-none focus:ring-1"
          style={{ fontSize: 16, background: "transparent", color: "var(--text-primary)" }}
          value={draft.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
        <span style={{ fontSize: 12, color: saveError ? "var(--text-danger)" : "var(--text-secondary)" }}>
          {saveError ? `Not saved: ${saveError}` : saving ? "Saving…" : dirty ? "Unsaved changes" : "All changes saved"}
        </span>
        <span
          className="ml-2 inline-flex items-center gap-1.5 rounded px-2 py-1"
          style={{ fontSize: 12, border: "1px solid var(--border)" }}
          title="Alert queries run on the lakehouse-spark cluster"
        >
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--text-success)" }} />
          {CLUSTER_NAME}
        </span>
        <IconButton title={`Schedule: ${draft.schedule ? `${draft.paused ? "Paused - " : ""}${scheduleLabel(draft.schedule)}` : "Manual only"}`} onClick={() => setScheduleOpen(true)}>
          <CalendarClock size={16} />
        </IconButton>
        <Dropdown
          trigger={
            <IconButton title="More actions">
              <MoreVertical size={15} />
            </IconButton>
          }
          items={[{ label: "Delete", danger: true, icon: <Trash2 size={13} />, onClick: onDelete }]}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden">
        {/* query editor + result */}
        <div className="flex min-h-[24rem] min-w-0 flex-1 flex-col xl:min-h-0">
          <div className="flex items-center gap-3 px-4 py-2">
            <Button variant="primary" size="sm" icon={<Play size={13} />} onClick={runQuery} loading={queryRunning}>
              Run all (1000)
            </Button>
            {result && !queryRunning && (
              <span className="inline-flex items-center gap-1" style={{ fontSize: 12, color: result.status === "FINISHED" ? "var(--text-secondary)" : "var(--text-danger)" }}>
                {result.status === "FINISHED" ? <Check size={13} style={{ color: "#3ba776" }} /> : <X size={13} />}
                {result.started_at ? new Date(result.started_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}
                {result.duration_ms != null ? ` (${formatDuration(result.duration_ms)})` : ""}
              </span>
            )}
          </div>
          <div className="min-h-0 flex-1" style={{ borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)" }}>
            <SqlEditor value={draft.sql} onChange={(sql) => patch({ sql })} onRun={runQuery} completion={completion} />
          </div>
          <div className="flex h-[40%] min-h-[160px] flex-col overflow-hidden">
            {queryRunning ? (
              <div className="flex flex-1 items-center justify-center">
                <Spinner />
              </div>
            ) : result?.status === "FAILED" ? (
              <div className="p-4">
                <ErrorBanner message={result.error ?? "Query failed"} />
              </div>
            ) : result ? (
              <ResultGrid result={result} />
            ) : (
              <div className="flex flex-1 items-center justify-center" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                Run the query to see its result and pick the column to alert on.
              </div>
            )}
          </div>
        </div>

        {/* Alert panel */}
        <aside className="flex w-full shrink-0 flex-col border-t border-[var(--border)] xl:w-[320px] xl:border-l xl:border-t-0" aria-label="Alert settings">
          <div className="flex-1 overflow-y-auto px-4 py-3" style={{ fontSize: 13 }}>
            <h2 className="mb-3 font-semibold" style={{ fontSize: 15 }}>
              Alert
            </h2>

            <section className="pb-4" style={{ borderBottom: "1px solid var(--border)" }}>
              <h3 className="mb-1 font-semibold" style={{ fontSize: 14 }}>
                Condition
              </h3>
              <div className="mb-1" style={{ color: "var(--text-secondary)" }}>
                Trigger alert when
              </div>
              <div className="flex gap-1">
                <div className="w-32">
                  <Select
                    ariaLabel="Aggregation"
                    value={draft.aggregation ?? "first"}
                    onChange={(v) => patch({ aggregation: v as AlertAggregation })}
                    options={AGGREGATIONS.map((a) => ({ value: a.value, label: a.label }))}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <Select
                    ariaLabel="Column"
                    value={draft.column_name}
                    onChange={(v) => patch({ column_name: v })}
                    options={[{ value: "", label: "Select column" }, ...columnOptions.map((c) => ({ value: c, label: c }))]}
                  />
                </div>
                <div className="w-16">
                  <Select ariaLabel="Operator" value={draft.operator} onChange={(v) => patch({ operator: v })} options={OPERATORS} />
                </div>
              </div>
              <div className="mt-1 flex gap-1">
                <div className="w-36">
                  <Select
                    ariaLabel="Threshold type"
                    value={draft.threshold_type ?? "static"}
                    onChange={(v) => patch({ threshold_type: v as "static" | "column", threshold: v === "column" ? (columns[0] ?? "") : "0" })}
                    options={[
                      { value: "static", label: "Static value" },
                      { value: "column", label: "Column" },
                    ]}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  {draft.threshold_type === "column" ? (
                    <Select
                      ariaLabel="Threshold column"
                      value={draft.threshold}
                      onChange={(v) => patch({ threshold: v })}
                      options={[{ value: "", label: "Select column" }, ...thresholdColumns.map((c) => ({ value: c, label: c }))]}
                    />
                  ) : (
                    <Input aria-label="Threshold value" placeholder="Enter value" value={draft.threshold} onChange={(e) => patch({ threshold: e.target.value })} />
                  )}
                </div>
              </div>
              {columns.length === 0 && (
                <p className="mt-1" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  Run the query or test the condition to list the result columns.
                </p>
              )}
              <div className="mt-3 flex items-center gap-2">
                <Button size="sm" onClick={testCondition} loading={testing}>
                  Test condition
                </Button>
                {test && !testing && <AlertStatus state={test.state} />}
              </div>
              {test && !testing && (
                <p className="mt-2" style={{ fontSize: 12, color: test.error ? "var(--text-danger)" : "var(--text-secondary)" }}>
                  {test.error
                    ? test.error
                    : `${conditionText(draft).split(" ")[0]} = ${String(test.value)}${
                        draft.threshold_type === "column" ? `, threshold = ${String(test.threshold_value)}` : ""
                      } — the alert would ${test.state === "triggered" ? "trigger" : "not trigger"}.`}
                </p>
              )}
            </section>

            <section className="py-4" style={{ borderBottom: "1px solid var(--border)" }}>
              <h3 className="mb-2 font-semibold" style={{ fontSize: 14 }}>
                Notifications
              </h3>
              <div className="mb-1 font-medium">Notify</div>
              <div className="flex gap-1">
                <Input
                  aria-label="Webhook URL"
                  placeholder="Add a webhook destination (https://…)"
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addUrl();
                  }}
                />
                <Button size="sm" onClick={addUrl} disabled={!newUrl.trim()}>
                  Add
                </Button>
              </div>
              {(draft.notifications ?? []).length > 0 && (
                <ul className="mt-2 flex flex-col gap-1">
                  {(draft.notifications ?? []).map((u) => (
                    <li key={u} className="flex items-center gap-1 rounded px-2 py-1" style={{ background: "var(--bg-secondary, var(--table-header-bg))" }}>
                      <span className="mono min-w-0 flex-1 truncate" style={{ fontSize: 12 }} title={u}>
                        {u}
                      </span>
                      <IconButton title={`Remove ${u}`} onClick={() => patch({ notifications: (draft.notifications ?? []).filter((x) => x !== u) })}>
                        <X size={12} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Each destination receives a JSON payload when the alert changes state.
              </p>
              <div className="mb-1 mt-3 font-medium">When alerting, notify</div>
              <div className="flex items-center gap-2">
                <div className="w-48">
                  <Select
                    ariaLabel="Notification frequency"
                    value={draft.notify_mode ?? "once"}
                    onChange={(v) => patch({ notify_mode: v as "once" | "each" })}
                    options={[
                      { value: "once", label: "Once" },
                      { value: "each", label: "Each time alert is evaluated" },
                    ]}
                  />
                </div>
                <span>
                  until the status is <span style={{ color: "#3ba776" }}>OK</span>
                </span>
              </div>
            </section>

            <section className="py-3">
              <button className="flex w-full items-center font-semibold" style={{ fontSize: 14 }} onClick={() => setAdvancedOpen((v) => !v)} aria-expanded={advancedOpen}>
                Advanced
                <span className="ml-auto">{advancedOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</span>
              </button>
              {advancedOpen && (
                <div className="mt-3 flex flex-col gap-3">
                  <label className="flex items-center gap-2">
                    <Switch label="Notify on OK" checked={!!draft.notify_on_ok} onChange={(v) => patch({ notify_on_ok: v })} />
                    Notify when the alert returns to OK
                  </label>
                  <Field label="Empty result state">
                    <Select
                      ariaLabel="Empty result state"
                      value={draft.empty_result_state ?? "error"}
                      onChange={(v) => patch({ empty_result_state: v as "error" | "ok" | "triggered" })}
                      options={[
                        { value: "error", label: "Error" },
                        { value: "ok", label: "OK" },
                        { value: "triggered", label: "Triggered" },
                      ]}
                    />
                  </Field>
                  <Field label="Description">
                    <Textarea rows={3} value={draft.description ?? ""} onChange={(e) => patch({ description: e.target.value })} />
                  </Field>
                </div>
              )}
            </section>
          </div>
          <div className="flex justify-end gap-2 px-4 py-3" style={{ borderTop: "1px solid var(--border)" }}>
            <Button
              onClick={async () => {
                const s = await saveNow();
                if (s) onDone(s);
              }}
            >
              View alert
            </Button>
            <Button
              variant="primary"
              loading={running}
              onClick={async () => {
                const s = await saveNow();
                if (s) {
                  await onRunAlert(s);
                  onDone(s);
                }
              }}
            >
              Run alert
            </Button>
          </div>
        </aside>
      </div>

      {scheduleOpen && (
        <ScheduleDialog
          schedule={draft.schedule}
          paused={draft.paused}
          onClose={() => setScheduleOpen(false)}
          onSave={(schedule, paused) => {
            patch({ schedule, paused });
            setScheduleOpen(false);
          }}
        />
      )}
    </div>
  );
}

function ScheduleDialog({
  schedule: initial,
  paused: initialPaused,
  onClose,
  onSave,
}: {
  schedule: Schedule | null;
  paused: boolean;
  onClose: () => void;
  onSave: (schedule: Schedule | null, paused: boolean) => void;
}) {
  const [s, setS] = useState<Schedule>(initial ?? { kind: "interval", every: 5, unit: "minutes" });
  const [paused, setPaused] = useState(initial ? initialPaused : false);
  const [showCron, setShowCron] = useState(initial?.kind === "cron");
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit schedule"
      width={520}
      footer={
        <>
          {initial && (
            <Button className="mr-auto" onClick={() => onSave(null, true)}>
              Remove schedule
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => onSave(s, paused)}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" style={{ fontSize: 13 }}>
        {!showCron ? (
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Every" className="w-24">
              <Input
                type="number"
                min={1}
                value={s.kind === "interval" ? s.every ?? 5 : 1}
                onChange={(e) => setS({ kind: "interval", every: Math.max(1, Number(e.target.value)), unit: s.kind === "interval" ? s.unit ?? "minutes" : "minutes" })}
              />
            </Field>
            <Field label="Unit" className="w-36">
              <Select
                ariaLabel="Schedule unit"
                value={s.kind === "daily" ? "days" : s.kind === "interval" ? s.unit ?? "minutes" : "minutes"}
                onChange={(v) => setS(v === "days" ? { kind: "daily", at: "09:00" } : { kind: "interval", every: s.kind === "interval" ? s.every ?? 5 : 1, unit: v as "minutes" | "hours" })}
                options={[
                  { value: "minutes", label: "Minutes" },
                  { value: "hours", label: "Hours" },
                  { value: "days", label: "Day" },
                ]}
              />
            </Field>
            {s.kind === "daily" && (
              <Field label="At (UTC)" className="w-32">
                <Input type="time" value={s.at ?? "09:00"} onChange={(e) => setS({ kind: "daily", at: e.target.value })} />
              </Field>
            )}
          </div>
        ) : (
          <>
            <Field label="Quick presets">
              <Select
                ariaLabel="Cron preset"
                value={s.kind === "cron" ? s.cron ?? "" : ""}
                onChange={(v) => setS({ kind: "cron", cron: v, tz: s.tz ?? "UTC" })}
                options={[{ value: s.kind === "cron" ? s.cron ?? "" : "", label: "Custom…" }, ...CRON_PRESETS.map((p) => ({ value: p.value, label: p.label }))]}
              />
            </Field>
            <div className="flex gap-2">
              <Field label="Cron syntax" className="flex-1">
                <Input className="mono" value={s.kind === "cron" ? s.cron ?? "" : ""} onChange={(e) => setS({ kind: "cron", cron: e.target.value, tz: s.tz ?? "UTC" })} />
              </Field>
              <Field label="Timezone" className="w-36">
                <Input value={s.tz ?? "UTC"} onChange={(e) => setS({ ...s, kind: "cron", tz: e.target.value })} />
              </Field>
            </div>
          </>
        )}
        <span style={{ color: "var(--text-secondary)" }}>{scheduleLabel(s)}</span>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={showCron}
            onChange={(e) => {
              setShowCron(e.target.checked);
              setS(e.target.checked ? { kind: "cron", cron: "*/5 * * * *", tz: "UTC" } : { kind: "interval", every: 5, unit: "minutes" });
            }}
          />
          Show cron syntax
        </label>
        <label className="flex items-center gap-2">
          <Switch label="Schedule status" checked={!paused} onChange={(v) => setPaused(!v)} />
          {paused ? "Paused" : "Active"}
        </label>
      </div>
    </Modal>
  );
}
