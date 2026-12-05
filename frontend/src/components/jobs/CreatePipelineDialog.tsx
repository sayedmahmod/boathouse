"use client";

import { useRouter } from "next/navigation";
import React, { useState } from "react";

import { Button, Field, Input, Modal, Select, Textarea, useToast } from "@/components/ui";
import { api } from "@/lib/api";

const EMPTY_FORM = { name: "", catalog: "unity", schema: "", dataset: "", sql: "", development: true };

/** "Create pipeline" dialog, opened from Jobs & Pipelines → Create → Pipeline
 *  and from the top bar's New menu. Opens the new pipeline when done. */
export function CreatePipelineDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const toast = useToast();
  const setCreating = (v: boolean) => {
    if (!v) onClose();
  };

  const create = async () => {
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      const pipeline = await api.pipelines.create({
        name: form.name.trim(),
        target_catalog: form.catalog.trim(),
        target_schema: form.schema.trim(),
        development: form.development,
        datasets: form.dataset.trim()
          ? [
              {
                name: form.dataset.trim(),
                type: "materialized_view",
                comment: "",
                sql: form.sql,
                partition_cols: [],
                incremental_key: "",
                expectations: [],
              },
            ]
          : [],
      });
      toast(`Pipeline “${pipeline.name}” created`, "success");
      setCreating(false);
      setForm(EMPTY_FORM);
      router.push(`/pipelines/${pipeline.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create pipeline", "danger");
    } finally {
      setBusy(false);
    }
  };

  return (
      <Modal
        open={open}
        onClose={() => setCreating(false)}
        title="Create pipeline"
        width={640}
        footer={
          <>
            <Button onClick={() => setCreating(false)}>Cancel</Button>
            <Button variant="primary" onClick={create} loading={busy} disabled={!form.name.trim()}>
              Create
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Pipeline name" required>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Sales medallion" autoFocus />
          </Field>
          <div className="flex gap-2">
            <Field label="Target catalog" className="flex-1">
              <Input className="mono" value={form.catalog} onChange={(e) => setForm({ ...form, catalog: e.target.value })} placeholder="unity" />
            </Field>
            <Field label="Target schema" className="flex-1">
              <Input className="mono" value={form.schema} onChange={(e) => setForm({ ...form, schema: e.target.value })} placeholder="gold" />
            </Field>
          </div>
          <Field label="First dataset name">
            <Input className="mono" value={form.dataset} onChange={(e) => setForm({ ...form, dataset: e.target.value })} placeholder="daily_orders" />
          </Field>
          <Field label="Dataset query" hint="Reference other datasets in this pipeline by their name; the graph is inferred from it.">
            <Textarea className="mono" rows={5} value={form.sql} onChange={(e) => setForm({ ...form, sql: e.target.value })} placeholder="SELECT order_date, sum(amount) total FROM unity.silver.orders GROUP BY order_date" />
          </Field>
          <Field label="Mode">
            <Select
              value={form.development ? "dev" : "prod"}
              onChange={(v) => setForm({ ...form, development: v === "dev" })}
              options={[
                { value: "dev", label: "Development — run straight away, fail fast" },
                { value: "prod", label: "Production — validate first, retry failures" },
              ]}
            />
          </Field>
        </div>
      </Modal>
  );
}
