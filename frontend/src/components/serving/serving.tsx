"use client";

import { Ban, CheckCircle2, Loader2, Plus, X, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useEffect, useState } from "react";

import { Button, Input, Select, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import type { ServingEndpoint, ServingState, UCModel, UCModelVersion } from "@/lib/types";

export const SERVING_HREF = "/serving";
export const endpointHref = (name: string) => `/serving/${encodeURIComponent(name)}`;

const STATE: Record<ServingState, { label: string; icon: React.ReactNode }> = {
  READY: { label: "Ready", icon: <CheckCircle2 size={15} style={{ color: "var(--text-success)" }} /> },
  NOT_READY: { label: "Not ready (Updating)", icon: <Loader2 size={15} className="animate-spin" style={{ color: "var(--link)" }} /> },
  STOPPED: { label: "Stopped", icon: <Ban size={15} style={{ color: "var(--text-secondary)" }} /> },
  FAILED: { label: "Not ready (Update failed)", icon: <XCircle size={15} style={{ color: "var(--text-danger)" }} /> },
};

/** Endpoint or served entity state with its icon, as in the Serving list. */
export function ServingStateLabel({ state, title }: { state: ServingState; title?: string }) {
  const meta = STATE[state] ?? STATE.NOT_READY;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={title || meta.label}>
      {meta.icon}
      {meta.label}
    </span>
  );
}

export const isBusy = (e: ServingEndpoint | null | undefined) => e?.state === "NOT_READY";

