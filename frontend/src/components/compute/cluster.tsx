"use client";

import React from "react";

import type { ClusterOverview } from "@/lib/types";

/** The workspace has exactly one compute resource: the Spark standalone
 *  cluster with its Spark Connect server. It is listed and opened under this name. */
export const CLUSTER_NAME = "lakehouse-spark";
export const CLUSTER_HREF = "/compute/cluster";

export type ClusterState = "running" | "degraded" | "unreachable" | "restarting";

export function clusterState(data: ClusterOverview | null | undefined, restarting = false): ClusterState {
  if (restarting) return "restarting";
  if (!data) return "unreachable";
  if (data.connect.reachable && data.master.reachable) return "running";
  if (data.connect.reachable || data.master.reachable) return "degraded";
  return "unreachable";
}

const STATE_META: Record<ClusterState, { label: string; color: string }> = {
  running: { label: "Running", color: "var(--text-success)" },
  degraded: { label: "Degraded", color: "var(--text-warning)" },
  unreachable: { label: "Unreachable", color: "var(--text-danger)" },
  restarting: { label: "Restarting", color: "var(--text-secondary)" },
};

export function clusterStateLabel(state: ClusterState): string {
  return STATE_META[state].label;
}

/** Filled status dot, as in the compute list and the compute page title. */
export function StateDot({ state, size = 10 }: { state: ClusterState; size?: number }) {
  const meta = STATE_META[state];
  if (state === "restarting") {
    return (
      <span
        role="img"
        aria-label={meta.label}
        title={meta.label}
        className="inline-block animate-spin rounded-full"
        style={{ width: size, height: size, border: `2px solid ${meta.color}`, borderTopColor: "transparent" }}
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={meta.label}
      title={meta.label}
      className="inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: meta.color }}
    />
  );
}

export function runtimeLabel(data: ClusterOverview | null | undefined): string {
  return data?.connect.version ? `Apache Spark ${data.connect.version}` : "Apache Spark";
}

export function DetailList({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[200px_minmax(0,1fr)] gap-x-4 gap-y-2.5" style={{ fontSize: 13 }}>
      {items.map(([label, value]) => (
        <React.Fragment key={label}>
          <dt style={{ color: "var(--text-secondary)" }}>{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}
