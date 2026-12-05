"use client";

import { FolderTree, MoreVertical, Plus, Trash2, Library } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import React, { useState } from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import { useWorkspaceSession } from "@/components/shell/WorkspaceSession";
import { Button, DataTable, Dropdown, EmptyState, ErrorBanner, Field, IconButton, Input, Modal, SearchInput, Skeleton, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { permissionsHref } from "@/lib/governance";
import { useAsync } from "@/lib/useAsync";

export default function CatalogDetailPage() {
  const { active, canManage } = useWorkspaceSession();
  const params = useParams<{ catalog: string }>();
  const catalog = decodeURIComponent(params.catalog);
  const router = useRouter();
  const toast = useToast();

  const schemas = useAsync(() => api.catalog.schemas(catalog), [catalog]);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  const rows = (schemas.data ?? []).filter((s) => s.name.toLowerCase().includes(search.toLowerCase()));

  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api.catalog.createSchema(catalog, { name: name.trim(), comment });
      toast(`Schema “${name}” created`, "success");
      setCreating(false);
      setName("");
      setComment("");
      schemas.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create schema", "danger");
    } finally {
      setBusy(false);
    }
  };

  const [deleting, setDeleting] = useState(false);
  const schemaCount = schemas.data?.length ?? 0;

  const dropCatalog = async () => {
    setBusy(true);
    try {
      const result = await api.catalog.dropCatalog(catalog, true);
      toast(`Catalog ${catalog} deleted`, "success");
      if (result.session_stale) {
        toast("Spark still lists the catalog until its session restarts (Compute → Restart session); work is running, so it was not restarted now.", "info");
      }
      router.push("/catalog");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete catalog", "danger");
      setBusy(false);
    }
  };

  const [droppingSchema, setDroppingSchema] = useState<string | null>(null);
  const drop = async () => {
    if (!droppingSchema) return;
    setBusy(true);
    try {
      await api.catalog.dropSchema(droppingSchema, true);
      toast(`Schema ${droppingSchema} deleted`, "success");
      setDroppingSchema(null);
      schemas.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete schema", "danger");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pb-10">
      <PageHeader
        title={catalog}
        objectIcon={<Library size={18} />}
        copyText={catalog}
        breadcrumbs={[{ label: "Catalog Explorer", href: "/catalog" }]}
        description="Schemas in this catalog"
        actions={canManage && (
          <>
            {active && <Button onClick={() => router.push(permissionsHref("catalog", catalog))}>Permissions</Button>}
            {catalog !== "unity" && (
              <Dropdown
                trigger={
                  <IconButton title="More actions">
                    <MoreVertical size={16} />
                  </IconButton>
                }
                items={[{ label: "Delete", icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting(true) }]}
              />
            )}
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
              Create schema
            </Button>
          </>
        )}
      />

      <div className="px-6">
        <SearchInput value={search} onChange={setSearch} placeholder="Filter schemas" className="mb-3 max-w-xs" />

        {schemas.loading && <Skeleton style={{ height: 160 }} />}
        {schemas.error && <ErrorBanner message={schemas.error} onRetry={schemas.reload} />}

        {schemas.data && schemas.data.length > 0 && (
          <div className="lh-card overflow-hidden">
            <DataTable
              rows={rows}
              keyOf={(row) => row.full_name}
              onRowClick={(row) => router.push(`/catalog/${encodeURIComponent(catalog)}/${encodeURIComponent(row.name)}`)}
              emptyMessage="No schemas match the filter."
              columns={[
                {
                  key: "name",
                  header: "Name",
                  render: (row) => (
                    <Link
                      href={`/catalog/${encodeURIComponent(catalog)}/${encodeURIComponent(row.name)}`}
                      className="inline-flex items-center gap-2 font-medium"
                    >
                      <FolderTree size={14} style={{ color: "var(--action-icon-default)" }} />
                      {row.name}
                    </Link>
                  ),
                },
                { key: "tables", header: "Tables", align: "right", width: 90, render: (row) => formatNumber(row.table_count ?? 0) },
                { key: "volumes", header: "Volumes", align: "right", width: 90, render: (row) => formatNumber(row.volume_count ?? 0) },
                { key: "functions", header: "Functions", align: "right", width: 100, render: (row) => formatNumber(row.function_count ?? 0) },
                {
                  key: "comment",
                  header: "Comment",
                  render: (row) => <span style={{ color: "var(--text-secondary)" }}>{row.comment || "—"}</span>,
                },
                {
                  key: "created",
                  header: "Created",
                  width: 180,
                  render: (row) => <span style={{ color: "var(--text-secondary)" }}>{formatDateTime(row.created_at)}</span>,
                },
                {
                  key: "actions",
                  header: "",
                  width: 44,
                  render: (row) => canManage && (
                    <IconButton
                      title="Delete schema"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDroppingSchema(row.full_name);
                      }}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  ),
                },
              ]}
            />
          </div>
        )}

        {schemas.data?.length === 0 && (
          <EmptyState
            icon={<FolderTree size={28} />}
            title="No schemas in this catalog"
            description="A schema groups tables, volumes and functions."
            action={canManage && <Button variant="primary" onClick={() => setCreating(true)}>Create schema</Button>}
          />
        )}
      </div>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title={`Create schema in ${catalog}`}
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
          <Field label="Schema name" required>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="bronze" autoFocus />
          </Field>
          <Field label="Comment">
            <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Raw ingested data" />
          </Field>
        </div>
      </Modal>
      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete catalog"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={dropCatalog} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete catalog <span className="mono font-medium">{catalog}</span>
          {schemaCount > 0 && ` and its ${schemaCount} schema${schemaCount === 1 ? "" : "s"}`}? Table files stay on disk, but
          their metadata is gone. This cannot be undone.
        </p>
      </Modal>
      <Modal
        open={!!droppingSchema}
        onClose={() => setDroppingSchema(null)}
        title="Delete schema"
        footer={
          <>
            <Button onClick={() => setDroppingSchema(null)}>Cancel</Button>
            <Button variant="danger" onClick={drop} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete schema <span className="mono font-medium">{droppingSchema}</span> and everything in it? Table files stay on disk, but
          their metadata is gone. This cannot be undone.
        </p>
      </Modal>
    </div>
  );
}
