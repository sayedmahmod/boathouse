"use client";

import { HardDriveDownload } from "lucide-react";
import React, { useState } from "react";

import { Button, Modal, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/useAsync";

/** Delta tables that exist in the warehouse directory but are missing from
 *  Unity Catalog (for example after the UC container was recreated). Shows a
 *  notice when there are any and registers the selected ones as EXTERNAL
 *  tables, reading their schema from the Delta log. */
export function UnregisteredTables({ onRegistered }: { onRegistered: () => void }) {
  const found = useAsync(() => api.catalog.unregisteredTables(), []);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const tables = found.data?.tables ?? [];
  if (tables.length === 0) return null;

  const openReview = () => {
    setSelected(new Set(tables.map((t) => t.full_name)));
    setOpen(true);
  };

  const toggle = (name: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(name);
    else next.delete(name);
    setSelected(next);
  };

  const register = async () => {
    setBusy(true);
    try {
      const { results } = await api.catalog.registerTables(tables.filter((t) => selected.has(t.full_name)));
      const failed = results.filter((r) => r.status !== "REGISTERED");
      const ok = results.length - failed.length;
      if (ok) toast(`Registered ${ok} table${ok === 1 ? "" : "s"}`, "success");
      for (const f of failed) toast(`${f.full_name}: ${f.error ?? "failed"}`, "danger");
      setOpen(false);
      found.reload();
      onRegistered();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not register the tables", "danger");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div
        className="mb-3 flex flex-wrap items-center gap-3 rounded-[4px] p-3"
        style={{ background: "var(--bg-info)", border: "1px solid var(--border)", fontSize: 13 }}
      >
        <HardDriveDownload size={16} style={{ color: "var(--action-icon-default)" }} />
        <span className="flex-1">
          {tables.length} Delta table{tables.length === 1 ? "" : "s"} in the warehouse directory {tables.length === 1 ? "is" : "are"} not
          registered in Unity Catalog.
        </span>
        <Button size="sm" onClick={openReview}>
          Review
        </Button>
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Register tables found on disk"
        width={640}
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={register} loading={busy} disabled={selected.size === 0}>
              Register {selected.size || ""}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3" style={{ fontSize: 13 }}>
          <p style={{ color: "var(--text-secondary)" }}>
            Each selected directory becomes an EXTERNAL Delta table; missing schemas are created. The schema comes from
            the Delta log, so no data is copied or changed.
          </p>
          <div className="flex flex-col gap-1">
            {tables.map((t) => (
              <label key={t.full_name} className="flex items-start gap-2 rounded-[4px] px-2 py-1.5" style={{ border: "1px solid var(--border)" }}>
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selected.has(t.full_name)}
                  onChange={(e) => toggle(t.full_name, e.target.checked)}
                />
                <span className="flex min-w-0 flex-col">
                  <span className="mono font-medium">{t.full_name}</span>
                  <span className="mono break-all" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                    {t.location}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </div>
      </Modal>
    </>
  );
}
