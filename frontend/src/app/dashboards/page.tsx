"use client";

import { LayoutDashboard } from "lucide-react";
import { useRouter } from "next/navigation";
import React, { Suspense, useRef, useState } from "react";

import { ObjectList } from "@/components/lists/ObjectList";
import { useCreateOnNew } from "@/components/lists/useCreateOnNew";
import { Badge, Spinner, useToast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { localStamp } from "@/lib/format";
import type { Dashboard } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

function DashboardsInner() {
  const dashboards = useAsync(() => api.dashboards.list(), []);
  const views = useAsync(() => api.workspace.views("dashboard"), []);
  const importInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const router = useRouter();
  const toast = useToast();
  const fail = (err: unknown, fallback: string) => toast(err instanceof Error ? err.message : fallback, "danger");

  // "Create dashboard" opens an empty draft named like the product does.
  const create = async () => {
    try {
      const stamp = localStamp();
      const d = await api.dashboards.create({ name: `New Dashboard ${stamp}`, draft_only: true });
      router.push(`/dashboards/${d.id}`);
    } catch (err) {
      fail(err, "Could not create the dashboard");
    }
  };
  useCreateOnNew(create);

  const importFile = async (file: File) => {
    setImporting(true);
    try {
      const parsed = JSON.parse(await file.text()) as (Partial<Dashboard> & { format?: string; version?: number }) | null;
      if (!parsed || !Array.isArray(parsed.datasets) || !Array.isArray(parsed.widgets)) {
        throw new Error("Choose a Boathouse dashboard export containing datasets and widgets.");
      }
      if (parsed.format !== undefined && (parsed.format !== "open-lakehouse-dashboard" || parsed.version !== 1)) {
        throw new Error("This dashboard export format or version is unsupported.");
      }
      const name = (typeof parsed.name === "string" && parsed.name.trim()) || file.name.replace(/(\.(lakehouse-dashboard|lvdash))?\.json$/i, "").trim() || "Imported dashboard";
      const d = await api.dashboards.create({
        name,
        description: typeof parsed.description === "string" ? parsed.description : "",
        datasets: parsed.datasets,
        widgets: parsed.widgets,
        draft_only: true,
      });
      toast(`Imported “${d.name}”`, "success");
      router.push(`/dashboards/${d.id}`);
    } catch (err) {
      if (err instanceof SyntaxError) toast("The dashboard file contains invalid JSON.", "danger");
      else if (err instanceof ApiError && err.status === 422) toast("The file contains invalid dashboard datasets or widgets.", "danger");
      else fail(err, "Could not import the dashboard");
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
    <input
      ref={importInput}
      type="file"
      accept=".json,application/json"
      aria-label="Dashboard file"
      className="hidden"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void importFile(file);
      }}
    />
    <ObjectList<Dashboard>
      title="Dashboards"
      noun="dashboard"
      icon={<LayoutDashboard size={28} />}
      createLabel="Create dashboard"
      onCreate={create}
      items={dashboards.data}
      loading={dashboards.loading}
      error={dashboards.error}
      onRetry={dashboards.reload}
      hrefOf={(d) => `/dashboards/${d.id}`}
      // The filter also matches widget titles and dataset names.
      searchText={(d) =>
        [d.name, d.description ?? "", ...(d.widgets ?? []).map((w) => w.title ?? ""), ...(d.datasets ?? []).map((x) => x.name ?? "")].join(" ")
      }
      popular={views}
      extraColumns={[{
        key: "publication",
        header: "Status",
        width: 110,
        render: (dashboard) => <Badge tone={dashboard.is_published ? "success" : "neutral"}>{dashboard.is_published ? "Published" : "Draft"}</Badge>,
      }]}
      showCreated={false}
      emptyTitle="Create your first dashboard"
      emptyDescription="Get started creating your first dashboard by clicking below."
      emptyActionLabel="Create Dashboard"
      createMenu={[{ label: importing ? "Importing dashboard…" : "Import dashboard from file", disabled: importing, onClick: () => importInput.current?.click() }]}
      onToggleFavorite={async (d) => {
        try {
          await api.workspace.updateObject("dashboard", d.id, { favorite: !d.favorite });
          dashboards.setData((dashboards.data ?? []).map((x) => (x.id === d.id ? { ...x, favorite: !d.favorite } : x)));
        } catch (err) {
          fail(err, "Could not update favorite");
        }
      }}
      onClone={async (d) => {
        try {
          const copy = await api.dashboards.create({ name: `${d.name} (clone)`, description: d.description, datasets: d.datasets, widgets: d.widgets, draft_only: true });
          toast(`Cloned to “${copy.name}”`, "success");
          dashboards.reload();
        } catch (err) {
          fail(err, "Could not clone");
        }
      }}
      onDelete={async (d) => {
        try {
          await api.dashboards.remove(d.id);
          toast(`Dashboard “${d.name}” deleted`, "success");
          dashboards.reload();
        } catch (err) {
          fail(err, "Could not delete");
        }
      }}
    />
    </>
  );
}

export default function DashboardsPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <DashboardsInner />
    </Suspense>
  );
}
