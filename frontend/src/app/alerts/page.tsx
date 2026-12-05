"use client";

import { ArrowDown, ArrowUp, BellRing, ChevronDown, MoreVertical, Plus, Star } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useEffect, useRef, useState } from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import {
  Button,
  Dropdown,
  EmptyState,
  ErrorBanner,
  IconButton,
  Modal,
  SearchInput,
  SegmentedControl,
  Skeleton,
  Spinner,
  useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatRelative } from "@/lib/format";
import { scheduleLabel } from "@/lib/schedule";
import type { Alert } from "@/lib/types";
import { ALERT_STATES, AlertStatus, createDraftAlert } from "@/components/alerts/alertState";
import { useAsync } from "@/lib/useAsync";

function AlertsInner() {
  const alerts = useAsync(() => api.alerts.list(), []);
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("all");
  const [status, setStatus] = useState("any");
  const [sortAsc, setSortAsc] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Alert | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setCreating(true);
    try {
      const alert = await createDraftAlert();
      router.push(`/alerts/${alert.id}?edit=1`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the alert", "danger");
      setCreating(false);
    }
  };

  // `?new=1` (from the top bar's "New" menu) goes straight to a fresh alert editor.
  const handledNew = useRef(false);
  const wantsNew = params.get("new") === "1";
  useEffect(() => {
    if (!wantsNew || handledNew.current) return;
    handledNew.current = true;
    createDraftAlert()
      .then((alert) => router.replace(`/alerts/${alert.id}?edit=1`))
      .catch((err) => toast(err instanceof Error ? err.message : "Could not create the alert", "danger"));
  }, [wantsNew, router, toast]);

  const all = alerts.data ?? [];
  const term = search.trim().toLowerCase();
  const rows = all
    .filter((a) => scope !== "favorites" || a.favorite)
    .filter((a) => status === "any" || (a.state ?? "unknown") === status)
    .filter((a) => !term || a.name.toLowerCase().includes(term))
    .sort((a, b) => (sortAsc ? 1 : -1) * a.created_at.localeCompare(b.created_at));

  const patch = async (alert: Alert, body: Partial<Alert>, message?: string) => {
    try {
      const updated = await api.alerts.update(alert.id, body);
      alerts.setData(all.map((a) => (a.id === alert.id ? updated : a)));
      if (message) toast(message, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update the alert", "danger");
    }
  };

  const runNow = async (alert: Alert) => {
    try {
      const result = await api.alerts.evaluate(alert.id);
      const label = ALERT_STATES[result.state]?.label ?? result.state;
      toast(`${alert.name}: ${label}${result.value != null ? ` (value ${String(result.value)})` : ""}`, result.state === "ok" ? "success" : "danger");
      alerts.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Evaluation failed", "danger");
    }
  };

  const clone = async (alert: Alert) => {
    try {
      const copy = await api.alerts.clone(alert.id);
      toast(`Cloned to “${copy.name}”`, "success");
      alerts.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not clone", "danger");
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.alerts.remove(deleting.id);
      toast(`Alert “${deleting.name}” deleted`, "success");
      setDeleting(null);
      alerts.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete", "danger");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pb-10">
      <PageHeader
        title="Alerts"
        actions={
          <Button variant="primary" icon={<Plus size={14} />} onClick={create} loading={creating}>
            Create alert
          </Button>
        }
      />
      <div className="px-6">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={setSearch} placeholder="Filter alerts" className="w-80" />
          <SegmentedControl
            value={scope}
            onChange={setScope}
            options={[
              { value: "favorites", label: "Favorites" },
              { value: "all", label: "All alerts" },
            ]}
          />
          <Dropdown
            align="left"
            trigger={
              <Button aria-label="Status filter">
                {status === "any" ? "Status" : ALERT_STATES[status].label} <ChevronDown size={13} />
              </Button>
            }
            items={["any", "ok", "triggered", "error", "unknown"].map((s) => ({
              label: s === "any" ? "Any status" : ALERT_STATES[s].label,
              checked: status === s,
              onClick: () => setStatus(s),
            }))}
          />
        </div>

        {alerts.loading && !alerts.data && <Skeleton style={{ height: 160 }} />}
        {alerts.error && <ErrorBanner message={alerts.error} onRetry={alerts.reload} />}

        {alerts.data && all.length === 0 && (
          <EmptyState
            icon={<BellRing size={28} />}
            title="No alerts yet"
            description="An alert runs a query on a schedule, checks a condition on its result and notifies webhooks when it triggers."
            action={
              <Button variant="primary" icon={<Plus size={14} />} onClick={create} loading={creating}>
                Create alert
              </Button>
            }
          />
        )}

        {alerts.data && all.length > 0 && (
          <div className="lh-card overflow-hidden">
            <table className="w-full border-collapse" style={{ fontSize: 13 }}>
              <thead>
                <tr style={{ background: "var(--table-header-bg)", color: "var(--text-secondary)", fontSize: 12 }}>
                  {["", "Name", "Status", "Schedule", "Last evaluated"].map((h, i) => (
                    <th
                      key={i}
                      className="px-3 py-2 text-left font-medium"
                      style={{ borderBottom: "1px solid var(--border)", width: i === 0 ? 40 : undefined }}
                    >
                      {h}
                    </th>
                  ))}
                  <th className="w-44 px-3 py-2 text-left font-medium" style={{ borderBottom: "1px solid var(--border)" }}>
                    <button className="inline-flex items-center gap-1" onClick={() => setSortAsc((v) => !v)} aria-label="Sort by created at">
                      Created at {sortAsc ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                    </button>
                  </th>
                  <th className="w-12" style={{ borderBottom: "1px solid var(--border)" }} />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center" style={{ color: "var(--text-secondary)" }}>
                      No alerts match these filters.
                    </td>
                  </tr>
                )}
                {rows.map((a) => (
                  <tr
                    key={a.id}
                    className="group cursor-pointer hover:bg-[var(--table-row-hover)]"
                    style={{ borderBottom: "1px solid var(--border)" }}
                    onClick={() => router.push(`/alerts/${a.id}`)}
                  >
                    <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
                      <span className={a.favorite ? "" : "opacity-0 group-hover:opacity-100"}>
                        <IconButton
                          title={a.favorite ? "Remove from favorites" : "Add to favorites"}
                          active={a.favorite}
                          onClick={() => void patch(a, { favorite: !a.favorite })}
                        >
                          <Star size={13} fill={a.favorite ? "currentColor" : "none"} />
                        </IconButton>
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <Link href={`/alerts/${a.id}`} className="hover:underline" style={{ color: "var(--link)" }} onClick={(e) => e.stopPropagation()}>
                        {a.name}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <AlertStatus state={a.state} />
                    </td>
                    <td className="px-3 py-2" style={{ color: a.paused || !a.schedule ? "var(--text-secondary)" : "var(--text-primary)" }}>
                      {a.schedule ? `${a.paused ? "Paused - " : ""}${scheduleLabel(a.schedule)}` : ""}
                    </td>
                    <td className="px-3 py-2" style={{ color: "var(--text-secondary)" }}>
                      {a.last_checked_at ? formatRelative(a.last_checked_at) : "—"}
                    </td>
                    <td className="px-3 py-2" style={{ color: "var(--text-secondary)" }}>
                      {formatDateTime(a.created_at)}
                    </td>
                    <td className="px-2 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <Dropdown
                        trigger={
                          <IconButton title="More actions">
                            <MoreVertical size={14} />
                          </IconButton>
                        }
                        items={[
                          { label: "Open", onClick: () => router.push(`/alerts/${a.id}`) },
                          { label: "Edit", onClick: () => router.push(`/alerts/${a.id}?edit=1`) },
                          { label: "Run now", onClick: () => void runNow(a) },
                          ...(a.schedule
                            ? [
                                {
                                  label: a.paused ? "Resume schedule" : "Pause schedule",
                                  onClick: () => void patch(a, { paused: !a.paused }, a.paused ? "Schedule resumed" : "Schedule paused"),
                                },
                              ]
                            : []),
                          { label: a.favorite ? "Remove from favorites" : "Add to favorites", onClick: () => void patch(a, { favorite: !a.favorite }) },
                          { label: "Clone", onClick: () => void clone(a), divider: true },
                          { label: "Delete", danger: true, divider: true, onClick: () => setDeleting(a) },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete alert"
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" onClick={confirmDelete} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <b>{deleting?.name}</b> and its evaluation history? This cannot be undone.
        </p>
      </Modal>
    </div>
  );
}

export default function AlertsPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <AlertsInner />
    </Suspense>
  );
}
