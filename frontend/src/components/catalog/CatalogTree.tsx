"use client";

import {
  Boxes,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Database,
  Eye,
  FolderClosed,
  Library,
  Plus,
  RefreshCw,
  SquareFunction,
  Table2,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React, { useState } from "react";

import { IconButton, SearchInput, Spinner } from "@/components/ui";
import { useWorkspaceSession } from "@/components/shell/WorkspaceSession";
import { api } from "@/lib/api";
import { modelHref } from "@/lib/models";
import type { SchemaObjects } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";

const enc = encodeURIComponent;

/** Object index for the catalog: catalogs, schemas and the
 *  tables, volumes, functions and models inside them, loaded on expand. */
export function CatalogTree() {
  const { canManage } = useWorkspaceSession();
  const pathname = usePathname();
  const router = useRouter();
  const parts = pathname.split("/").slice(2).map(decodeURIComponent);
  const [curCatalog, curSchema, curTable] = parts;

  const tree = useAsync(() => api.catalog.tree(), []);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [objects, setObjects] = useState<Record<string, SchemaObjects | "loading" | "error">>({});
  const [filter, setFilter] = useState("");

  const loadObjects = (catalog: string, schema: string, force = false) => {
    const key = `${catalog}.${schema}`;
    if (!force && objects[key] && objects[key] !== "error") return;
    setObjects((o) => ({ ...o, [key]: "loading" }));
    api.catalog
      .objects(catalog, schema)
      .then((res) => setObjects((o) => ({ ...o, [key]: res })))
      .catch(() => setObjects((o) => ({ ...o, [key]: "error" })));
  };

  // The object on screen stays expanded in the tree.
  const [syncedPath, setSyncedPath] = useState<string | null>(null);
  if (pathname !== syncedPath) {
    setSyncedPath(pathname);
    if (curCatalog || curSchema) {
      setOpen((o) => ({
        ...o,
        ...(curCatalog ? { [curCatalog]: true } : {}),
        ...(curCatalog && curSchema ? { [`${curCatalog}.${curSchema}`]: true } : {}),
      }));
      if (curCatalog && curSchema && !objects[`${curCatalog}.${curSchema}`]) {
        const key = `${curCatalog}.${curSchema}`;
        setObjects((o) => ({ ...o, [key]: "loading" }));
        api.catalog
          .objects(curCatalog, curSchema)
          .then((res) => setObjects((o) => ({ ...o, [key]: res })))
          .catch(() => setObjects((o) => ({ ...o, [key]: "error" })));
      }
    }
  }

  const toggle = (key: string, onOpen?: () => void) => {
    const next = !open[key];
    setOpen((o) => ({ ...o, [key]: next }));
    if (next) onOpen?.();
  };

  const needle = filter.trim().toLowerCase();
  const matches = (s: string) => !needle || s.toLowerCase().includes(needle);

  const refresh = () => {
    tree.reload();
    Object.keys(objects).forEach((key) => {
      const [c, ...rest] = key.split(".");
      if (open[key]) loadObjects(c, rest.join("."), true);
    });
  };

  return (
    <aside
      className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-[var(--border)] bg-[var(--bg-secondary)] lg:border-b-0 lg:border-r"
      aria-label="Catalog tree"
    >
      <div className="flex items-center gap-1 px-3 pb-1 pt-3">
        <Link href="/catalog" className="mr-auto font-semibold" style={{ fontSize: 14, color: "var(--text-primary)" }}>
          Catalog objects
        </Link>
        {canManage && <IconButton title="Add data" onClick={() => router.push("/ingestion")}>
          <Plus size={14} />
        </IconButton>}
        <IconButton title="Refresh" onClick={refresh}>
          <RefreshCw size={13} />
        </IconButton>
        <IconButton title="Collapse all" onClick={() => setOpen({})}>
          <ChevronsDownUp size={14} />
        </IconButton>
      </div>
      <div className="px-3 pb-2">
        <SearchInput value={filter} onChange={setFilter} placeholder="Filter catalogs and schemas" />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-4" style={{ fontSize: 13 }}>
        <div className="px-3 pb-1 pt-2" style={{ fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: 0.4 }}>
          Catalogs
        </div>
        {tree.loading && !tree.data && (
          <div className="px-3 py-2">
            <Spinner size={14} />
          </div>
        )}
        {tree.error && (
          <div className="px-3 py-2" style={{ color: "var(--text-danger)", fontSize: 12 }}>
            {tree.error}
          </div>
        )}
        {(tree.data ?? [])
          .filter((c) => matches(c.name) || c.schemas.some(matches))
          .map((c) => {
            const cOpen = !!open[c.name] || (!!needle && c.schemas.some(matches) && !matches(c.name));
            return (
              <div key={c.name}>
                <Row
                  depth={0}
                  open={cOpen}
                  onToggle={() => toggle(c.name)}
                  icon={<Library size={14} />}
                  label={c.name}
                  href={`/catalog/${enc(c.name)}`}
                  active={curCatalog === c.name && !curSchema}
                />
                {cOpen &&
                  c.schemas
                    .filter((s) => matches(s) || matches(c.name) || isLoadedMatch(objects[`${c.name}.${s}`], matches))
                    .map((s) => {
                      const key = `${c.name}.${s}`;
                      const sOpen = !!open[key];
                      const objs = objects[key];
                      return (
                        <div key={key}>
                          <Row
                            depth={1}
                            open={sOpen}
                            onToggle={() => toggle(key, () => loadObjects(c.name, s))}
                            icon={<Database size={14} />}
                            label={s}
                            href={`/catalog/${enc(c.name)}/${enc(s)}`}
                            active={curCatalog === c.name && curSchema === s && !curTable}
                          />
                          {sOpen && objs === "loading" && (
                            <div style={{ paddingLeft: 56 }} className="py-1">
                              <Spinner size={12} />
                            </div>
                          )}
                          {sOpen && objs === "error" && (
                            <div style={{ paddingLeft: 56, color: "var(--text-danger)", fontSize: 12 }} className="py-1">
                              Could not load objects
                            </div>
                          )}
                          {sOpen && objs && typeof objs === "object" && (
                            <SchemaChildren catalog={c.name} schema={s} objs={objs} matches={matches} active={curCatalog === c.name && curSchema === s ? curTable : undefined} />
                          )}
                        </div>
                      );
                    })}
              </div>
            );
          })}
      </div>
    </aside>
  );
}

function isLoadedMatch(objs: SchemaObjects | "loading" | "error" | undefined, matches: (s: string) => boolean) {
  if (!objs || typeof objs !== "object") return false;
  return objs.tables.some((t) => matches(t.name)) || objs.volumes.some((v) => matches(v.name));
}

function SchemaChildren({
  catalog,
  schema,
  objs,
  matches,
  active,
}: {
  catalog: string;
  schema: string;
  objs: SchemaObjects;
  matches: (s: string) => boolean;
  active?: string;
}) {
  const base = `/catalog/${enc(catalog)}/${enc(schema)}`;
  const tables = objs.tables.filter((t) => matches(t.name) || matches(schema));
  const volumes = objs.volumes.filter((v) => matches(v.name) || matches(schema));
  const functions = objs.functions.filter((f) => matches(f.name) || matches(schema));
  const models = objs.models.filter((m) => matches(m.name) || matches(schema));
  if (!tables.length && !volumes.length && !functions.length && !models.length) {
    return (
      <div style={{ paddingLeft: 56, color: "var(--text-secondary)", fontSize: 12 }} className="py-1">
        No objects
      </div>
    );
  }
  return (
    <>
      {tables.map((t) => (
        <Row
          key={`t-${t.name}`}
          depth={2}
          icon={t.table_type === "VIEW" ? <Eye size={14} /> : <Table2 size={14} />}
          label={t.name}
          href={`${base}/${enc(t.name)}`}
          active={active === t.name}
        />
      ))}
      {volumes.map((v) => (
        <Row key={`v-${v.name}`} depth={2} icon={<FolderClosed size={14} />} label={v.name} href={`${base}?tab=volumes`} />
      ))}
      {functions.map((f) => (
        <Row key={`f-${f.name}`} depth={2} icon={<SquareFunction size={14} />} label={f.name} href={`${base}?tab=functions`} />
      ))}
      {models.map((m) => (
        <Row key={`m-${m.name}`} depth={2} icon={<Boxes size={14} />} label={m.name} href={modelHref(catalog, schema, m.name)} />
      ))}
    </>
  );
}

function Row({
  depth,
  open,
  onToggle,
  icon,
  label,
  href,
  active,
}: {
  depth: number;
  open?: boolean;
  onToggle?: () => void;
  icon: React.ReactNode;
  label: string;
  href: string;
  active?: boolean;
}) {
  return (
    <div
      className="group flex h-7 items-center gap-1 pr-2 hover:bg-[var(--table-row-hover)]"
      style={{
        paddingLeft: 8 + depth * 16,
        background: active ? "var(--bg-selected, var(--table-row-hover))" : undefined,
        boxShadow: active ? "inset 2px 0 0 var(--action-primary-bg)" : undefined,
      }}
    >
      {onToggle ? (
        <button className="inline-flex h-5 w-5 shrink-0 items-center justify-center" onClick={onToggle} aria-label={open ? `Collapse ${label}` : `Expand ${label}`}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
      ) : (
        <span className="w-5 shrink-0" />
      )}
      <Link href={href} className="flex min-w-0 flex-1 items-center gap-1.5" style={{ color: "var(--text-primary)" }} title={label}>
        <span className="shrink-0" style={{ color: "var(--text-secondary)" }}>
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </Link>
    </div>
  );
}
