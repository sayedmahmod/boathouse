import { Bell, Boxes, CloudCog, Database, FileCode, Folder, History, Import, LayoutDashboard, ListChecks, NotebookText, Server, ShieldAlert, ShieldCheck, Terminal, Workflow } from "lucide-react";
import type { LucideIcon } from "lucide-react";

interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  also?: string[];
}

interface NavSection {
  label: string;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  {
    label: "Workspace",
    items: [
      { label: "Files", href: "/workspace", icon: Folder },
      { label: "Recent items", href: "/recents", icon: History },
      { label: "Catalog", href: "/catalog", icon: Database, also: ["/lineage"] },
      { label: "Compute", href: "/compute", icon: Server },
      { label: "Access", href: "/governance", icon: ShieldCheck },
      { label: "AI guardrails", href: "/ai-guardrails", icon: ShieldAlert },
    ],
  },
  {
    label: "Analysis",
    items: [
      { label: "SQL editor", href: "/sql-editor", icon: Terminal },
      { label: "Saved queries", href: "/queries", icon: FileCode },
      { label: "Query history", href: "/query-history", icon: History },
      { label: "Notebooks", href: "/notebooks", icon: NotebookText },
      { label: "Dashboards", href: "/dashboards", icon: LayoutDashboard },
      { label: "Alerts", href: "/alerts", icon: Bell },
    ],
  },
  {
    label: "Workflows",
    items: [
      { label: "Jobs & pipelines", href: "/jobs", icon: Workflow, also: ["/pipelines"] },
      { label: "Runs", href: "/job-runs", icon: ListChecks },
      { label: "Ingestion", href: "/ingestion", icon: Import },
    ],
  },
  {
    label: "Models",
    items: [
      { label: "Model registry", href: "/models", icon: Boxes },
      { label: "Serving endpoints", href: "/serving", icon: CloudCog },
    ],
  },
];

export function matchesItem(item: NavItem, pathname: string) {
  return [item.href, ...(item.also ?? [])].some((href) => pathname === href || pathname.startsWith(href + "/"));
}
