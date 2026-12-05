"use client";

import { Ban, CheckCircle2, Clock, Loader2, Waypoints, Workflow, XCircle } from "lucide-react";
import Link from "next/link";
import React from "react";

/** Shared heading for workflows and runs. */
export function JobsPipelinesHeader({ active, actions }: { active: "list" | "runs"; actions?: React.ReactNode }) {
  const tabs = [
    { id: "list", label: "Jobs & pipelines", href: "/jobs" },
    { id: "runs", label: "Runs", href: "/job-runs" },
  ];
  return (
    <div className="px-6 pt-5">
      <div className="flex items-start justify-between gap-3">
        <h1 className="font-semibold" style={{ fontSize: 22, lineHeight: "30px" }}>
          Jobs &amp; Pipelines
        </h1>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      <div role="tablist" className="mt-3 flex gap-5" style={{ borderBottom: "1px solid var(--border)" }}>
        {tabs.map((t) => {
          const on = t.id === active;
          return (
            <Link
              key={t.id}
              href={t.href}
              role="tab"
              aria-selected={on}
              className="pb-2"
              style={{
                fontSize: 13,
                fontWeight: on ? 600 : 500,
                color: on ? "var(--text-primary)" : "var(--text-secondary)",
                borderBottom: on ? "2px solid var(--action-primary-bg)" : "2px solid transparent",
                marginBottom: -1,
              }}
            >
              {t.label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

export type RunKind = "job" | "pipeline";

/** Job / Pipeline type cell with its icon. */
export function KindLabel({ kind }: { kind: RunKind }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {kind === "job" ? <Workflow size={14} /> : <Waypoints size={14} />}
      {kind === "job" ? "Job" : "Pipeline"}
    </span>
  );
}

type Outcome = "success" | "failed" | "running" | "canceled" | "pending";

export function outcomeOf(status: string | null | undefined): Outcome {
  const s = (status ?? "").toUpperCase();
  if (["SUCCESS", "SUCCEEDED", "COMPLETED"].includes(s)) return "success";
  if (["FAILED", "ERROR", "TIMEDOUT", "TIMED_OUT", "INTERNAL_ERROR"].includes(s) || s.includes("FAIL")) return "failed";
  if (["RUNNING", "STARTING", "INITIALIZING", "SETTING_UP_TABLES", "TERMINATING"].includes(s)) return "running";
  if (["CANCELED", "CANCELLED", "SKIPPED", "STOPPED"].includes(s)) return "canceled";
  return "pending";
}

const LABEL: Record<Outcome, string> = {
  success: "Succeeded",
  failed: "Failed",
  running: "Running",
  canceled: "Canceled",
  pending: "Queued",
};

/** Circle icon indicating run status. */
export function RunStatusIcon({ status, size = 16 }: { status: string | null | undefined; size?: number }) {
  const o = outcomeOf(status);
  const title = status ? `${LABEL[o]} (${status.toLowerCase()})` : LABEL[o];
  const icon =
    o === "success" ? (
      <CheckCircle2 size={size} style={{ color: "var(--text-success)" }} />
    ) : o === "failed" ? (
      <XCircle size={size} style={{ color: "var(--text-danger)" }} />
    ) : o === "running" ? (
      <Loader2 size={size} className="animate-spin" style={{ color: "var(--link)" }} />
    ) : o === "canceled" ? (
      <Ban size={size} style={{ color: "var(--text-secondary)" }} />
    ) : (
      <Clock size={size} style={{ color: "var(--text-secondary)" }} />
    );
  return (
    <span title={title} className="inline-flex">
      {icon}
    </span>
  );
}

/** Icon plus word ("Succeeded"), for the Status column. */
export function RunStatusText({ status }: { status: string | null | undefined }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <RunStatusIcon status={status} size={15} />
      {LABEL[outcomeOf(status)]}
    </span>
  );
}

/** The last five runs, oldest first, with empty slots for missing runs. */
export function RecentRuns({ statuses }: { statuses: string[] }) {
  const last = statuses.slice(-5);
  const pad = 5 - last.length;
  return (
    <span className="inline-flex items-center gap-1.5">
      {Array.from({ length: pad }).map((_, i) => (
        <span key={`p${i}`} style={{ width: 12, height: 2, background: "var(--border-strong)", display: "inline-block", margin: "0 1px" }} />
      ))}
      {last.map((s, i) => (
        <RunStatusIcon key={i} status={s} />
      ))}
    </span>
  );
}

/** Label describing how a run was started. */
export function launchedLabel(trigger: string | undefined): string {
  const t = (trigger ?? "").toLowerCase();
  if (t.includes("sched") || t === "cron" || t === "periodic") return "By scheduler";
  if (t.includes("continuous")) return "Continuously";
  if (t.includes("retry") || t.includes("repair")) return "Repair";
  if (t === "model_version") return "By model version";
  if (t.includes("job") || t.includes("task")) return "By another job";
  if (t.includes("api")) return "By API";
  return "Manually";
}

/** "[TABLE_OR_VIEW_NOT_FOUND] …" → TABLE_OR_VIEW_NOT_FOUND; anything else → RunExecutionError. */
export function errorCode(error: string | null | undefined, status: string): string {
  if (outcomeOf(status) !== "failed") return "";
  const m = (error ?? "").match(/\[([A-Z][A-Z0-9_.]+)\]/);
  return m ? m[1] : "RunExecutionError";
}

/** "Dec 04, 2026, 01:09 AM" style start time. */
export function formatStart(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
