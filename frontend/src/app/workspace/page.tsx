"use client";

import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  FolderPlus,
  House,
  LayoutDashboard,
  LayoutGrid,
  MoreVertical,
  NotebookText,
  Plus,
  Star,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useMemo, useState } from "react";

import {
  Button,
  Dropdown,
  EmptyState,
  ErrorBanner,
  Field,
  IconButton,
  Input,
  Modal,
  SearchInput,
  Select,
  Skeleton,
  Spinner,
  useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { WorkspaceFolder, WorkspaceObject } from "@/lib/types";
import { useAsync } from "@/lib/useAsync";
import { useWorkspaceUser } from "@/lib/workspaceUser";

const KIND_ICON: Record<string, React.ReactNode> = {
  folder: <Folder size={15} fill="currentColor" fillOpacity={0.25} />,
  notebook: <NotebookText size={15} />,
  query: <FileCode2 size={15} />,
  dashboard: <LayoutDashboard size={15} />,
};
const KIND_LABEL: Record<string, string> = { folder: "Folder", notebook: "Notebook", query: "Query", dashboard: "Dashboard" };

const ROOT = "__root__";
const FAVORITES = "favorites";
const RANGES: { id: string; label: string; ms: number | null }[] = [
  { id: "any", label: "Any time", ms: null },
  { id: "24h", label: "Last 24 hours", ms: 86_400_000 },
  { id: "7d", label: "Last 7 days", ms: 7 * 86_400_000 },
  { id: "30d", label: "Last 30 days", ms: 30 * 86_400_000 },
];

type Row =
  | { type: "folder"; key: string; name: string; created?: string; modified?: string; folder: WorkspaceFolder }
  | { type: "object"; key: string; name: string; created?: string; modified?: string; object: WorkspaceObject };

type DragItem = { type: "folder"; id: string } | { type: "object"; kind: string; id: string };

export default function WorkspacePage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <WorkspaceBrowser />
    </Suspense>
  );
}

