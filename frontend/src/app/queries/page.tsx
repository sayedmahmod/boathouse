"use client";

import { FileCode2 } from "lucide-react";
import { useRouter } from "next/navigation";
import React from "react";

import { ObjectList } from "@/components/lists/ObjectList";
import { Badge, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import type { SavedQuery } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

export default function QueriesPage() {
  const queries = useAsync(() => api.sql.saved(), []);
  const router = useRouter();
  const toast = useToast();
  const fail = (err: unknown, fallback: string) => toast(err instanceof Error ? err.message : fallback, "danger");

  return (
    <ObjectList<SavedQuery>
      title="Queries"
      noun="query"
      icon={<FileCode2 size={28} />}
      createLabel="Create query"
      onCreate={() => router.push("/sql-editor?new=1")}
      items={queries.data}
      loading={queries.loading}
      error={queries.error}
      onRetry={queries.reload}
      hrefOf={(q) => `/sql-editor?query=${q.id}`}
      searchText={(q) => `${q.name} ${q.sql} ${q.tags.join(" ")}`}
      emptyDescription="Write a statement in the SQL editor and save it to reuse it here."
      extraColumns={[
        {
          key: "tags",
          header: "Tags",
          width: 200,
          render: (q) => (
            <span className="flex flex-wrap gap-1">
              {q.tags.map((t) => (
                <Badge key={t}>{t}</Badge>
              ))}
            </span>
          ),
        },
      ]}
      onToggleFavorite={async (q) => {
        try {
          await api.sql.updateSaved(q.id, { favorite: !q.favorite });
          queries.setData((queries.data ?? []).map((x) => (x.id === q.id ? { ...x, favorite: !q.favorite } : x)));
        } catch (err) {
          fail(err, "Could not update favorite");
        }
      }}
      onClone={async (q) => {
        try {
          const copy = await api.sql.createSaved({ name: `${q.name} (clone)`, sql: q.sql, description: q.description, tags: q.tags });
          toast(`Cloned to “${copy.name}”`, "success");
          queries.reload();
        } catch (err) {
          fail(err, "Could not clone");
        }
      }}
      onDelete={async (q) => {
        try {
          await api.sql.deleteSaved(q.id);
          toast(`Query “${q.name}” deleted`, "success");
          queries.reload();
        } catch (err) {
          fail(err, "Could not delete");
        }
      }}
    />
  );
}
