"use client";

import { ComputeConnections } from "@/components/integrations/IntegrationSettings";
import { ExternalLink, MoreVertical, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useState } from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import {
  CLUSTER_HREF,
  CLUSTER_NAME,
  StateDot,
  clusterState,
  runtimeLabel,
} from "@/components/compute/cluster";
import {
  Dropdown,
  ErrorBanner,
  IconButton,
  SearchInput,
  Skeleton,
  Tabs,
  useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatBytes, formatMB, formatNumber } from "@/lib/format";
import { useAsync, useInterval } from "@/lib/useAsync";

export default function ComputePage() {
  const router = useRouter();
  const toast = useToast();
  const cluster = useAsync(() => api.compute.cluster(), []);
  const metrics = useAsync(() => api.compute.metrics(2), []);
  const notebooks = useAsync(() => api.compute.notebooks(), []);
  const [search, setSearch] = useState("");
  const [restarting, setRestarting] = useState(false);

  useInterval(() => {
    cluster.reload();
    metrics.reload();
    notebooks.reload();
  }, 15000);

  const restart = async () => {
    setRestarting(true);
    try {
      const result = await api.compute.restartSession();
      toast(
        result.reachable
          ? `Spark Connect session restarted (Apache Spark ${result.version})`
          : "Session restart failed",
        result.reachable ? "success" : "danger",
      );
      cluster.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Restart failed", "danger");
    } finally {
      setRestarting(false);
    }
  };

  const data = cluster.data;
  const master = data?.master;
  const latest = metrics.data?.samples.at(-1);
  const state = clusterState(data, restarting);
  const visible =
    !search.trim() || CLUSTER_NAME.includes(search.trim().toLowerCase());
  const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
  const muted = { color: "var(--text-secondary)" };

  return (
    <div className="pb-10">
      <PageHeader title="Compute" />
      <div className="px-6">
        <ComputeConnections showSettings={false} />
        <Tabs
          active="all-purpose"
          onChange={() => undefined}
          className="mb-4"
          tabs={[{ id: "all-purpose", label: "All-purpose compute" }]}
        />
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Filter compute you have access to"
            className="w-80"
          />
        </div>

        {cluster.loading && !data && <Skeleton style={{ height: 120 }} />}
        {cluster.error && (
          <ErrorBanner message={cluster.error} onRetry={cluster.reload} />
        )}

        {data && (
          <div className="lh-card overflow-x-auto">
            <table className="w-full border-collapse" style={{ fontSize: 13 }}>
              <thead>
                <tr
                  style={{
                    background: "var(--table-header-bg)",
                    color: "var(--text-secondary)",
                    fontSize: 12,
                    borderBottom: "1px solid var(--border)",
                  }}
                >
                  <th className={`${th} w-16`}>State</th>
                  <th className={th}>Name</th>
                  <th className={th}>Runtime</th>
                  <th className={`${th} text-right`}>Active memory</th>
                  <th className={`${th} text-right`}>Active cores</th>
                  <th className={th}>Workers</th>
                  <th className={th}>Source</th>
                  <th className={`${th} text-right`}>Notebooks</th>
                  <th className="w-20" />
                </tr>
              </thead>
              <tbody>
                {!visible && (
                  <tr>
                    <td
                      colSpan={9}
                      className="px-4 py-10 text-center"
                      style={muted}
                    >
                      No compute matches the filter.
                    </td>
                  </tr>
                )}
                {visible && (
                  <tr
                    className="cursor-pointer hover:bg-[var(--table-row-hover)]"
                    style={{ borderBottom: "1px solid var(--border)" }}
                    onClick={() => router.push(CLUSTER_HREF)}
                  >
                    <td className="px-3 py-2">
                      <StateDot state={state} />
                    </td>
                    <td className="px-3 py-2">
                      <Link
                        href={CLUSTER_HREF}
                        className="font-medium hover:underline"
                        style={{ color: "var(--link)" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {CLUSTER_NAME}
                      </Link>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {runtimeLabel(data)}
                    </td>
                    <td
                      className="px-3 py-2 text-right whitespace-nowrap"
                      title="Memory used by the Spark containers"
                    >
                      {latest?.mem_used != null
                        ? formatBytes(latest.mem_used)
                        : "—"}
                    </td>
                    <td
                      className="px-3 py-2 text-right"
                      title="Cores of the Spark Connect driver, where tasks run"
                    >
                      {latest?.driver ? formatNumber(latest.driver.cores) : "—"}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap" style={muted}>
                      {master?.reachable
                        ? `${master.alive_workers} worker${master.alive_workers === 1 ? "" : "s"} · ${formatNumber(master.cores_total)} cores · ${formatMB(master.memory_total_mb)}`
                        : "Master unreachable"}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap" style={muted}>
                      Spark standalone
                    </td>
                    <td className="px-3 py-2 text-right">
                      {notebooks.data ? notebooks.data.length : "—"}
                    </td>
                    <td
                      className="px-2 py-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center justify-end gap-0.5">
                        <IconButton
                          title="Restart"
                          onClick={restart}
                          disabled={restarting}
                        >
                          <RotateCcw size={14} />
                        </IconButton>
                        <Dropdown
                          trigger={
                            <IconButton title="More actions">
                              <MoreVertical size={14} />
                            </IconButton>
                          }
                          items={[
                            {
                              label: "Configuration",
                              onClick: () => router.push(CLUSTER_HREF),
                            },
                            {
                              label: "Metrics",
                              onClick: () =>
                                router.push(`${CLUSTER_HREF}?tab=metrics`),
                            },
                            {
                              label: "Driver logs",
                              onClick: () =>
                                router.push(`${CLUSTER_HREF}?tab=driver-logs`),
                            },
                            {
                              label: "Spark UI",
                              onClick: () =>
                                router.push(`${CLUSTER_HREF}?tab=spark-ui`),
                            },
                            {
                              label: "Restart",
                              divider: true,
                              onClick: () => void restart(),
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {data && (
          <p
            className="mt-3 inline-flex flex-wrap items-center gap-x-3 gap-y-1"
            style={{ fontSize: 12, ...muted }}
          >
            Every query, notebook, job and pipeline in this workspace runs on
            this cluster through Spark Connect at{" "}
            <span className="mono">{data.connect.remote}</span>
            <a
              href={data.links.master_ui}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1"
            >
              Master UI <ExternalLink size={11} />
            </a>
          </p>
        )}
      </div>
    </div>
  );
}