/** Workspace browser: folder tree on the left, the open folder's contents on the right. */
function WorkspaceBrowser() {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const objects = useAsync(() => api.workspace.objects(null, true), []);
  const folders = useAsync(() => api.workspace.folders(), []);

  const view = params.get("view") === FAVORITES ? FAVORITES : "browse";
  const folderId = view === "browse" ? params.get("folder") : null;

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [range, setRange] = useState("any");
  const [owner, setOwner] = useState("any");
  const user = useWorkspaceUser();
  const [sort, setSort] = useState<{ key: "name" | "type" | "created" | "modified"; asc: boolean }>({ key: "name", asc: true });
  const [treeOpen, setTreeOpen] = useState<Record<string, boolean>>({});
  const [folderDialog, setFolderDialog] = useState<{ mode: "create" | "rename"; folder?: WorkspaceFolder; parent?: string | null } | null>(null);
  const [folderName, setFolderName] = useState("");
  const [moving, setMoving] = useState<Row | null>(null);
  const [moveTarget, setMoveTarget] = useState(ROOT);
  const [deleting, setDeleting] = useState<WorkspaceFolder | null>(null);
  const [busy, setBusy] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // "Last modified" ranges are measured from when the filter was picked.
  const [now, setNow] = useState(() => Date.now());

  const folderList = useMemo(() => folders.data ?? [], [folders.data]);
  const allObjects = useMemo(() => objects.data ?? [], [objects.data]);
  const byId = useMemo(() => new Map(folderList.map((f) => [f.id, f])), [folderList]);

  // Keep the open folder's ancestors expanded in the tree.
  const [syncedFolder, setSyncedFolder] = useState<string | null | undefined>(undefined);
  if (folders.data && folderId !== syncedFolder) {
    setSyncedFolder(folderId);
    const opened: Record<string, boolean> = {};
    for (let f = folderId ? byId.get(folderId) : undefined; f; f = f.parent_id ? byId.get(f.parent_id) : undefined) {
      opened[f.id] = true;
      if (Object.keys(opened).length > 50) break;
    }
    if (Object.keys(opened).length) setTreeOpen((o) => ({ ...o, ...opened }));
  }

  const trailOf = (id: string | null | undefined): WorkspaceFolder[] => {
    const trail: WorkspaceFolder[] = [];
    for (let f = id ? byId.get(id) : undefined; f; f = f.parent_id ? byId.get(f.parent_id) : undefined) {
      trail.unshift(f);
      if (trail.length > 50) break;
    }
    return trail;
  };
  const pathOf = (id: string | null | undefined) => {
    const trail = trailOf(id);
    return trail.length ? `/Workspace/${trail.map((f) => f.name).join("/")}` : "/Workspace";
  };
  const trail = trailOf(folderId);
  const current = folderId ? byId.get(folderId) : undefined;

  const go = (next: { folder?: string | null; favorites?: boolean }) => {
    const q = new URLSearchParams();
    if (next.favorites) q.set("view", FAVORITES);
    else if (next.folder) q.set("folder", next.folder);
    const qs = q.toString();
    router.push(qs ? `/workspace?${qs}` : "/workspace");
  };

  const term = search.trim().toLowerCase();
  // Searching looks across every folder, like the workspace browser's search box.
  const global = term !== "" || view === FAVORITES;
  const rangeMs = RANGES.find((r) => r.id === range)?.ms ?? null;

  const folderRows: Row[] = folderList.map((folder) => ({
    type: "folder",
    key: `folder-${folder.id}`,
    name: folder.name,
    created: folder.created_at,
    modified: folder.created_at,
    folder,
  }));
  const objectRows: Row[] = allObjects.map((object) => ({
    type: "object",
    key: `${object.kind}-${object.id}`,
    name: object.name,
    created: object.created_at ?? object.updated_at,
    modified: object.updated_at,
    object,
  }));

  const rows = [...folderRows, ...objectRows]
    .filter((row) => {
      if (view === FAVORITES) return row.type === "object" && row.object.favorite;
      if (global) return true;
      const parent = row.type === "folder" ? row.folder.parent_id : row.object.folder_id;
      return (parent ?? null) === folderId;
    })
    .filter((row) => !term || row.name.toLowerCase().includes(term))
    .filter((row) => typeFilter === "all" || (row.type === "folder" ? "folder" : row.object.kind) === typeFilter)
    .filter((row) => rangeMs == null || (!!row.modified && now - new Date(row.modified).getTime() <= rangeMs))
    // Single-user workspace: every object is owned by the workspace user.
    .filter(() => owner === "any" || owner === user)
    .sort((a, b) => {
      // Folders always come first, as in the workspace browser.
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      const dir = sort.asc ? 1 : -1;
      const val = (r: Row) =>
        sort.key === "name"
          ? r.name.toLowerCase()
          : sort.key === "type"
            ? r.type === "folder" ? "folder" : r.object.kind
            : (sort.key === "created" ? r.created : r.modified) ?? "";
      return val(a) < val(b) ? -dir : val(a) > val(b) ? dir : 0;
    });

  const reloadAll = () => {
    objects.reload();
    folders.reload();
  };

  const toggleFavorite = async (object: WorkspaceObject) => {
    try {
      await api.workspace.updateObject(object.kind, object.id, { favorite: !object.favorite });
      objects.setData(allObjects.map((o) => (o.id === object.id && o.kind === object.kind ? { ...o, favorite: !o.favorite } : o)));
      toast(object.favorite ? "Removed from favorites" : "Added to favorites", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update favorite", "danger");
    }
  };

  const moveItem = async (item: DragItem, target: string | null) => {
    try {
      if (item.type === "folder") {
        if (item.id === target) return;
        await api.workspace.updateFolder(item.id, target ? { parent_id: target } : { move_to_root: true });
      } else {
        await api.workspace.updateObject(item.kind, item.id, target ? { folder_id: target } : { move_to_root: true });
      }
      toast(`Moved to ${pathOf(target)}`, "success");
      reloadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not move", "danger");
    }
  };

  const submitFolder = async () => {
    const name = folderName.trim();
    if (!name || !folderDialog) return;
    setBusy(true);
    try {
      if (folderDialog.mode === "create") {
        await api.workspace.createFolder({ name, parent_id: folderDialog.parent ?? null });
        toast(`Folder “${name}” created`, "success");
        if (folderDialog.parent) setTreeOpen((o) => ({ ...o, [folderDialog.parent as string]: true }));
      } else if (folderDialog.folder) {
        await api.workspace.updateFolder(folderDialog.folder.id, { name });
        toast("Folder renamed", "success");
      }
      setFolderDialog(null);
      folders.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the folder", "danger");
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.workspace.deleteFolder(deleting.id);
      toast(`Folder “${deleting.name}” deleted — its contents moved up one level`, "success");
      if (deleting.id === folderId) go({ folder: deleting.parent_id });
      setDeleting(null);
      reloadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the folder", "danger");
    } finally {
      setBusy(false);
    }
  };

  const submitMove = async () => {
    if (!moving) return;
    setBusy(true);
    const item: DragItem =
      moving.type === "folder" ? { type: "folder", id: moving.folder.id } : { type: "object", kind: moving.object.kind, id: moving.object.id };
    await moveItem(item, moveTarget === ROOT ? null : moveTarget);
    setBusy(false);
    setMoving(null);
  };

  // Create* puts the new object in the folder on screen and opens it.
  const createIn = async (kind: "notebook" | "query" | "dashboard") => {
    try {
      let id: string;
      let href: string;
      if (kind === "notebook") {
        const nb = await api.notebooks.create({
          name: "Untitled Notebook",
          default_language: "python",
          cells: [{ id: crypto.randomUUID(), language: "python", source: "" }],
        });
        id = nb.id;
        href = `/notebooks/${nb.id}`;
      } else if (kind === "query") {
        const q = await api.sql.createSaved({ name: "Untitled query", sql: "SELECT 1" });
        id = q.id;
        href = `/sql-editor?query=${q.id}`;
      } else {
        const d = await api.dashboards.create({ name: "Untitled dashboard", draft_only: true });
        id = d.id;
        href = `/dashboards/${d.id}`;
      }
      if (folderId) await api.workspace.updateObject(kind, id, { folder_id: folderId });
      router.push(href);
    } catch (err) {
      toast(err instanceof Error ? err.message : `Could not create the ${kind}`, "danger");
    }
  };

  const openFolderDialog = (parent: string | null) => {
    setFolderName("");
    setFolderDialog({ mode: "create", parent });
  };

  // Drag & drop: rows and tree nodes can be dropped on folders, tree nodes and the breadcrumb.
  const dragProps = (item: DragItem) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData("application/x-lh-workspace", JSON.stringify(item));
      e.dataTransfer.effectAllowed = "move";
    },
  });
  const dropProps = (target: string | null) => {
    const key = target ?? ROOT;
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes("application/x-lh-workspace")) return;
        e.preventDefault();
        if (dropTarget !== key) setDropTarget(key);
      },
      onDragLeave: () => setDropTarget((t) => (t === key ? null : t)),
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setDropTarget(null);
        try {
          const item = JSON.parse(e.dataTransfer.getData("application/x-lh-workspace")) as DragItem;
          if (item.type === "folder" && (item.id === target || (target && trailOf(target).some((f) => f.id === item.id)))) {
            toast("A folder cannot be moved into itself", "danger");
            return;
          }
          void moveItem(item, target);
        } catch {
          /* not a workspace item */
        }
      },
    };
  };
  const dropStyle = (target: string | null): React.CSSProperties =>
    dropTarget === (target ?? ROOT) ? { outline: "2px solid var(--action-primary-bg)", outlineOffset: -2, borderRadius: 4 } : {};

  const loading = (objects.loading && !objects.data) || (folders.loading && !folders.data);
  const error = objects.error || folders.error;
  const title = view === FAVORITES ? "Favorites" : current ? current.name : "Workspace";

  const rowMenu = (row: Row) =>
    row.type === "folder"
      ? [
          { label: "Open", onClick: () => go({ folder: row.folder.id }) },
          { label: "New folder", onClick: () => openFolderDialog(row.folder.id), divider: true },
          {
            label: "Rename",
            onClick: () => {
              setFolderName(row.folder.name);
              setFolderDialog({ mode: "rename", folder: row.folder });
            },
          },
          {
            label: "Move",
            onClick: () => {
              setMoveTarget(row.folder.parent_id ?? ROOT);
              setMoving(row);
            },
          },
          {
            label: "Copy URL path",
            onClick: () => {
              void navigator.clipboard?.writeText(`${window.location.origin}/workspace?folder=${row.folder.id}`);
              toast("Link copied", "success");
            },
          },
          { label: "Delete", danger: true, divider: true, onClick: () => setDeleting(row.folder) },
        ]
      : [
          { label: "Open", onClick: () => router.push(row.object.href) },
          { label: "Open in new tab", onClick: () => window.open(row.object.href, "_blank") },
          {
            label: "Move",
            divider: true,
            onClick: () => {
              setMoveTarget(row.object.folder_id ?? ROOT);
              setMoving(row);
            },
          },
          { label: row.object.favorite ? "Remove from favorites" : "Add to favorites", onClick: () => void toggleFavorite(row.object) },
          {
            label: "Copy URL path",
            onClick: () => {
              void navigator.clipboard?.writeText(`${window.location.origin}${row.object.href}`);
              toast("Link copied", "success");
            },
          },
        ];

  const sortHeader = (key: typeof sort.key, label: string) => (
    <button
      className="inline-flex items-center gap-1"
      onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }))}
      aria-label={`Sort by ${label}`}
    >
      {label}
      {sort.key === key && (sort.asc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  );

  return (
    <div className="flex h-full min-h-0">
      {/* ------------------------------------------------------------ tree */}
      <aside
        className="flex w-64 shrink-0 flex-col"
        style={{ borderRight: "1px solid var(--border)", background: "var(--bg-primary)" }}
        aria-label="Workspace tree"
      >
        <div className="flex items-center gap-1 px-3 pb-2 pt-3">
          <span className="mr-auto font-semibold" style={{ fontSize: 14 }}>
            Workspace
          </span>
          <IconButton title="New folder" onClick={() => openFolderDialog(folderId)}>
            <FolderPlus size={14} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-4" style={{ fontSize: 13 }}>
          <TreeRow
            depth={0}
            icon={<Star size={14} />}
            label="Favorites"
            active={view === FAVORITES}
            onClick={() => go({ favorites: true })}
          />
          <div {...dropProps(null)} style={dropStyle(null)}>
            <TreeRow
              depth={0}
              icon={<House size={14} />}
              label="Workspace"
              active={view === "browse" && !folderId}
              open
              onClick={() => go({ folder: null })}
            />
          </div>
          <FolderTree
            parent={null}
            depth={1}
            folders={folderList}
            objects={allObjects}
            open={treeOpen}
            activeId={view === "browse" ? folderId : null}
            onToggle={(id) => setTreeOpen((o) => ({ ...o, [id]: !o[id] }))}
            onOpenFolder={(id) => go({ folder: id })}
            dragProps={dragProps}
            dropProps={dropProps}
            dropStyle={dropStyle}
          />
        </div>
      </aside>

      {/* ------------------------------------------------------------ contents */}
      <div className="min-w-0 flex-1 overflow-y-auto px-6 pb-10 pt-4">
        <nav className="mb-1 flex flex-wrap items-center gap-0.5" style={{ fontSize: 13 }} aria-label="Folder path">
          {view === FAVORITES ? (
            <span style={{ color: "var(--text-secondary)" }}>Favorites</span>
          ) : (
            <>
              <button
                className="rounded px-1 py-0.5 hover:underline"
                style={{ color: "var(--link)", ...dropStyle(null) }}
                onClick={() => go({ folder: null })}
                {...dropProps(null)}
              >
                Workspace
              </button>
              {trail.slice(0, -1).map((f) => (
                <React.Fragment key={f.id}>
                  <ChevronRight size={13} style={{ color: "var(--text-secondary)" }} />
                  <button
                    className="rounded px-1 py-0.5 hover:underline"
                    style={{ color: "var(--link)", ...dropStyle(f.id) }}
                    onClick={() => go({ folder: f.id })}
                    {...dropProps(f.id)}
                  >
                    {f.name}
                  </button>
                </React.Fragment>
              ))}
              {trail.length > 0 && <ChevronRight size={13} style={{ color: "var(--text-secondary)" }} />}
            </>
          )}
        </nav>

        <div className="mb-4 flex items-center gap-2">
          <h1 className="truncate font-semibold" style={{ fontSize: 22 }}>
            {title}
          </h1>
          {current && (
            <Dropdown
              align="left"
              trigger={
                <IconButton title="Folder actions">
                  <MoreVertical size={15} />
                </IconButton>
              }
              items={[
                { label: "New folder", onClick: () => openFolderDialog(current.id) },
                {
                  label: "Rename",
                  onClick: () => {
                    setFolderName(current.name);
                    setFolderDialog({ mode: "rename", folder: current });
                  },
                },
                {
                  label: "Move",
                  onClick: () => {
                    setMoveTarget(current.parent_id ?? ROOT);
                    setMoving({ type: "folder", key: `folder-${current.id}`, name: current.name, folder: current });
                  },
                },
                { label: "Delete", danger: true, divider: true, onClick: () => setDeleting(current) },
              ]}
            />
          )}
          <div className="ml-auto">
            <Dropdown
              trigger={
                <Button variant="primary" icon={<Plus size={14} />}>
                  Create
                </Button>
              }
              items={[
                { label: "Folder", icon: <Folder size={14} />, onClick: () => openFolderDialog(folderId) },
                { label: "Notebook", icon: <NotebookText size={14} />, onClick: () => void createIn("notebook"), divider: true },
                { label: "Query", icon: <FileCode2 size={14} />, onClick: () => void createIn("query") },
                { label: "Dashboard", icon: <LayoutDashboard size={14} />, onClick: () => void createIn("dashboard") },
              ]}
            />
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={setSearch} placeholder="Search" className="w-80" />
          <Dropdown
            align="left"
            trigger={
              <Button aria-label="Type filter">
                {typeFilter === "all" ? "Type" : KIND_LABEL[typeFilter]} <ChevronDown size={13} />
              </Button>
            }
            items={["all", "folder", "notebook", "query", "dashboard"].map((k) => ({
              label: k === "all" ? "All types" : KIND_LABEL[k],
              checked: typeFilter === k,
              onClick: () => setTypeFilter(k),
            }))}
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
          {(term || typeFilter !== "all" || range !== "any" || owner !== "any") && (
            <button
              style={{ fontSize: 13, color: "var(--link)" }}
              onClick={() => {
                setSearch("");
                setTypeFilter("all");
                setRange("any");
                setOwner("any");
              }}
            >
              Clear filters
            </button>
          )}
        </div>

        {loading && <Skeleton style={{ height: 180 }} />}
        {error && <ErrorBanner message={error} onRetry={reloadAll} />}

        {!loading && !error && allObjects.length === 0 && folderList.length === 0 && (
          <EmptyState
            icon={<LayoutGrid size={28} />}
            title="Workspace is empty"
            description="Use Create to add a folder, notebook, query or dashboard."
          />
        )}

        {!loading && !error && (allObjects.length > 0 || folderList.length > 0) && (
          <div className="lh-card overflow-hidden">
            <table className="w-full border-collapse" style={{ fontSize: 13 }}>
              <thead>
                <tr style={{ background: "var(--table-header-bg)", color: "var(--text-secondary)", fontSize: 12 }}>
                  <th className="px-3 py-2 text-left font-medium" style={{ borderBottom: "1px solid var(--border)" }}>
                    {sortHeader("name", "Name")}
                  </th>
                  <th className="w-32 px-3 py-2 text-left font-medium" style={{ borderBottom: "1px solid var(--border)" }}>
                    {sortHeader("type", "Type")}
                  </th>
                  <th className="w-40 px-3 py-2 text-left font-medium" style={{ borderBottom: "1px solid var(--border)" }}>
                    Owner
                  </th>
                  {global && (
                    <th className="w-56 px-3 py-2 text-left font-medium" style={{ borderBottom: "1px solid var(--border)" }}>
                      Location
                    </th>
                  )}
                  <th className="w-44 px-3 py-2 text-left font-medium" style={{ borderBottom: "1px solid var(--border)" }}>
                    {sortHeader("created", "Created at")}
                  </th>
                  <th className="w-44 px-3 py-2 text-left font-medium" style={{ borderBottom: "1px solid var(--border)" }}>
                    {sortHeader("modified", "Last modified")}
                  </th>
                  <th className="w-12" style={{ borderBottom: "1px solid var(--border)" }} />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center" style={{ color: "var(--text-secondary)" }}>
                      {term || typeFilter !== "all" || range !== "any" || owner !== "any"
                        ? "Nothing matches these filters."
                        : view === FAVORITES
                          ? "No favorites yet. Star a notebook, query or dashboard to pin it here."
                          : "This folder is empty."}
                    </td>
                  </tr>
                )}
                {rows.map((row) => {
                  const kind = row.type === "folder" ? "folder" : row.object.kind;
                  const href = row.type === "folder" ? `/workspace?folder=${row.folder.id}` : row.object.href;
                  const drag: DragItem =
                    row.type === "folder" ? { type: "folder", id: row.folder.id } : { type: "object", kind: row.object.kind, id: row.object.id };
                  const location = row.type === "folder" ? row.folder.parent_id : row.object.folder_id;
                  return (
                    <tr
                      key={row.key}
                      className="group cursor-pointer hover:bg-[var(--table-row-hover)]"
                      style={{ borderBottom: "1px solid var(--border)", ...(row.type === "folder" ? dropStyle(row.folder.id) : {}) }}
                      onClick={() => (row.type === "folder" ? go({ folder: row.folder.id }) : router.push(row.object.href))}
                      {...dragProps(drag)}
                      {...(row.type === "folder" ? dropProps(row.folder.id) : {})}
                    >
                      <td className="px-3 py-1.5">
                        <span className="inline-flex items-center gap-2">
                          <span style={{ color: kind === "folder" ? "var(--link)" : "var(--text-secondary)" }}>{KIND_ICON[kind]}</span>
                          <Link href={href} onClick={(e) => e.stopPropagation()} className="hover:underline" style={{ color: "var(--link)" }}>
                            {row.name}
                          </Link>
                          {row.type === "object" && (
                            <span className={row.object.favorite ? "" : "opacity-0 group-hover:opacity-100"}>
                              <IconButton
                                title={row.object.favorite ? "Remove from favorites" : "Add to favorites"}
                                active={row.object.favorite}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void toggleFavorite(row.object);
                                }}
                              >
                                <Star size={13} fill={row.object.favorite ? "currentColor" : "none"} />
                              </IconButton>
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="px-3 py-1.5" style={{ color: "var(--text-secondary)" }}>
                        {KIND_LABEL[kind] ?? kind}
                      </td>
                      <td className="truncate px-3 py-1.5" style={{ color: "var(--text-secondary)" }}>
                        {user ?? ""}
                      </td>
                      {global && (
                        <td className="mono truncate px-3 py-1.5" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                          {pathOf(location)}
                        </td>
                      )}
                      <td className="px-3 py-1.5" style={{ color: "var(--text-secondary)" }}>
                        {row.created ? formatDateTime(row.created) : "—"}
                      </td>
                      <td className="px-3 py-1.5" style={{ color: "var(--text-secondary)" }}>
                        {row.modified ? formatDateTime(row.modified) : "—"}
                      </td>
                      <td className="px-2 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                        <Dropdown
                          trigger={
                            <IconButton title="More actions">
                              <MoreVertical size={14} />
                            </IconButton>
                          }
                          items={rowMenu(row)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="px-3 py-2" style={{ fontSize: 12, color: "var(--text-secondary)", borderTop: "1px solid var(--border)" }}>
              {rows.length} item{rows.length === 1 ? "" : "s"} · drag items onto a folder to move them
            </div>
          </div>
        )}
      </div>

      <Modal
        open={!!folderDialog}
        onClose={() => setFolderDialog(null)}
        title={folderDialog?.mode === "rename" ? "Rename folder" : "Create folder"}
        footer={
          <>
            <Button onClick={() => setFolderDialog(null)}>Cancel</Button>
            <Button variant="primary" onClick={submitFolder} loading={busy} disabled={!folderName.trim()}>
              {folderDialog?.mode === "rename" ? "Rename" : "Create"}
            </Button>
          </>
        }
      >
        <Field label="Name" hint={folderDialog?.mode === "create" ? `Created in ${pathOf(folderDialog.parent)}` : undefined}>
          <Input
            autoFocus
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submitFolder();
            }}
          />
        </Field>
      </Modal>

      <Modal
        open={!!moving}
        onClose={() => setMoving(null)}
        title={moving ? `Move “${moving.name}”` : "Move"}
        footer={
          <>
            <Button onClick={() => setMoving(null)}>Cancel</Button>
            <Button variant="primary" onClick={submitMove} loading={busy}>
              Move
            </Button>
          </>
        }
      >
        <Field label="Destination folder">
          <Select
            value={moveTarget}
            onChange={setMoveTarget}
            ariaLabel="Destination folder"
            options={[
              { value: ROOT, label: "/Workspace" },
              ...folderList
                // A folder cannot move into itself or one of its descendants.
                .filter((f) => moving?.type !== "folder" || !trailOf(f.id).some((a) => a.id === moving.folder.id))
                .map((f) => ({ value: f.id, label: pathOf(f.id) }))
                .sort((a, b) => a.label.localeCompare(b.label)),
            ]}
          />
        </Field>
      </Modal>

      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete folder"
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
          Delete folder <b>{deleting?.name}</b>? Notebooks, queries, dashboards and subfolders inside it move up to{" "}
          <span className="mono">{pathOf(deleting?.parent_id)}</span>.
        </p>
      </Modal>
    </div>
  );
}

function FolderTree({
  parent,
  depth,
  folders,
  objects,
  open,
  activeId,
  onToggle,
  onOpenFolder,
  dragProps,
  dropProps,
  dropStyle,
}: {
  parent: string | null;
  depth: number;
  folders: WorkspaceFolder[];
  objects: WorkspaceObject[];
  open: Record<string, boolean>;
  activeId: string | null;
  onToggle: (id: string) => void;
  onOpenFolder: (id: string) => void;
  dragProps: (item: DragItem) => { draggable: boolean; onDragStart: (e: React.DragEvent) => void };
  dropProps: (target: string | null) => Record<string, unknown>;
  dropStyle: (target: string | null) => React.CSSProperties;
}) {
  const children = folders.filter((f) => (f.parent_id ?? null) === parent).sort((a, b) => a.name.localeCompare(b.name));
  const items = objects.filter((o) => (o.folder_id ?? null) === parent).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      {children.map((f) => (
        <div key={f.id}>
          <div {...dragProps({ type: "folder", id: f.id })} {...dropProps(f.id)} style={dropStyle(f.id)}>
            <TreeRow
              depth={depth}
              icon={open[f.id] ? <FolderOpen size={14} /> : <Folder size={14} />}
              iconColor="var(--link)"
              label={f.name}
              open={!!open[f.id]}
              onToggle={() => onToggle(f.id)}
              active={activeId === f.id}
              onClick={() => onOpenFolder(f.id)}
            />
          </div>
          {open[f.id] && (
            <FolderTree
              parent={f.id}
              depth={depth + 1}
              folders={folders}
              objects={objects}
              open={open}
              activeId={activeId}
              onToggle={onToggle}
              onOpenFolder={onOpenFolder}
              dragProps={dragProps}
              dropProps={dropProps}
              dropStyle={dropStyle}
            />
          )}
        </div>
      ))}
      {items.map((o) => (
        <div key={`${o.kind}-${o.id}`} {...dragProps({ type: "object", kind: o.kind, id: o.id })}>
          <TreeRow depth={depth} icon={KIND_ICON[o.kind]} label={o.name} href={o.href} />
        </div>
      ))}
    </>
  );
}