/** Absolute invocation URL of an endpoint, shown and copied on its page. */
export function invocationUrl(e: ServingEndpoint): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}${e.invocation_path}`;
}

interface EntityRow {
  entity_name: string;
  entity_version: string;
  traffic_percentage: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;

export function EndpointForm({
  existing,
  initialEntity,
  initialVersion,
}: {
  existing?: ServingEndpoint;
  initialEntity?: string;
  initialVersion?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(existing?.name ?? "");
  const [rows, setRows] = useState<EntityRow[]>(
    existing
      ? existing.served_entities.map((e) => ({
          entity_name: e.entity_name,
          entity_version: String(e.entity_version),
          traffic_percentage: String(e.traffic_percentage),
        }))
      : [{ entity_name: initialEntity ?? "", entity_version: initialVersion ?? "", traffic_percentage: "100" }],
  );
  const [tags, setTags] = useState<{ key: string; value: string }[]>(
    Object.entries(existing?.tags ?? {}).map(([key, value]) => ({ key, value })),
  );
  const [models, setModels] = useState<UCModel[] | null>(null);
  const [versions, setVersions] = useState<Record<string, UCModelVersion[]>>({});
  const [busy, setBusy] = useState(false);

  const loadVersions = (fullName: string) => {
    if (!fullName || versions[fullName]) return;
    api.catalog
      .model(fullName)
      .then((m) => setVersions((v) => ({ ...v, [fullName]: m.versions ?? [] })))
      .catch(() => setVersions((v) => ({ ...v, [fullName]: [] })));
  };

  useEffect(() => {
    api.catalog
      .models()
      .then(setModels)
      .catch(() => setModels([]));
    const wanted = new Set((existing?.served_entities.map((e) => e.entity_name) ?? []).concat(initialEntity ? [initialEntity] : []));
    for (const fullName of wanted) {
      api.catalog
        .model(fullName)
        .then((m) => setVersions((v) => ({ ...v, [fullName]: m.versions ?? [] })))
        .catch(() => undefined);
    }
  }, [existing, initialEntity]);

  const update = (i: number, patch: Partial<EntityRow>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  const traffic = rows.reduce((sum, r) => sum + (Number(r.traffic_percentage) || 0), 0);
  const complete = rows.length > 0 && rows.every((r) => r.entity_name && r.entity_version);
  const nameOk = !!existing || NAME.test(name);
  const valid = nameOk && complete && traffic === 100;

  const submit = async () => {
    setBusy(true);
    const served = rows.map((r) => ({
      entity_name: r.entity_name,
      entity_version: Number(r.entity_version),
      traffic_percentage: Number(r.traffic_percentage),
    }));
    const tagMap = Object.fromEntries(tags.filter((t) => t.key.trim()).map((t) => [t.key.trim(), t.value]));
    try {
      if (existing) {
        const same =
          served.length === existing.served_entities.length &&
          served.every((x, i) => {
            const old = existing.served_entities[i];
            return x.entity_name === old.entity_name && x.entity_version === old.entity_version && x.traffic_percentage === old.traffic_percentage;
          });
        // Changing only tags must not reload the served models.
        if (!same) await api.serving.updateConfig(existing.name, served);
        await api.serving.update(existing.name, { tags: tagMap });
        toast(`Endpoint ${existing.name} updated`, "success");
        router.push(endpointHref(existing.name));
      } else {
        await api.serving.create({ name, served_entities: served, tags: tagMap });
        toast(`Endpoint ${name} created`, "success");
        router.push(endpointHref(name));
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the endpoint", "danger");
      setBusy(false);
    }
  };

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const muted = { color: "var(--text-secondary)" };

  return (
    <div className="max-w-6xl">
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="lh-card min-w-0 p-4">
          <h2 className="mb-3 text-base font-semibold">Traffic routing</h2>
          <div className="flex flex-col items-start gap-3">
            {rows.map((row, i) => (
              <div key={i} className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-secondary)] p-3">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-semibold" style={{ fontSize: 15 }}>
                    Model route {i + 1}
                  </h3>
                  {rows.length > 1 && (
                    <button aria-label="Remove served entity" title="Remove served entity" onClick={() => setRows((current) => {
                      const remaining = current.filter((_, index) => index !== i);
                      return remaining.length === 1 ? [{ ...remaining[0], traffic_percentage: "100" }] : remaining;
                    })}>
                      <X size={16} />
                    </button>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px_110px]">
                  <div>
                    <div className="mb-1 font-semibold" style={{ fontSize: 13 }}>
                      Entity
                    </div>
                    <Select
                      ariaLabel="Entity"
                      value={row.entity_name}
                      onChange={(v) => {
                        update(i, { entity_name: v, entity_version: "" });
                        loadVersions(v);
                      }}
                      options={[
                        { value: "", label: models ? "Select an entity" : "Loading models…" },
                        ...(models ?? []).map((m) => ({ value: m.full_name, label: m.full_name })),
                        ...(row.entity_name && models && !models.some((m) => m.full_name === row.entity_name)
                          ? [{ value: row.entity_name, label: row.entity_name }]
                          : []),
                      ]}
                    />
                  </div>
                  <div>
                    <div className="mb-1 font-semibold" style={{ fontSize: 13 }}>
                      Version
                    </div>
                    <Select
                      ariaLabel="Version"
                      value={row.entity_version}
                      disabled={!row.entity_name}
                      onChange={(v) => update(i, { entity_version: v })}
                      options={[
                        { value: "", label: "—" },
                        ...(versions[row.entity_name] ?? []).map((v) => ({ value: String(v.version), label: String(v.version) })),
                        ...(row.entity_version && !(versions[row.entity_name] ?? []).some((v) => String(v.version) === row.entity_version)
                          ? [{ value: row.entity_version, label: row.entity_version }]
                          : []),
                      ]}
                    />
                  </div>
                  <div>
                    <div className="mb-1 font-semibold" style={{ fontSize: 13 }}>
                      Traffic (%)
                    </div>
                    <Input
                      aria-label="Traffic (%)"
                      type="number"
                      min={0}
                      max={100}
                      value={row.traffic_percentage}
                      disabled={rows.length === 1}
                      onChange={(e) => update(i, { traffic_percentage: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            ))}
            <p className="text-xs tabular-nums" style={traffic === 100 ? muted : { color: "var(--text-danger)" }} aria-live="polite">
              {traffic === 100 ? "100% traffic assigned" : `Assign 100% of traffic before saving. Currently ${traffic}%.`}
            </p>
            <Button
              icon={<Plus size={14} />}
              onClick={() =>
                setRows((r) => [
                  ...r.map((x) => (r.length === 1 ? { ...x, traffic_percentage: "50" } : x)),
                  { entity_name: "", entity_version: "", traffic_percentage: r.length === 1 ? "50" : "0" },
                ])
              }
            >
              Add served entity
            </Button>
          </div>
        </section>
        <div className="grid min-w-0 gap-4">
          <section className="lh-card p-4">
            <h2 className="mb-3 text-base font-semibold">Endpoint address</h2>
            <div>
              <div className="font-semibold" style={{ fontSize: 13 }}>
                Name
              </div>
              <p className="mb-1.5" style={{ ...muted, fontSize: 12 }}>
                Endpoint name cannot be changed after creation.
              </p>
              <Input aria-label="Endpoint name" value={name} disabled={!!existing} onChange={(e) => setName(e.target.value)} />
              {!nameOk && name && (
                <p className="mt-1" style={{ fontSize: 12, color: "var(--text-danger)" }}>
                  Use letters, digits, “-” and “_”, starting with a letter or digit.
                </p>
              )}
              <p className="mt-2 break-all" style={{ ...muted, fontSize: 12 }}>
                <b>URL preview:</b> {origin}/api/serving-endpoints/{name}
              </p>
            </div>
          </section>
          <section className="lh-card p-4">
            <h2 className="mb-3 text-base font-semibold">Tags</h2>
            <div className="flex flex-col items-start gap-2">
              {tags.map((t, i) => (
                <div key={i} className="flex w-full max-w-xl items-center gap-2">
                  <Input aria-label="Tag key" placeholder="Key" value={t.key} onChange={(e) => setTags((x) => x.map((y, j) => (j === i ? { ...y, key: e.target.value } : y)))} />
                  <Input aria-label="Tag value" placeholder="Value" value={t.value} onChange={(e) => setTags((x) => x.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)))} />
                  <button aria-label="Remove tag" title="Remove tag" onClick={() => setTags((x) => x.filter((_, j) => j !== i))}>
                    <X size={15} />
                  </button>
                </div>
              ))}
              <Button size="sm" icon={<Plus size={13} />} onClick={() => setTags((x) => [...x, { key: "", value: "" }])}>
                Add tag
              </Button>
            </div>
          </section>
        </div>
      </div>

      <div className="flex justify-end gap-2 py-5">
        <Button onClick={() => router.push(existing ? endpointHref(existing.name) : SERVING_HREF)}>Cancel</Button>
        <Button variant="primary" onClick={submit} loading={busy} disabled={!valid}>
          {existing ? "Update" : "Create"}
        </Button>
      </div>
    </div>
  );
}
