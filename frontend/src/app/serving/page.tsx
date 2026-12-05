"use client";

import { Boxes, CloudCog, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useState } from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import { SERVING_HREF, ServingStateLabel, endpointHref, isBusy } from "@/components/serving/serving";
import { Badge, Button, EmptyState, ErrorBanner, SearchInput, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { formatRelative } from "@/lib/format";
import { useAsync, useInterval } from "@/lib/useAsync";
import { useWorkspaceUser } from "@/lib/workspaceUser";

export default function ServingPage() {
  const router = useRouter();
  const user = useWorkspaceUser();
  const endpoints = useAsync(() => api.serving.list(), []);
  const [search, setSearch] = useState("");
  const [mine, setMine] = useState(false);
  useInterval(() => endpoints.reload(), (endpoints.data ?? []).some(isBusy) ? 3000 : null);

  const term = search.trim().toLowerCase();
  const rows = (endpoints.data ?? [])
    .filter((e) => !term || e.name.toLowerCase().includes(term))
    .filter((e) => !mine || e.created_by === user);
  const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
  const muted = { color: "var(--text-secondary)" };

  return (
    <div className="pb-10">
      <PageHeader
        title="Serving endpoints"
        actions={
          <Button variant="primary" onClick={() => router.push(`${SERVING_HREF}/create`)}>
            Create serving endpoint
          </Button>
        }
      />
      <div className="px-6">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={setSearch} placeholder="Filter serving endpoints by name" className="w-80" />
          <label
            className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-[4px] px-3"
            style={{ border: "1px solid var(--action-default-border)", fontSize: 13 }}
          >
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} aria-label="Owned by me" />
            Owned by me
          </label>
        </div>

        {endpoints.loading && !endpoints.data && <Skeleton style={{ height: 160 }} />}
        {endpoints.error && <ErrorBanner message={endpoints.error} onRetry={endpoints.reload} />}

        {endpoints.data && endpoints.data.length === 0 && (
          <EmptyState
            icon={<CloudCog size={28} />}
            title="No serving endpoints yet"
            description="Serve a registered model version as a REST endpoint. Its version must hold an MLflow model."
            action={
              <Button variant="primary" icon={<Plus size={14} />} onClick={() => router.push(`${SERVING_HREF}/create`)}>
                Create serving endpoint
              </Button>
            }
          />
        )}

        {endpoints.data && endpoints.data.length > 0 && (
          <div className="lh-card overflow-x-auto">
            <table className="w-full border-collapse" style={{ fontSize: 13 }}>
              <thead>
                <tr style={{ background: "var(--table-header-bg)", ...muted, fontSize: 12, borderBottom: "1px solid var(--border)" }}>
                  <th className={th}>Name</th>
                  <th className={th}>State</th>
                  <th className={th}>Served entities</th>
                  <th className={th}>Tags</th>
                  <th className={th}>Task</th>
                  <th className={th}>Created by</th>
                  <th className={th}>Last modified</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center" style={muted}>
                      No serving endpoints match the filter.
                    </td>
                  </tr>
                )}
                {rows.map((e) => (
                  <tr
                    key={e.name}
                    className="cursor-pointer hover:bg-[var(--table-row-hover)]"
                    style={{ borderBottom: "1px solid var(--border)" }}
                    onClick={() => router.push(endpointHref(e.name))}
                  >
                    <td className="px-3 py-2">
                      <Link
                        href={endpointHref(e.name)}
                        className="inline-flex items-center gap-1.5"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        <CloudCog size={14} />
                        {e.name}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <ServingStateLabel state={e.state} title={e.state_message} />
                    </td>
                    <td className="px-3 py-2">
                      {e.served_entities.length === 0 ? (
                        <span style={muted}>No served entities</span>
                      ) : (
                        <span className="flex flex-col gap-0.5">
                          {e.served_entities.map((s) => (
                            <span key={s.name} className="inline-flex items-center gap-1.5">
                              <Boxes size={13} style={muted} />
                              {s.entity_name.split(".").at(-1)} v{s.entity_version}
                              {e.served_entities.length > 1 && <span style={muted}>({s.traffic_percentage}%)</span>}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className="flex flex-wrap gap-1">
                        {Object.entries(e.tags).map(([k, v]) => (
                          <Badge key={k}>{v ? `${k}: ${v}` : k}</Badge>
                        ))}
                      </span>
                    </td>
                    <td className="px-3 py-2" style={muted}>
                      {e.task}
                    </td>
                    <td className="px-3 py-2" style={muted}>
                      {e.created_by}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap" style={muted} title={e.updated_at}>
                      {formatRelative(e.updated_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
