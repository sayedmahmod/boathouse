"use client";

import { ArrowDown, ArrowUp, ChevronDown, MoreVertical, Plus, Star } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useState } from "react";

import {
  Button,
  EmptyState,
  ErrorBanner,
  IconButton,
  Modal,
  SearchInput,
  SegmentedControl,
  Skeleton,
  type DropdownItem,
  Dropdown,
} from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { formatDateTime } from "@/lib/format";
import { useWorkspaceUser } from "@/lib/workspaceUser";

export interface ListObject {
  id: string;
  name: string;
  favorite?: boolean;
  created_at: string;
  updated_at: string;
}

type SortKey = "name" | "created" | "modified";

const RANGES: { id: string; label: string; ms: number | null }[] = [
  { id: "any", label: "Any time", ms: null },
  { id: "24h", label: "Last 24 hours", ms: 86_400_000 },
  { id: "7d", label: "Last 7 days", ms: 7 * 86_400_000 },
  { id: "30d", label: "Last 30 days", ms: 30 * 86_400_000 },
];

/** Listing page shared by queries, dashboards and notebooks, modelled on the
 *  product's listing pages: filter box, Favorites / All toggle, sortable Name,
 *  Created at and Last modified columns, a star per row and a row actions menu. */
export function ObjectList<T extends ListObject>({
  title,
  noun,
  icon,
  createLabel,
  onCreate,
  items,
  loading,
  error,
  onRetry,
  hrefOf,
  searchText,
  extraColumns = [],
  onToggleFavorite,
  onClone,
  onDelete,
  extraActions,
  emptyDescription,
  popular,
  showCreated = true,
  emptyTitle,
  emptyActionLabel,
  createMenu,
  headerActions,
}: {
  title: string;
  /** Singular object name used in messages, e.g. "dashboard". */
  noun: string;
  icon: React.ReactNode;
  createLabel: string;
  onCreate: () => Promise<void> | void;
  items: T[] | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  hrefOf: (item: T) => string;
  searchText?: (item: T) => string;
  extraColumns?: { key: string; header: string; width?: number; render: (item: T) => React.ReactNode }[];
  onToggleFavorite: (item: T) => Promise<void>;
  onClone?: (item: T) => Promise<void>;
  onDelete: (item: T) => Promise<void>;
  extraActions?: (item: T) => DropdownItem[];
  emptyDescription: string;
  /** Views per item id. When given, the scope control reads All | Favorites | Popular
   *  (as on the Dashboards listing page) and Popular sorts by views. */
  popular?: { data: Record<string, number> | null; loading: boolean; error: string | null; reload: () => void };
  /** Show the "Created at" column (the Dashboards listing page has none). */
  showCreated?: boolean;
  /** Empty-list text shown under the table header, as on the Dashboards listing page. */
  emptyTitle?: string;
  emptyActionLabel?: string;
  /** Extra entries of the create button's split menu. */
  createMenu?: DropdownItem[];
  /** Buttons left of the create button in the page header. */
  headerActions?: React.ReactNode;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "modified", asc: false });
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState("any");
  const [owner, setOwner] = useState("any");
  const user = useWorkspaceUser();
  // Reference time for the "Last modified" filter, taken when a range is picked.
  const [now, setNow] = useState(0);

  const rangeMs = RANGES.find((r) => r.id === range)?.ms ?? null;
  const term = search.trim().toLowerCase();
  const all = items ?? [];
  const views = (i: T) => popular?.data?.[i.id] ?? 0;
  const popularPending = scope === "popular" && Boolean(popular?.loading || popular?.error);
  const rows = all
    .filter((i) => scope !== "favorites" || i.favorite)
    .filter((i) => scope !== "popular" || views(i) > 0)
    .filter((i) => !term || (searchText ? searchText(i) : i.name).toLowerCase().includes(term))
    .filter((i) => rangeMs === null || now - new Date(i.updated_at).getTime() <= rangeMs)
    // Single-user workspace: every object is owned by the workspace user.
    .filter(() => owner === "any" || owner === user)
    .sort((a, b) => {
      const dir = sort.asc ? 1 : -1;
      const va = sort.key === "name" ? a.name.toLowerCase() : sort.key === "created" ? a.created_at : a.updated_at;
      const vb = sort.key === "name" ? b.name.toLowerCase() : sort.key === "created" ? b.created_at : b.updated_at;
      return va < vb ? -dir : va > vb ? dir : 0;
    })
    .sort((a, b) => (scope === "popular" ? views(b) - views(a) : 0));

  const create = async () => {
    setCreating(true);
    try {
      await onCreate();
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await onDelete(deleting);
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  const header = (key: SortKey, label: string) => (
    <button
      className="inline-flex items-center gap-1"
      aria-label={`Sort by ${label}`}
      onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : key === "name" }))}
    >
      {label}
      {sort.key === key && (sort.asc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  );
  const th = "px-3 py-2 text-left font-medium";
  const thStyle = { borderBottom: "1px solid var(--border)" };

  return (
    <div className="pb-10">
      <PageHeader
        title={title}
        actions={
          <>
            {headerActions}
            {createMenu?.length ? (
              <span className="inline-flex">
                <Button variant="primary" onClick={create} loading={creating} style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}>
                  {createLabel}
                </Button>
                <Dropdown
                  trigger={
                    <Button
                      variant="primary"
                      aria-label={`More ${noun} create options`}
                      style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeft: "1px solid rgba(255,255,255,0.35)", paddingLeft: 8, paddingRight: 8 }}
                    >
                      <ChevronDown size={14} />
                    </Button>
                  }
                  items={createMenu}
                />
              </span>
            ) : (
              <Button variant="primary" icon={<Plus size={14} />} onClick={create} loading={creating}>
                {createLabel}
              </Button>
            )}
          </>
        }
      />
      <div className="px-6">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={setSearch} placeholder={`Filter ${title.toLowerCase()}`} className="w-full max-w-80" />
          <SegmentedControl
            value={scope}
            onChange={setScope}
            options={
              popular
                ? [
                    { value: "all", label: "All" },
                    { value: "favorites", label: "Favorites" },
                    { value: "popular", label: "Popular" },
                  ]
                : [
                    { value: "favorites", label: "Favorites" },
                    { value: "all", label: `All ${title.toLowerCase()}` },
                  ]
            }
          />
          <Dropdown
            align="left"
            trigger={
              <Button aria-label="Owner filter">
                {owner === "any" ? "Owner" : owner} <ChevronDown size={13} />
              </Button>
            }
            items={[
              { label: "Any owner", checked: owner === "any", onClick: () => setOwner("any") },
              ...(user ? [{ label: user, checked: owner === user, onClick: () => setOwner(user) }] : []),
            ]}
          />
          <Dropdown
            align="left"
            trigger={
              <Button aria-label="Last modified filter">
                {range === "any" ? "Last modified" : RANGES.find((r) => r.id === range)?.label} <ChevronDown size={13} />
              </Button>
            }
            items={RANGES.map((r) => ({
              label: r.label,
              checked: range === r.id,
              onClick: () => {
                setRange(r.id);
                setNow(Date.now());
              },
            }))}
          />
        </div>

        {loading && !items && <Skeleton style={{ height: 160 }} />}
        {error && <ErrorBanner message={error} onRetry={onRetry} />}
        {scope === "popular" && popular?.loading && <Skeleton style={{ height: 100 }} />}
        {scope === "popular" && popular?.error && <ErrorBanner message={popular.error} onRetry={popular.reload} />}

        {items && all.length === 0 && !emptyTitle && (
          <EmptyState
            icon={icon}
            title={`No ${title.toLowerCase()} yet`}
            description={emptyDescription}
            action={
              <Button variant="primary" icon={<Plus size={14} />} onClick={create} loading={creating}>
                {createLabel}
              </Button>
            }
          />
        )}

        {items && !popularPending && (all.length > 0 || !!emptyTitle) && (
          <div className="lh-card overflow-x-auto">
            <table className="w-full border-collapse" style={{ fontSize: 13 }}>
              <thead>
                <tr style={{ background: "var(--table-header-bg)", color: "var(--text-secondary)", fontSize: 12 }}>
                  <th className="w-10" style={thStyle} />
                  <th className={th} style={thStyle}>
                    {header("name", "Name")}
                  </th>
                  {extraColumns.map((c) => (
                    <th key={c.key} className={th} style={{ ...thStyle, width: c.width }}>
                      {c.header}
                    </th>
                  ))}
                  <th className={`${th} w-40`} style={thStyle}>
                    Owner
                  </th>
                  {showCreated && (
                    <th className={`${th} w-44`} style={thStyle}>
                      {header("created", "Created at")}
                    </th>
                  )}
                  <th className={`${th} w-44`} style={thStyle}>
                    {header("modified", "Last modified")}
                  </th>
                  <th className="w-12" style={thStyle} />
                </tr>
              </thead>
              <tbody>
                {all.length === 0 && emptyTitle && (
                  <tr>
                    <td colSpan={(showCreated ? 6 : 5) + extraColumns.length} className="px-4 py-12 text-center">
                      <div className="flex flex-col items-center gap-2">
                        <span style={{ color: "var(--text-secondary)" }}>{icon}</span>
                        <div style={{ fontSize: 18, fontWeight: 600 }}>{emptyTitle}</div>
                        <div style={{ color: "var(--text-secondary)" }}>{emptyDescription}</div>
                        <Button variant="primary" onClick={create} loading={creating} className="mt-2">
                          {emptyActionLabel ?? createLabel}
                        </Button>
                      </div>
                    </td>
                  </tr>
                )}
                {all.length > 0 && rows.length === 0 && (
                  <tr>
                    <td colSpan={(showCreated ? 6 : 5) + extraColumns.length} className="px-4 py-10 text-center" style={{ color: "var(--text-secondary)" }}>
                      {scope === "favorites" && !term && range === "any" && owner === "any" ? `No favorite ${title.toLowerCase()}. Star one to pin it here.`
                        : scope === "popular" && !term && range === "any" && owner === "any"
                          ? `No ${title.toLowerCase()} have been viewed yet.` : `No ${title.toLowerCase()} match the filter.`}
                    </td>
                  </tr>
                )}
                {rows.map((item) => {
                  const href = hrefOf(item);
                  return (
                    <tr
                      key={item.id}
                      className="group cursor-pointer hover:bg-[var(--table-row-hover)]"
                      style={{ borderBottom: "1px solid var(--border)" }}
                      onClick={() => router.push(href)}
                    >
                      <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
                        <span className={item.favorite ? "" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"}>
                          <IconButton
                            title={item.favorite ? "Remove from favorites" : "Add to favorites"}
                            active={item.favorite}
                            onClick={() => void onToggleFavorite(item)}
                          >
                            <Star size={13} fill={item.favorite ? "currentColor" : "none"} />
                          </IconButton>
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <Link href={href} className="hover:underline" style={{ color: "var(--link)" }} onClick={(e) => e.stopPropagation()}>
                          {item.name}
                        </Link>
                      </td>
                      {extraColumns.map((c) => (
                        <td key={c.key} className="px-3 py-2" style={{ color: "var(--text-secondary)" }}>
                          {c.render(item)}
                        </td>
                      ))}
                      <td className="truncate px-3 py-2" style={{ color: "var(--text-secondary)" }}>
                        {user ?? ""}
                      </td>
                      {showCreated && (
                        <td className="px-3 py-2" style={{ color: "var(--text-secondary)" }}>
                          {formatDateTime(item.created_at)}
                        </td>
                      )}
                      <td className="px-3 py-2" style={{ color: "var(--text-secondary)" }}>
                        {formatDateTime(item.updated_at)}
                      </td>
                      <td className="px-2 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                        <Dropdown
                          trigger={
                            <IconButton title="More actions">
                              <MoreVertical size={14} />
                            </IconButton>
                          }
                          items={[
                            { label: "Open", onClick: () => router.push(href) },
                            { label: "Open in new tab", onClick: () => window.open(href, "_blank", "noopener") },
                            ...(extraActions ? extraActions(item) : []),
                            {
                              label: item.favorite ? "Remove from favorites" : "Add to favorites",
                              divider: true,
                              onClick: () => void onToggleFavorite(item),
                            },
                            ...(onClone ? [{ label: "Clone", onClick: () => void onClone(item) }] : []),
                            { label: "Delete", danger: true, divider: true, onClick: () => setDeleting(item) },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete ${noun}`}
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" onClick={confirmDelete} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <b>{deleting?.name}</b>? This cannot be undone.
        </p>
      </Modal>
    </div>
  );
}
