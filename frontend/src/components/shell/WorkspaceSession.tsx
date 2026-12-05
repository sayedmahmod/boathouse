"use client";

import React, { createContext, useContext, useEffect, useState } from "react";

import { Button, ErrorBanner, Field, Input, Modal, Spinner, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import type { WorkspaceSession } from "@/lib/governance";
import { useAsync } from "@/lib/useAsync";
import { BrandMark } from "./BrandMark";

const Context = createContext<{
  active: boolean;
  canManage: boolean;
  principal: WorkspaceSession["principal"];
  logout: () => Promise<void>;
} | null>(null);

export function useWorkspaceSession() {
  const session = useContext(Context);
  if (!session) throw new Error("Workspace session provider is missing");
  return session;
}

export function SessionGate({ children }: { children: React.ReactNode }) {
  const session = useAsync(api.auth.status, []);
  const { reload, setData } = session;
  const toast = useToast();
  useEffect(() => {
    window.addEventListener("lakehouse:unauthorized", reload);
    const refresh = () => { if (!document.hidden) reload(); };
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("lakehouse:unauthorized", reload);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [reload]);

  if (session.error) return <div className="p-6"><ErrorBanner message={session.error} onRetry={reload} /></div>;
  if (!session.data) return <div className="grid h-screen place-items-center" role="status" aria-label="Checking workspace session"><Spinner /></div>;
  const { enabled: active, principal } = session.data;
  if (active && !principal) return <SignIn onSignedIn={setData} />;

  return (
    <Context.Provider value={{
      active,
      principal,
      canManage: !active || Boolean(principal?.is_admin),
      logout: async () => {
        try { setData(await api.auth.logout()); }
        catch (err) { toast(err instanceof Error ? err.message : "Could not sign out", "danger"); reload(); }
      },
    }}>
      {children}
    </Context.Provider>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: (session: WorkspaceSession) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <main className="grid min-h-screen place-items-center px-5" style={{ background: "var(--bg-secondary)" }}>
      <form className="lh-card flex w-full max-w-[390px] flex-col gap-4 p-7" style={{ background: "var(--bg-primary)" }}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          try { onSignedIn(await api.auth.login(username.trim(), password)); }
          catch (err) { setError(err instanceof Error ? err.message : "Sign-in failed"); }
          finally { setBusy(false); }
        }}>
        <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
          <span className="workspace-mark" aria-hidden="true"><BrandMark /></span>
          Boathouse
        </div>
        <h1 className="text-[22px] font-semibold">Sign in to your workspace</h1>
        <Field label="Username" required><Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required /></Field>
        <Field label="Password" required><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></Field>
        {error && <ErrorBanner message={error} />}
        <Button type="submit" variant="primary" loading={busy} disabled={!username.trim() || !password}>Sign in</Button>
      </form>
    </main>
  );
}

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  return (
    <Modal open onClose={onClose} title="Change password" footer={
      <><Button onClick={onClose}>Cancel</Button><Button form="change-password" type="submit" variant="primary" loading={busy}>Change password</Button></>
    }>
      <form id="change-password" className="flex flex-col gap-3" onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError(null);
        try { await api.auth.changePassword(current, next); toast("Password updated", "success"); onClose(); }
        catch (err) { setError(err instanceof Error ? err.message : "Could not update password"); }
        finally { setBusy(false); }
      }}>
        <Field label="Current password" required><Input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        <Field label="New password" hint="At least 12 characters" required><Input type="password" autoComplete="new-password" required minLength={12} maxLength={256} value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}
