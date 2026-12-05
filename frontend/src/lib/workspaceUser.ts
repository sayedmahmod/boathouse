"use client";

import { useEffect, useState } from "react";

import { api } from "@/lib/api";
import { useWorkspaceSession } from "@/components/shell/WorkspaceSession";

let cached: Promise<string> | null = null;

/** The single workspace user (owner of every workspace object), from /api/config. */
export function useWorkspaceUser(): string | null {
  const { canManage } = useWorkspaceSession();
  const [user, setUser] = useState<string | null>(null);
  useEffect(() => {
    if (!canManage) return;
    let alive = true;
    cached ??= api
      .config()
      .then((c) => c.workspace_user || "workspace user")
      .catch(() => {
        cached = null;
        return "workspace user";
      });
    cached.then((u) => alive && setUser(u));
    return () => {
      alive = false;
    };
  }, [canManage]);
  return canManage ? user : null;
}
