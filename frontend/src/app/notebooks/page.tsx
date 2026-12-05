"use client";

import { NotebookText } from "lucide-react";
import { useRouter } from "next/navigation";
import React, { Suspense } from "react";

import { ObjectList } from "@/components/lists/ObjectList";
import { useCreateOnNew } from "@/components/lists/useCreateOnNew";
import { Spinner, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import type { Notebook } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

const LANG: Record<string, string> = { python: "Python", sql: "SQL", markdown: "Markdown" };

function NotebooksInner() {
  const notebooks = useAsync(() => api.notebooks.list(), []);
  const router = useRouter();
  const toast = useToast();
  const fail = (err: unknown, fallback: string) => toast(err instanceof Error ? err.message : fallback, "danger");

  // Like the product, "Create notebook" opens a fresh untitled notebook straight away.
  const create = async () => {
    try {
      const nb = await api.notebooks.create({
        name: "Untitled Notebook",
        default_language: "python",
        cells: [{ id: crypto.randomUUID(), language: "python", source: "" }],
      });
      router.push(`/notebooks/${nb.id}`);
    } catch (err) {
      fail(err, "Could not create the notebook");
    }
  };
  useCreateOnNew(create);

  return (
    <ObjectList<Notebook>
      title="Notebooks"
      noun="notebook"
      icon={<NotebookText size={28} />}
      createLabel="Create notebook"
      onCreate={create}
      items={notebooks.data}
      loading={notebooks.loading}
      error={notebooks.error}
      onRetry={notebooks.reload}
      hrefOf={(n) => `/notebooks/${n.id}`}
      emptyDescription="Notebooks mix Python, SQL and Markdown cells executed against Spark Connect."
      extraColumns={[
        { key: "lang", header: "Language", width: 110, render: (n) => LANG[n.default_language ?? "python"] ?? n.default_language },
        { key: "cells", header: "Cells", width: 80, render: (n) => n.cells.length },
      ]}
      onToggleFavorite={async (n) => {
        try {
          await api.workspace.updateObject("notebook", n.id, { favorite: !n.favorite });
          notebooks.setData((notebooks.data ?? []).map((x) => (x.id === n.id ? { ...x, favorite: !n.favorite } : x)));
        } catch (err) {
          fail(err, "Could not update favorite");
        }
      }}
      onClone={async (n) => {
        try {
          const copy = await api.notebooks.create({ name: `${n.name} (clone)`, cells: n.cells, default_language: n.default_language });
          toast(`Cloned to “${copy.name}”`, "success");
          notebooks.reload();
        } catch (err) {
          fail(err, "Could not clone");
        }
      }}
      onDelete={async (n) => {
        try {
          await api.notebooks.remove(n.id);
          toast(`Notebook “${n.name}” deleted`, "success");
          notebooks.reload();
        } catch (err) {
          fail(err, "Could not delete");
        }
      }}
    />
  );
}

export default function NotebooksPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <NotebooksInner />
    </Suspense>
  );
}
