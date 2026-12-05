"use client";

import { Info, MoreVertical, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import React, { useEffect, useState } from "react";

import {
  AboutGrid,
  ActivityLog,
  CopyNameButton,
  Chip,
  DeploymentJobSection,
  DeploymentStatus,
  DescriptionEditor,
  FavoriteStar,
  deploymentLogEntries,
  ModelIcon,
  SectionTitle,
  TagsEditor,
  VersionStatusIcon,
} from "@/components/models/ModelParts";
import { outcomeOf } from "@/components/jobs/JobsPipelinesHeader";
import { PageHeader } from "@/components/shell/PageHeader";
import { Button, DataTable, Dropdown, ErrorBanner, Field, IconButton, Input, Modal, Skeleton, Tabs, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { modelHref, modelVersionHref } from "@/lib/models";
import { useAsync, useInterval } from "@/lib/useAsync";
import { useWorkspaceUser } from "@/lib/workspaceUser";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EMPTY_VERSION = { source: "", run_id: "", comment: "" };

export default function ModelPage() {
  const params = useParams<{ catalog: string; schema: string; model: string }>();
  const catalog = decodeURIComponent(params.catalog);
  const schema = decodeURIComponent(params.schema);
  const name = decodeURIComponent(params.model);
  const fullName = `${catalog}.${schema}.${name}`;
  const user = useWorkspaceUser();
  const router = useRouter();
  const toast = useToast();

  const model = useAsync(() => api.catalog.model(fullName), [fullName]);
  const endpoints = useAsync(() => api.serving.list(), []);
  const [tab, setTab] = useState("overview");
  const [registering, setRegistering] = useState(false);
  const [version, setVersion] = useState(EMPTY_VERSION);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.workspace
      .trackRecent({ kind: "model", object_id: fullName, name: fullName, href: modelHref(catalog, schema, name) })
      .catch(() => {});
  }, [fullName, catalog, schema, name]);

  const m = model.data;
  const versions = m?.versions ?? [];
  const deploying = (m?.deployments ?? []).some((d) => ["running", "pending"].includes(outcomeOf(d.status)));
  // Follow a deployment job run until it ends.
  useInterval(() => model.reload(), deploying ? 3000 : null);

  const registerVersion = async () => {
    if (!version.source.trim()) return;
    setBusy(true);
    try {
      const created = await api.catalog.addModelVersion(fullName, version);
      toast(`Version ${created.version} registered`, "success");
      setRegistering(false);
      setVersion(EMPTY_VERSION);
      model.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not register the version", "danger");
    } finally {
      setBusy(false);
    }
  };

  const rename = async () => {
    const target = newName.trim();
    if (!NAME.test(target) || target === name) return;
    setBusy(true);
    try {
      await api.catalog.updateModel(fullName, { new_name: target });
      toast(`Model renamed to ${catalog}.${schema}.${target}`, "success");
      setRenaming(false);
      router.replace(modelHref(catalog, schema, target));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not rename the model", "danger");
    } finally {
      setBusy(false);
    }
  };

  const toggleFavorite = async () => {
    if (!m) return;
    try {
      await api.catalog.updateModel(fullName, { favorite: !m.favorite });
      model.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update favorites", "danger");
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.catalog.dropModel(fullName);
      toast(`Model ${fullName} deleted`, "success");
      router.push(`/catalog/${encodeURIComponent(catalog)}/${encodeURIComponent(schema)}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the model", "danger");
      setBusy(false);
    }
  };

  const log = [
    ...versions.map((v) => ({
      time: v.created_at,
      version: v.version,
      text: `Model version ${v.version} registered${v.created_by ? ` by user ${v.created_by}` : ""}`,
    })),
    ...(m?.created_at ? [{ time: m.created_at, text: `Model created${m.created_by ? ` by user ${m.created_by}` : ""}` }] : []),
    ...deploymentLogEntries(m?.deployments ?? []),
  ].sort((a, b) => (b.time ?? 0) - (a.time ?? 0));

  return (
    <div className="pb-10">
      <PageHeader
        icon={<ModelIcon />}
        title={
          <span className="flex items-center gap-1">
            {name}
            <CopyNameButton value={fullName} />
            {m && <FavoriteStar active={!!m.favorite} onToggle={() => void toggleFavorite()} />}
          </span>
        }
        breadcrumbs={[
          { label: "Catalog Explorer", href: "/catalog" },
          { label: catalog, href: `/catalog/${encodeURIComponent(catalog)}` },
          { label: schema, href: `/catalog/${encodeURIComponent(catalog)}/${encodeURIComponent(schema)}` },
        ]}
        actions={
          <>
            <Dropdown
              trigger={
                <IconButton title="More actions">
                  <MoreVertical size={16} />
                </IconButton>
              }
              items={[
                {
                  label: "Rename",
                  icon: <Pencil size={14} />,
                  onClick: () => {
                    setNewName(name);
                    setRenaming(true);
                  },
                },
                { label: "Delete", icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting(true) },
              ]}
            />
            <Button icon={<Plus size={14} />} onClick={() => setRegistering(true)}>
              Register version
            </Button>
            <Button
              variant="primary"
              disabled={!m?.latest_version}
              onClick={() =>
                router.push(`/serving/create?entity=${encodeURIComponent(fullName)}&version=${m?.latest_version ?? ""}`)
              }
            >
              Serve this model
            </Button>
          </>
        }
      />

      <div className="px-6">
        <Tabs
          active={tab}
          onChange={setTab}
          className="mb-5"
          tabs={[
            { id: "overview", label: "Overview" },
            { id: "details", label: "Details" },
          ]}
        />

        {model.loading && <Skeleton style={{ height: 240 }} />}
        {model.error && <ErrorBanner message={model.error} onRetry={model.reload} />}

        {m && tab === "overview" && (
          <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex min-w-0 flex-col gap-7">
              <section>
                <SectionTitle>Description</SectionTitle>
                <DescriptionEditor
                  value={m.comment ?? ""}
                  onSave={async (comment) => {
                    await api.catalog.updateModel(fullName, { comment });
                    model.reload();
                  }}
                />
              </section>

              <section>
                <SectionTitle>Versions</SectionTitle>
                <DataTable
                  dense
                  rows={versions}
                  keyOf={(v) => String(v.version)}
                  onRowClick={(v) => router.push(modelVersionHref(catalog, schema, name, v.version))}
                  emptyMessage="No versions yet. Register one with “Register version”, or log one from MLflow."
                  columns={[
                    { key: "status", header: "Status", width: 70, render: (v) => <VersionStatusIcon status={v.status} /> },
                    {
                      key: "version",
                      header: "Version",
                      width: 110,
                      render: (v) => (
                        <Link
                          href={modelVersionHref(catalog, schema, name, v.version)}
                          className="whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          Version {v.version}
                        </Link>
                      ),
                    },
                    {
                      key: "aliases",
                      header: "Aliases",
                      width: 150,
                      render: (v) =>
                        v.aliases?.length ? (
                          <span className="flex flex-wrap gap-1">
                            {v.aliases.map((a) => (
                              <Chip key={a} label={`alias ${a}`}>
                                @{a}
                              </Chip>
                            ))}
                          </span>
                        ) : null,
                    },
                    ...(m.deployment_job
                      ? [
                          {
                            key: "deployment",
                            header: "Deployment job status",
                            width: 180,
                            render: (v: (typeof versions)[number]) => <DeploymentStatus run={v.deployment} />,
                          },
                        ]
                      : []),
                    {
                      key: "endpoints",
                      header: "Active endpoints",
                      width: 150,
                      render: (v) => {
                        const serving = (endpoints.data ?? []).filter(
                          (e) =>
                            e.state !== "STOPPED" &&
                            e.served_entities.some((s) => s.entity_name === fullName && s.entity_version === v.version),
                        );
                        return serving.length ? (
                          <span className="flex flex-col gap-0.5">
                            {serving.map((e) => (
                              <Link
                                key={e.name}
                                href={`/serving/${encodeURIComponent(e.name)}`}
                                className="whitespace-nowrap"
                                onClick={(ev) => ev.stopPropagation()}
                              >
                                {e.name}
                              </Link>
                            ))}
                          </span>
                        ) : null;
                      },
                    },
                    { key: "time", header: "Time registered", width: 180, render: (v) => <span className="whitespace-nowrap">{formatDateTime(v.created_at)}</span> },
                    {
                      key: "by",
                      header: "Registered by",
                      width: 160,
                      render: (v) => <span style={{ color: "var(--text-secondary)" }}>{v.created_by || "—"}</span>,
                    },
                    {
                      key: "source",
                      header: "Source",
                      render: (v) => (
                        <span className="mono block truncate" style={{ fontSize: 12 }} title={v.source ?? ""}>
                          {v.source || "—"}
                        </span>
                      ),
                    },
                    {
                      key: "comment",
                      header: "Comment",
                      render: (v) => <span style={{ color: "var(--text-secondary)" }}>{v.comment || ""}</span>,
                    },
                  ]}
                />
              </section>

              <section>
                <SectionTitle extra={<span title="Registration and deployment job events for this model"><Info size={13} style={{ color: "var(--text-secondary)" }} /></span>}>
                  Activity log
                </SectionTitle>
                <ActivityLog entries={log} showVersion />
              </section>
            </div>

            <aside className="flex flex-col">
              <section className="pb-5" style={{ borderBottom: "1px solid var(--border)" }}>
                <SectionTitle>About this model</SectionTitle>
                <AboutGrid rows={[["Owner", m.owner || m.created_by || user || "—"]]} />
              </section>
              <section className="py-5" style={{ borderBottom: "1px solid var(--border)" }}>
                <SectionTitle>Deployment job</SectionTitle>
                <DeploymentJobSection fullName={fullName} job={m.deployment_job} onChange={model.reload} />
              </section>
              <section className="py-5" style={{ borderBottom: "1px solid var(--border)" }}>
                <SectionTitle>Tags</SectionTitle>
                <TagsEditor
                  tags={m.tags ?? {}}
                  onSave={async (tags) => {
                    await api.catalog.updateModel(fullName, { tags });
                    model.reload();
                  }}
                />
              </section>
              <section className="pt-5">
                <SectionTitle>Storage</SectionTitle>
                <p className="mono break-all" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {m.storage_location || "—"}
                </p>
              </section>
            </aside>
          </div>
        )}

        {m && tab === "details" && (
          <div className="max-w-3xl">
            <AboutGrid
              rows={[
                ["Full name", <span key="fn" className="mono">{m.full_name}</span>],
                ["Owner", m.owner || user || "—"],
                ["Created at", formatDateTime(m.created_at)],
                ["Created by", m.created_by || "—"],
                ["Last modified", formatDateTime(m.updated_at ?? m.created_at)],
                ["Modified by", m.updated_by || "—"],
                ["Storage location", <span key="sl" className="mono break-all">{m.storage_location || "—"}</span>],
                ["Model ID", <span key="id" className="mono">{m.id || "—"}</span>],
              ]}
            />
          </div>
        )}
      </div>

      <Modal
        open={registering}
        onClose={() => setRegistering(false)}
        title="Register model version"
        width={560}
        footer={
          <>
            <Button onClick={() => setRegistering(false)}>Cancel</Button>
            <Button variant="primary" onClick={registerVersion} loading={busy} disabled={!version.source.trim()}>
              Register
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Artifact location" required hint="Where the model files live, e.g. s3://lakehouse/models/churn/3">
            <Input
              className="mono"
              value={version.source}
              onChange={(e) => setVersion({ ...version, source: e.target.value })}
              placeholder="s3://lakehouse/models/…"
              autoFocus
            />
          </Field>
          <Field label="Source run ID">
            <Input className="mono" value={version.run_id} onChange={(e) => setVersion({ ...version, run_id: e.target.value })} />
          </Field>
          <Field label="Description">
            <Input value={version.comment} onChange={(e) => setVersion({ ...version, comment: e.target.value })} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={renaming}
        onClose={() => setRenaming(false)}
        title="Rename model"
        footer={
          <>
            <Button onClick={() => setRenaming(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={rename}
              loading={busy}
              disabled={!NAME.test(newName.trim()) || newName.trim() === name}
            >
              Rename
            </Button>
          </>
        }
      >
        <Field label="New name" hint={`The model stays in ${catalog}.${schema}.`}>
          <Input className="mono" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
        </Field>
      </Modal>

      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete model"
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
          Delete <span className="mono font-medium">{fullName}</span>
          {versions.length > 0 && ` and its ${versions.length} version${versions.length === 1 ? "" : "s"}`}? This cannot be undone.
        </p>
      </Modal>
    </div>
  );
}