function TreeRow({
  depth,
  icon,
  iconColor,
  label,
  open,
  onToggle,
  active,
  onClick,
  href,
}: {
  depth: number;
  icon: React.ReactNode;
  iconColor?: string;
  label: string;
  open?: boolean;
  onToggle?: () => void;
  active?: boolean;
  onClick?: () => void;
  href?: string;
}) {
  const body = (
    <>
      <span className="shrink-0" style={{ color: iconColor ?? "var(--text-secondary)" }}>
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </>
  );
  return (
    <div
      className="flex h-7 items-center gap-1 pr-2 hover:bg-[var(--table-row-hover)]"
      style={{
        paddingLeft: 8 + depth * 14,
        background: active ? "var(--table-row-hover)" : undefined,
        boxShadow: active ? "inset 2px 0 0 var(--action-primary-bg)" : undefined,
      }}
    >
      {onToggle ? (
        <button
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center"
          onClick={onToggle}
          aria-label={open ? `Collapse ${label}` : `Expand ${label}`}
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
      ) : (
        <span className="w-5 shrink-0" />
      )}
      {href ? (
        <Link href={href} className="flex min-w-0 flex-1 items-center gap-1.5" style={{ color: "var(--text-primary)" }} title={label}>
          {body}
        </Link>
      ) : (
        <button className="flex min-w-0 flex-1 items-center gap-1.5 text-left" style={{ color: "var(--text-primary)" }} onClick={onClick} title={label}>
          {body}
        </button>
      )}
    </div>
  );
}
