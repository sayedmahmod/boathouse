"use client";

import { Boxes, Network, Plus, Star } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useEffect, useState } from "react";

import { ExternalModels } from "@/components/integrations/ExternalModels";
import { PageHeader } from "@/components/shell/PageHeader";
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  ErrorBanner,
  Field,
  IconButton,
  Input,
  Modal,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
  Spinner,
  Tabs,
  Textarea,
  useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { modelHrefFromFullName, modelVersionHref } from "@/lib/models";
import { useAsync } from "@/lib/useAsync";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EMPTY_FORM = { catalog: "unity", schema: "ml", name: "", comment: "" };

function ModelsInner() {
  const models = useAsync(() => api.catalog.models(), []);
  const catalogs = useAsync(() => api.catalog.catalogs(), []);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("all");
  const [creating, setCreating] = useState(false);
  const [creatingExternal, setCreatingExternal] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const router = useRouter();

  // /models?new=1 (from the "New" menu) opens the register dialog.
  const params = useSearchParams();
  const external = params.get("view") === "external";
  const wantsNew = params.get("new") === "1";
  const [seenNew, setSeenNew] = useState(false);
  if (wantsNew !== seenNew) {
    setSeenNew(wantsNew);
    if (wantsNew) setCreating(true);
  }
  // Old links of the form /models?model=catalog.schema.name go to the model page.
  const wantsModel = params.get("model");
  useEffect(() => {
    if (wantsModel && wantsModel.split(".").length >= 3) router.replace(modelHrefFromFullName(wantsModel));
  }, [wantsModel, router]);

  const query = search.trim().toLowerCase();
  const rows = (models.data ?? []).filter(
    (m) =>
      (scope !== "favorites" || m.favorite) &&
      (!query ||
        m.full_name.toLowerCase().includes(query) ||
        (m.comment ?? "").toLowerCase().includes(query) ||
        Object.entries(m.tags ?? {}).some(([k, v]) => `${k}:${v}`.toLowerCase().includes(query))),
  );

  const toggleFavorite = async (fullName: string, favorite: boolean) => {
    try {
      await api.catalog.updateModel(fullName, { favorite });
      models.setData((models.data ?? []).map((m) => (m.full_name === fullName ? { ...m, favorite } : m)));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update favorites", "danger");
    }
  };

  const formError =
    (form.schema && !NAME.test(form.schema) && "Schema names use letters, digits and underscores.") ||
    (form.name && !NAME.test(form.name) && "Model names use letters, digits and underscores.") ||
    null;

  const register = async () => {
    if (!form.name.trim() || !form.schema.trim() || formError) return;
    setBusy(true);
    try {
      const model = await api.catalog.registerModel({
        catalog: form.catalog,
        schema_name: form.schema.trim(),
        name: form.name.trim(),
        comment: form.comment,
      });
      toast(`Model “${model.full_name}” registered`, "success");
      setCreating(false);
      setForm(EMPTY_FORM);
      router.push(modelHrefFromFullName(model.full_name));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not register the model", "danger");
    } finally {
      setBusy(false);
    }
  };

  const navigation = <Tabs
    className="mb-4"
    active={external ? "external" : "catalog"}
    onChange={(value) => router.push(value === "external" ? "/models?view=external" : "/models")}
    tabs={[{ id: "catalog", label: "Unity Catalog models" }, { id: "external", label: "External models" }]}
  />;

  if (external) return (
    <div className="pb-10">
      <PageHeader title="Models" description="Models available through API providers and local adapters"
        actions={<Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreatingExternal(true)}>Register external model</Button>} />
      <div className="px-6">
        {navigation}
        <ExternalModels creating={creatingExternal} setCreating={setCreatingExternal} />
      </div>
    </div>
  );

  return (
    <div className="pb-10">
      <PageHeader
        title="Models"
        description="Registered models in Unity Catalog across all catalogs and schemas"
        actions={
          <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
            Register model
          </Button>
        }
      />

      <div className="px-6">
        {navigation}
        {models.loading && <Skeleton style={{ height: 160 }} />}
        {models.error && <ErrorBanner message={models.error} onRetry={models.reload} />}

        {models.data && models.data.length === 0 && (
          <EmptyState
            icon={<Boxes size={28} />}
            title="No registered models"
            description="Register a model to track its versions and where their artifacts live. MLflow clients pointed at Unity Catalog register here too."
            action={<Button variant="primary" onClick={() => setCreating(true)}>Register model</Button>}
          />
        )}

        {models.data && models.data.length > 0 && (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <SearchInput value={search} onChange={setSearch} placeholder="Filter models" className="w-80" />
              <SegmentedControl
                value={scope}
                onChange={setScope}
                options={[
                  { value: "favorites", label: "Favorites" },
                  { value: "all", label: "All models" },
                ]}
              />
            </div>
            <div className="lh-card overflow-hidden">
              <DataTable
                rows={rows}
                keyOf={(row) => row.full_name}
                onRowClick={(row) => router.push(modelHrefFromFullName(row.full_name))}
                emptyMessage={scope === "favorites" && !query ? "No favorite models. Star one to pin it here." : "No model matches the filter"}
                columns={[
                  {
                    key: "star",
                    header: "",
                    width: 44,
                    render: (row) => (
                      <span onClick={(e) => e.stopPropagation()} className="inline-flex">
                        <IconButton
                          title={row.favorite ? "Remove from favorites" : "Add to favorites"}
                          active={row.favorite}
                          onClick={() => void toggleFavorite(row.full_name, !row.favorite)}
                        >
                          <Star size={13} fill={row.favorite ? "currentColor" : "none"} />
                        </IconButton>
                      </span>
                    ),
                  },
                  {
                    key: "name",
                    header: "Name",
                    render: (row) => (
                      <span className="flex items-center gap-2">
                        <Network size={14} style={{ color: "var(--text-secondary)" }} />
                        <span className="flex min-w-0 flex-col">
                          <Link href={modelHrefFromFullName(row.full_name)} onClick={(e) => e.stopPropagation()} className="font-medium">
                            {row.name}
                          </Link>
                          <span className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>{row.full_name}</span>
                        </span>
                      </span>
                    ),
                  },
                  {
                    key: "latest",
                    header: "Latest version",
                    width: 130,
                    render: (row) =>
                      row.latest_version ? (
                        <Link
                          href={modelVersionHref(row.catalog_name, row.schema_name, row.name, row.latest_version)}
                          onClick={(e) => e.stopPropagation()}
                        >
                          Version {row.latest_version}
                        </Link>
                      ) : (
                        <span style={{ color: "var(--text-secondary)" }}>—</span>
                      ),
                  },
                  {
                    key: "tags",
                    header: "Tags",
                    width: 200,
                    render: (row) => (
                      <span className="flex flex-wrap gap-1">
                        {Object.entries(row.tags ?? {}).map(([k, v]) => (
                          <Badge key={k}>{v ? `${k}: ${v}` : k}</Badge>
                        ))}
                      </span>
                    ),
                  },
                  {
                    key: "by",
                    header: "Created by",
                    width: 160,
                    render: (row) => <span style={{ color: "var(--text-secondary)" }}>{row.created_by || row.owner || "—"}</span>,
                  },
                  {
                    key: "updated",
                    header: "Last modified",
                    width: 170,
                    render: (row) => <span style={{ color: "var(--text-secondary)" }}>{formatDateTime(row.updated_at ?? row.created_at)}</span>,
                  },
                  {
                    key: "comment",
                    header: "Description",
                    render: (row) => <span style={{ color: "var(--text-secondary)" }}>{row.comment || ""}</span>,
                  },
                ]}
              />
            </div>
          </>
        )}
      </div>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="Register model"
        footer={
          <>
            <Button onClick={() => setCreating(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={register}
              loading={busy}
              disabled={!form.name.trim() || !form.schema.trim() || !!formError}
            >
              Register
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Model name" required>
            <Input
              className="mono"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="churn_classifier"
              autoFocus
            />
          </Field>
          <div className="flex gap-2">
            <Field label="Catalog" className="flex-1">
              <Select
                value={form.catalog}
                onChange={(catalog) => setForm({ ...form, catalog })}
                options={(catalogs.data ?? [{ name: "unity" }]).map((c) => ({ value: c.name, label: c.name }))}
              />
            </Field>
            <Field
              label="Schema"
              className="flex-1"
              hint="Created with model storage when it does not exist."
            >
              <Input className="mono" value={form.schema} onChange={(e) => setForm({ ...form, schema: e.target.value })} placeholder="ml" />
            </Field>
          </div>
          <Field label="Description">
            <Textarea rows={2} value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
          </Field>
          {formError && <div style={{ fontSize: 12, color: "var(--text-danger)" }}>{formError}</div>}
        </div>
      </Modal>

    </div>
  );
}

export default function ModelsPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <ModelsInner />
    </Suspense>
  );
}
