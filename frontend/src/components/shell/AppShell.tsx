"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { WorkspaceNavigation } from "./WorkspaceNavigation";
import { TopBar } from "./TopBar";
import { useWorkspaceSession } from "./WorkspaceSession";

const SIDEBAR_KEY = "ol-sidebar";
const sidebarListeners = new Set<() => void>();
let sidebarMemory: boolean | null = null;

function readCollapsed(): boolean {
  if (sidebarMemory !== null) return sidebarMemory;
  try {
    return localStorage.getItem(SIDEBAR_KEY) === "collapsed";
  } catch {
    return false;
  }
}

function writeCollapsed(next: boolean) {
  sidebarMemory = next;
  try {
    localStorage.setItem(SIDEBAR_KEY, next ? "collapsed" : "expanded");
  } catch {
    /* non-fatal: the in-memory value still applies */
  }
  sidebarListeners.forEach((listener) => listener());
}

function subscribeCollapsed(listener: () => void) {
  sidebarListeners.add(listener);
  return () => {
    sidebarListeners.delete(listener);
  };
}

export function AppShell({ children }: { children: React.ReactNode }) {
  // Server render is always expanded; the stored preference applies on hydration.
  const collapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed, () => false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { canManage } = useWorkspaceSession();
  const pathname = usePathname();
  const allowed = canManage || pathname === "/catalog" || pathname.startsWith("/catalog/");
  useEffect(() => {
    if (!mobileOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [mobileOpen]);

  return (
    <div className="flex h-dvh w-full overflow-hidden">
      {mobileOpen && <button type="button" className="workspace-sidebar-backdrop" aria-label="Close navigation overlay" onClick={() => setMobileOpen(false)} />}
      <WorkspaceNavigation collapsed={collapsed} mobileOpen={mobileOpen}
        onToggle={() => writeCollapsed(!collapsed)} onClose={() => setMobileOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar mobileNavigationOpen={mobileOpen} onToggleNavigation={() => setMobileOpen((open) => !open)} />
        <main className="min-h-0 flex-1 overflow-y-auto" style={{ background: "var(--bg-primary)" }}>
          {allowed ? children : (
            <div className="p-8">
              <h1 className="mb-2 text-xl font-semibold">Catalog access</h1>
              <p className="mb-3">Open the catalog to see the data shared with your account.</p>
              <Link href="/catalog">Open catalog</Link>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
