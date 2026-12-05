"use client";

import { MoreVertical, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import React, { useState } from "react";

import {
  AboutGrid,
  ActivityLog,
  AliasesEditor,
  DeploymentJobLink,
  DeploymentStatus,
  DescriptionEditor,
  ModelIcon,
  SectionTitle,
  VersionStatusIcon,
  deploymentLogEntries,
} from "@/components/models/ModelParts";
import { outcomeOf } from "@/components/jobs/JobsPipelinesHeader";
import { PageHeader } from "@/components/shell/PageHeader";
import { Button, Dropdown, ErrorBanner, IconButton, Modal, SearchInput, Skeleton, Tabs, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { modelHref, modelHrefFromFullName, modelVersionHref } from "@/lib/models";
import { useAsync, useInterval } from "@/lib/useAsync";

export default function ModelVersionPage() {
  const params = useParams<{ catalog: string; schema: string; model: string; version: string }>();
  const catalog = decodeURIComponent(params.catalog);
  const schema = decodeURIComponent(params.schema);
  const name = decodeURIComponent(params.model);
  const versionNo = Number(params.version);
  const fullName = `${catalog}.${schema}.${name}`;
  const router = useRouter();
  const toast = useToast();

  const version = useAsync(() => api.catalog.modelVersion(fullName, versionNo), [fullName, versionNo]);
  const [tab, setTab] = useState("overview");
  const [deleting, setDeleting] = useState(false);
  const [copying, setCopying] = useState(false);
  const [busy, setBusy] = useState(false);

  const v = version.data;
  const lastRun = v?.deployments?.[0] ?? null;
  const deploying = !!lastRun && ["running", "pending"].includes(outcomeOf(lastRun.status));
  // Follow the deployment job run until it ends.
  useInterval(() => version.reload(), deploying ? 3000 : null);
  const [starting, setStarting] = useState(false);

  const startDeployment = async () => {
    setStarting(true);
    try {
      await api.catalog.startDeployment(fullName, versionNo);
      toast("Deployment job started", "success");
      version.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not start the deployment job", "danger");
    } finally {
      setStarting(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.catalog.dropModelVersion(fullName, versionNo);
      toast(`Version ${versionNo} of ${fullName} deleted`, "success");
      router.push(modelHref(catalog, schema, name));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the version", "danger");
      setBusy(false);
    }
  };

  const log = v
    ? [
        // Registration itself touches updated_at (finalize), so only a later
        // change, such as a description edit, counts as an update.
        ...(v.updated_at && v.created_at && v.updated_at - v.created_at > 5000
          ? [{ time: v.updated_at, text: `Model version ${versionNo} updated${v.updated_by ? ` by user ${v.updated_by}` : ""}` }]
          : []),
        { time: v.created_at, text: `Model version ${versionNo} registered${v.created_by ? ` by user ${v.created_by}` : ""}` },
        ...deploymentLogEntries(v.deployments ?? []),
      ].sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
    : [];

  return (
    <div className="pb-10">
      <PageHeader
        icon={<ModelIcon />}
        title={`${name} version ${versionNo}`}
        breadcrumbs={[
          { label: "Catalog Explorer", href: "/catalog" },
          { label: catalog, href: `/catalog/${encodeURIComponent(catalog)}` },
          { label: schema, href: `/catalog/${encodeURIComponent(catalog)}/${encodeURIComponent(schema)}` },
          { label: name, href: modelHref(catalog, schema, name) },
        ]}
        actions={
          <>
            <Dropdown
              trigger={
                <IconButton title="More actions">
                  <MoreVertical size={16} />
                </IconButton>
              }
              items={[{ label: "Delete", icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting(true) }]}
            />
            <Button variant="primary" onClick={() => setCopying(true)} disabled={!v}>
              Copy this version
            </Button>
          </>
        }
      />

      <div className="px-6">
        <Tabs active={tab} onChange={setTab} className="mb-5" tabs={[{ id: "overview", label: "Overview" }]} />

        {version.loading && <Skeleton style={{ height: 200 }} />}
        {version.error && <ErrorBanner message={version.error} onRetry={version.reload} />}

        {v && tab === "overview" && (
          <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_340px]">
            <div className="flex min-w-0 flex-col gap-7">
              <section>
                <SectionTitle>Description</SectionTitle>
                <DescriptionEditor
                  variant="link"
                  value={v.comment ?? ""}
                  onSave={async (comment) => {
                    await api.catalog.updateModelVersion(fullName, versionNo, comment);
                    version.reload();
                  }}
                />
              </section>

              <section>
                <SectionTitle>Artifacts</SectionTitle>
                <AboutGrid
                  rows={[
                    ["Source", <span key="s" className="mono break-all">{v.source || "—"}</span>],
                    ["Storage location", <span key="l" className="mono break-all">{v.storage_location || "—"}</span>],
                  ]}
                />
              </section>

              <section>
                <SectionTitle>Activity log</SectionTitle>
                <ActivityLog entries={log} />
              </section>
            </div>

            <aside>
              <SectionTitle>About this model version</SectionTitle>
              <AboutGrid
                rows={[
                  ["Created by", v.created_by || "—"],
                  ["Created at", formatDateTime(v.created_at)],
                  ["Last modified", formatDateTime(v.updated_at ?? v.created_at)],
                  ["Model ID", <span key="id" className="mono break-all">{v.id || "—"}</span>],
                  [
                    "Status",
                    <span key="st" className="inline-flex items-center gap-1.5">
                      <VersionStatusIcon status={v.status} />
                      {statusText(v.status)}
                    </span>,
                  ],
                  ["Source run", <span key="r" className="mono break-all">{v.run_id || "—"}</span>],
                ]}
              />
              <section className="mt-5 pt-5" style={{ borderTop: "1px solid var(--border)" }}>
                <SectionTitle>Deployment job</SectionTitle>
                {v.deployment_job ? (
                  <div className="flex flex-col items-start gap-2.5">
                    <DeploymentJobLink job={v.deployment_job} />
                    {lastRun && (
                      <div className="flex flex-col gap-0.5">
                        <DeploymentStatus run={lastRun} />
                        <span className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                          {formatDateTime(lastRun.started_at ?? lastRun.created_at)}
                        </span>
                      </div>
                    )}
                    <Button size="sm" onClick={startDeployment} loading={starting} disabled={deploying || !!v.deployment_job.missing}>
                      Start deployment job
                    </Button>
                  </div>
                ) : (
                  <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                    No deployment job is connected. Connect one on the{" "}
                    <Link href={modelHref(catalog, schema, name)}>model page</Link>.
                  </p>
                )}
              </section>
              <section className="mt-5 pt-5" style={{ borderTop: "1px solid var(--border)" }}>
                <SectionTitle>Aliases</SectionTitle>
                <AliasesEditor
                  aliases={v.aliases ?? []}
                  onAdd={async (alias) => {
                    await api.catalog.setModelAlias(fullName, alias, versionNo);
                    version.reload();
                  }}
                  onRemove={async (alias) => {
                    await api.catalog.deleteModelAlias(fullName, alias);
                    version.reload();
                  }}
                />
              </section>
            </aside>
          </div>
        )}
      </div>

      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete model version"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={remove} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete version {versionNo} of <span className="mono font-medium">{fullName}</span>? This cannot be undone.
        </p>
      </Modal>

      {copying && v && (
        <CopyVersionDialog
          sourceModel={fullName}
          source={v.source ?? ""}
          runId={v.run_id ?? ""}
          comment={v.comment ?? ""}
          onClose={() => setCopying(false)}
          onCopied={(target, n) => {
            setCopying(false);
            toast(`Copied to ${target} version ${n}`, "success");
            const [c, s, ...rest] = target.split(".");
            router.push(modelVersionHref(c, s, rest.join("."), n));
          }}
        />
      )}
    </div>
  );
}

function statusText(status?: string | null): string {
  const s = (status ?? "").toUpperCase();
  if (s === "READY") return "Ready";
  if (s.includes("FAIL")) return "Failed registration";
  return "Pending registration";
}

/** "Copy a model version": pick a destination model, which gets a new version
 *  pointing at the same artifacts. */
function CopyVersionDialog({
  sourceModel,
  source,
  runId,
  comment,
  onClose,
  onCopied,
}: {
  sourceModel: string;
  source: string;
  runId: string;
  comment: string;
  onClose: () => void;
  onCopied: (target: string, version: number) => void;
}) {
  const models = useAsync(() => api.catalog.models(), []);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const q = query.trim().toLowerCase();
  const options = (models.data ?? []).filter((m) => m.full_name !== sourceModel && (!q || m.full_name.toLowerCase().includes(q)));

  const copy = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const created = await api.catalog.addModelVersion(target, { source, run_id: runId, comment });
      onCopied(target, created.version);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not copy the version", "danger");
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Copy a model version"
      width={600}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={copy} loading={busy} disabled={!target}>
            Copy
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Search for a destination model" />
        <div className="max-h-64 overflow-auto rounded-[4px]" style={{ border: "1px solid var(--border)" }}>
          {models.loading && <div className="p-3"><Skeleton style={{ height: 40 }} /></div>}
          {models.data && options.length === 0 && (
            <div className="p-3" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              No other registered model matches. Register the destination model first.
            </div>
          )}
          {options.map((m) => (
            <button
              key={m.full_name}
              type="button"
              onClick={() => setTarget(m.full_name)}
              className="flex w-full flex-col items-start px-3 py-2 text-left"
              style={{
                background: target === m.full_name ? "var(--bg-info)" : "transparent",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <span style={{ fontSize: 13 }}>{m.name}</span>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{m.full_name}</span>
            </button>
          ))}
        </div>
        {target && (
          <p style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            A new version of <a href={modelHrefFromFullName(target)}>{target}</a> will point at the same artifacts.
          </p>
        )}
      </div>
    </Modal>
  );
}
