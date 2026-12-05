"use client";

import { Database, Download, Plus, Server, Workflow } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Badge, Button, Dropdown, ErrorBanner, Field, Input, Modal, Select, Skeleton, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import {
  COMPUTE_KINDS, PROVIDER_PRESETS, type CatalogConnection, type ComputeInput, type ComputeKind, type ComputeProbe,
  type ComputeTarget, type CredentialInput, type CredentialStatus, type ProviderConnection, type ProviderInput, type ProviderPreset,
} from "@/lib/integrations";
import { useAsync } from "@/lib/useAsync";
import { ComputeIcon, ProviderIcon } from "./ConnectionIcon";

const secondary = { color: "var(--text-secondary)" };
const iconBox = "flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-[var(--bg-secondary)]";
const CLOUD_SETUP = {
  aws: { label: "AWS Session Manager", url: "https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html" },
  azure: { label: "Azure Bastion", url: "https://learn.microsoft.com/azure/bastion/connect-native-client-windows" },
  gcp: { label: "Google Cloud IAP", url: "https://docs.cloud.google.com/compute/docs/connect/ssh-using-iap" },
};

function Panel({ id, title, icon, action, children }: { id: string; title: string; icon: ReactNode; action: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="lh-card mb-4 scroll-mt-4">
      <header className="flex items-center justify-between gap-3 px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
        <h2 className="flex items-center gap-2 text-sm font-semibold">{icon}{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

function CredentialFields({ value, current, onChange, label }: {
  value: CredentialInput;
  current?: CredentialStatus;
  onChange: (value: CredentialInput) => void;
  label: string;
}) {
  const credentialMode = value.clear_credential ? "clear" : value.secret !== undefined ? "secret"
    : value.credential_env !== undefined ? "env" : "keep";
  return (
    <div className="grid gap-3">
      <Field label="Authentication" hint={current?.credential_env ? `Configured from ${current.credential_env}`
        : current?.has_credential ? "A credential is stored on the workspace API." : undefined}>
        <Select ariaLabel="Authentication" value={credentialMode} onChange={(mode) => {
          onChange(mode === "secret" ? { secret: "" } : mode === "env" ? { credential_env: "" }
            : mode === "clear" ? { clear_credential: true } : {});
        }} options={[
          { value: "keep", label: current?.has_credential ? "Keep current credential" : "None" },
          { value: "secret", label: `Enter ${label.toLowerCase()}` },
          { value: "env", label: "Read a server environment variable" },
          ...(current?.has_credential ? [{ value: "clear", label: "Remove stored credential" }] : []),
        ]} />
      </Field>
      {credentialMode === "secret" && <Field label={label} required>
        <Input type="password" autoComplete="new-password" value={value.secret ?? ""} onChange={(event) => onChange({ secret: event.target.value })} />
      </Field>}
      {credentialMode === "env" && <Field label="Environment variable" required>
        <Input className="mono" placeholder="LAKEHOUSE_CRED_PROVIDER" value={value.credential_env ?? ""}
          onChange={(event) => onChange({ credential_env: event.target.value })} />
      </Field>}
    </div>
  );
}

function DoneFooter({ busy, disabled, label, onCancel, onSave }: {
  busy: boolean; disabled?: boolean; label: string; onCancel: () => void; onSave: () => void;
}) {
  return <><Button onClick={onCancel} disabled={busy}>Cancel</Button>
    <Button variant="primary" loading={busy} disabled={disabled} onClick={onSave}>{label}</Button></>;
}

function RemoveConnection({ name, close, remove }: { name: string; close: () => void; remove: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function confirm() {
    setBusy(true);
    setError("");
    try { await remove(); close(); }
    catch (error) { setError(String(error instanceof Error ? error.message : error)); }
    finally { setBusy(false); }
  }
  return <Modal open onClose={() => !busy && close()} title={`Remove ${name}?`} footer={
    <><Button onClick={close} disabled={busy}>Cancel</Button><Button variant="danger" loading={busy} onClick={confirm}>Remove</Button></>
  }><p className="text-sm" style={secondary}>This removes the connection from this workspace.</p>
    {error && <ErrorBanner message={error} />}</Modal>;
}

function ProviderForm({ current, adapters, close, saved }: {
  current?: ProviderConnection; adapters: { id: string; name: string }[]; close: () => void; saved: () => void;
}) {
  const [preset, setPreset] = useState<ProviderPreset>((current?.preset as ProviderPreset | undefined) ?? "openrouter");
  const [name, setName] = useState(current?.name ?? "");
  const [url, setUrl] = useState(current?.base_url ?? PROVIDER_PRESETS.openrouter.url ?? "");
  const [adapter, setAdapter] = useState(current?.adapter ?? adapters[0]?.id ?? "");
  const [credential, setCredential] = useState<CredentialInput>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isCli = preset === "cli";
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const body: ProviderInput = { name, preset, ...(isCli ? { adapter } : { base_url: url, ...credential }) };
      if (current) await api.integrations.saveProvider(current.id, body);
      else await api.integrations.addProvider(body);
      saved();
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the provider");
    } finally { setBusy(false); }
  }
  return (
    <Modal open title={current ? "Edit provider" : "Add model provider"} onClose={() => !busy && close()}
      footer={<DoneFooter label="Save provider" busy={busy} disabled={(isCli ? !adapter : !url.trim()) || missingCredential(credential)}
        onCancel={close} onSave={submit} />}>
      <div className="grid gap-3">
        {error && <ErrorBanner message={error} />}
        <Field label="Provider">
          <Select ariaLabel="Provider" disabled={!!current} value={preset} onChange={(value) => {
            const next = value as ProviderPreset;
            setPreset(next);
            setUrl(PROVIDER_PRESETS[next].url ?? "");
            setCredential({});
          }} options={Object.entries(PROVIDER_PRESETS).map(([value, entry]) => ({ value, label: entry.label }))} />
        </Field>
        <Field label="Display name"><Input value={name} onChange={(event) => setName(event.target.value)} placeholder={PROVIDER_PRESETS[preset].label} /></Field>
        {isCli ? (
          <Field label="Server adapter" hint={adapters.length ? "Select an adapter installed on the workspace API host."
            : "Place a lakehouse.model.v1 manifest in the API host’s adapter directory, then refresh Settings."}>
            <Select ariaLabel="Server adapter" value={adapter} disabled={!!current} onChange={setAdapter}
              options={adapters.length ? adapters.map((item) => ({ value: item.id, label: item.name })) : [{ value: "", label: "No adapters installed" }]} />
          </Field>
        ) : (
          <>
            <Field label="API base URL" required hint="Enter the base URL including its API prefix, such as /v1.">
              <Input value={url} onChange={(event) => setUrl(event.target.value)} className="mono" spellCheck={false} />
            </Field>
            <CredentialFields label="API key" current={current} value={credential} onChange={setCredential} />
          </>
        )}
      </div>
    </Modal>
  );
}

function missingCredential(credential: CredentialInput) {
  return credential.secret === "" || credential.credential_env === "";
}

export function ModelProviders() {
  const data = useAsync(api.integrations.providers, []);
  const [edit, setEdit] = useState<ProviderConnection | "new" | null>(null);
  const [remove, setRemove] = useState<ProviderConnection | null>(null);
  const toast = useToast();

  async function test(provider: ProviderConnection) {
    try {
      const options = await api.integrations.providerModels(provider.id);
      toast(`Provider responded · ${options.length} discoverable model${options.length === 1 ? "" : "s"}`, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Provider test failed", "danger");
    }
  }

  return (
    <Panel id="model-providers" title="Model providers" icon={<Workflow size={16} />}
      action={<Button size="sm" icon={<Plus size={14} />} onClick={() => setEdit("new")} disabled={!data.data}>Add provider</Button>}>
      {data.loading && !data.data && <div className="p-4"><Skeleton style={{ height: 80 }} /></div>}
      {data.error && <div className="p-4"><ErrorBanner message={data.error} onRetry={data.reload} /></div>}
      {data.data?.providers.map((provider) => (
        <div key={provider.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className={iconBox}><ProviderIcon preset={provider.preset} /></div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{provider.name}</div>
            <div className="mono truncate text-xs" style={secondary}>{provider.base_url ?? (provider.adapter || "Local CLI")}</div>
          </div>
          {provider.protocol === "builtin" ? <Badge>Built in</Badge> : <Dropdown trigger={<Button size="sm">Actions</Button>} items={[
            { label: provider.protocol === "cli" ? "Read adapter models" : "Discover models", onClick: () => test(provider) },
            { label: "Edit connection", onClick: () => setEdit(provider) },
            { label: "Remove connection", danger: true, onClick: () => setRemove(provider) },
          ]} />}
        </div>
      ))}
      <div className="flex flex-wrap gap-4 px-4 py-2.5 text-xs">
        <Link className="text-[var(--link)] hover:underline" href="/models?view=external">Open external model registry</Link>
        <a className="text-[var(--link)] hover:underline" href="/api/integrations/adapter-docs/PROTOCOL.md" download>CLI adapter protocol</a>
        <a className="text-[var(--link)] hover:underline" href="/api/integrations/adapter-docs/AGENTS.md" download>Adapter AGENTS.md</a>
      </div>
      {edit && <ProviderForm current={edit === "new" ? undefined : edit} adapters={data.data?.adapters ?? []}
        close={() => setEdit(null)} saved={data.reload} />}
      {remove && <RemoveConnection name={remove.name} close={() => setRemove(null)}
        remove={async () => { await api.integrations.removeProvider(remove.id); data.reload(); }} />}
    </Panel>
  );
}

function ComputeForm({ current, close, saved }: { current?: ComputeTarget; close: () => void; saved: () => void }) {
  const [form, setForm] = useState<ComputeInput>({
    name: current?.name ?? "", kind: current?.kind ?? "local", transport: current?.transport ?? "connect",
    endpoint: current?.endpoint ?? "sc://127.0.0.1:15002", ssh_target: current?.ssh_target ?? "",
    ssh_port: current?.ssh_port, remote_port: current?.remote_port ?? 15002,
  });
  const [credential, setCredential] = useState<CredentialInput>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const connected = form.transport === "connect";
  const cloudSetup = form.kind === "local" || form.kind === "ssh" ? undefined : CLOUD_SETUP[form.kind];
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const body = connected ? { ...form, ...credential } : form;
      if (current) await api.integrations.saveCompute(current.id, body);
      else await api.integrations.addCompute(body);
      saved();
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the compute target");
    } finally { setBusy(false); }
  }
  return (
    <Modal open title={current ? "Edit compute target" : "Add compute target"} onClose={() => !busy && close()}
      footer={<DoneFooter label="Save target" busy={busy} disabled={!form.name.trim() ||
        (connected ? !form.endpoint?.trim() || missingCredential(credential) : !form.ssh_target?.trim() || !form.remote_port)}
        onSave={submit} onCancel={close} />}>
      <div className="grid gap-3">
        {error && <ErrorBanner message={error} />}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Host type">
            <div className="flex items-center gap-2">
              <span className={iconBox}><ComputeIcon kind={form.kind} /></span>
              <Select className="flex-1" ariaLabel="Host type" value={form.kind} onChange={(kind) => setForm({
                ...form, kind: kind as ComputeKind, transport: kind === "local" ? "connect" : "ssh",
              })} options={Object.entries(COMPUTE_KINDS).map(([value, label]) => ({ value, label }))} />
            </div>
          </Field>
          <Field label="Connection">
            <Select ariaLabel="Connection" value={form.transport} onChange={(transport) => setForm({
              ...form, transport: transport as ComputeInput["transport"],
            })} options={[{ value: "connect", label: "Spark Connect endpoint" }, { value: "ssh", label: "SSH tunnel" }]} />
          </Field>
        </div>
        <Field label="Name" required><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        {connected ? (
          <>
            <Field label="Spark Connect endpoint" required hint="Use loopback for local Spark or a tunnel. For a remote gateway use sc://host:443/;use_ssl=true.">
              <Input className="mono" value={form.endpoint} spellCheck={false} onChange={(event) => setForm({ ...form, endpoint: event.target.value })} />
            </Field>
            <CredentialFields label="Bearer token" current={current} value={credential} onChange={setCredential} />
          </>
        ) : (
          <>
            <Field label="SSH host alias" required hint="Use the API host’s OpenSSH configuration or user@hostname. Load SSH credentials on that host.">
              <Input className="mono" value={form.ssh_target} onChange={(event) => setForm({ ...form, ssh_target: event.target.value })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="SSH port"><Input type="number" min={1} max={65535} value={form.ssh_port ?? ""} placeholder="From SSH config"
                onChange={(event) => setForm({ ...form, ssh_port: Number(event.target.value) || undefined })} /></Field>
              <Field label="Spark port on host" required><Input type="number" min={1} max={65535} value={form.remote_port ?? ""}
                onChange={(event) => setForm({ ...form, remote_port: Number(event.target.value) || undefined })} /></Field>
            </div>
          </>
        )}
        {cloudSetup && <p className="text-xs" style={secondary}>
          Deploy the kit on your VM and connect privately through{" "}
          <a className="text-[var(--link)] hover:underline" href={cloudSetup.url} target="_blank" rel="noreferrer">{cloudSetup.label}</a>.
        </p>}
      </div>
    </Modal>
  );
}

export function ComputeConnections({ showSettings = true }: { showSettings?: boolean }) {
  const data = useAsync(api.integrations.compute, []);
  const [edit, setEdit] = useState<ComputeTarget | "new" | null>(null);
  const [remove, setRemove] = useState<ComputeTarget | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, ComputeProbe>>({});
  const toast = useToast();

  async function test(target: ComputeTarget) {
    setTesting(target.id);
    try {
      const result = await api.integrations.testCompute(target.id);
      setProbes((current) => ({ ...current, [target.id]: result }));
    } catch (error) {
      toast(error instanceof Error ? error.message : "Connection test failed", "danger");
    } finally { setTesting(null); }
  }

  async function makeDefault(target: ComputeTarget) {
    setTesting(target.id);
    try {
      data.setData(await api.integrations.defaultCompute(target.id));
      toast(`${target.name} is the workspace default`, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not set the compute default", "danger");
    } finally { setTesting(null); }
  }

  return (
    <Panel id="compute-targets" title="Compute targets" icon={<Server size={16} />}
      action={showSettings ? <Button size="sm" icon={<Plus size={14} />} onClick={() => setEdit("new")}>Add target</Button>
        : <Link className="text-xs text-[var(--link)] hover:underline" href="/settings#compute-targets">Manage targets</Link>}>
      {data.loading && !data.data && <div className="p-4"><Skeleton style={{ height: 52 }} /></div>}
      {data.error && <div className="p-4"><ErrorBanner message={data.error} onRetry={data.reload} /></div>}
      {data.data?.targets.map((target) => (
        <div key={target.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className={iconBox}><ComputeIcon kind={target.kind} /></div>
          <div className="min-w-36 flex-1">
            <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{target.name}</span>
              {data.data?.default_id === target.id && <Badge tone="info">Default</Badge>}</div>
            <div className="mono break-all text-xs" style={secondary}>
              {COMPUTE_KINDS[target.kind]} · {target.transport === "ssh" ? target.ssh_target : target.endpoint}
            </div>
            {probes[target.id] && <p role="status" className="mt-1 text-xs"
              style={{ color: probes[target.id].reachable ? "var(--text-success)" : "var(--text-danger)" }}>
              {probes[target.id].reachable ? `Spark ${probes[target.id].version} · SQL check passed` : probes[target.id].error}
            </p>}
          </div>
          <Button size="sm" loading={testing === target.id} disabled={testing !== null} onClick={() => test(target)}>Test</Button>
          {showSettings && <Dropdown trigger={<Button size="sm" disabled={testing !== null}>Actions</Button>} items={[
            { label: "Make default", disabled: target.id === data.data?.default_id, onClick: () => makeDefault(target) },
            ...(target.id === "workspace" ? [] : [
              { label: "Edit target", onClick: () => setEdit(target) },
              { label: "Remove target", danger: true, disabled: target.id === data.data?.default_id, onClick: () => setRemove(target) },
            ]),
          ]} />}
        </div>
      ))}
      {showSettings && <details className="px-4 py-3 text-xs" style={secondary}>
        <summary className="cursor-pointer font-medium text-[var(--text-primary)]">Deploy the Compute Kit</summary>
        <p className="mt-2">Use Docker Compose on the API host or on a Linux VM you operate. For AWS EC2, Azure VM or Google Compute Engine, connect privately over SSH or through a TLS gRPC gateway.</p>
        <code className="mono mt-2 block rounded bg-[var(--bg-secondary)] px-2 py-1">bash deploy.sh --local<br />bash deploy.sh SSH_HOST_ALIAS</code>
        <div className="mt-2 flex flex-wrap gap-3">
          <a className="inline-flex items-center gap-1 text-[var(--link)] hover:underline" href="/api/integrations/compute-kit.tar.gz" download>
            <Download size={13} />Download kit</a>
          <a className="text-[var(--link)] hover:underline" href="/api/integrations/kit/README.md" download>Cloud and SSH setup guide</a>
        </div>
      </details>}
      {edit && <ComputeForm current={edit === "new" ? undefined : edit} close={() => setEdit(null)} saved={() => {
        if (edit !== "new") setProbes((current) => {
          const next = { ...current };
          delete next[edit.id];
          return next;
        });
        data.reload();
      }} />}
      {remove && <RemoveConnection name={remove.name} close={() => setRemove(null)}
        remove={async () => { await api.integrations.removeCompute(remove.id); data.reload(); }} />}
    </Panel>
  );
}

export function UnityCatalogConnection() {
  const data = useAsync(api.integrations.catalog, []);
  const [open, setOpen] = useState(false);
  const [reset, setReset] = useState(false);

  return (
    <Panel id="unity-catalog" title="Unity Catalog" icon={<Database size={16} />}
      action={<Button size="sm" disabled={!data.data} onClick={() => setOpen(true)}>Configure</Button>}>
      <div className="grid gap-2 px-4 py-3 text-xs">
        {data.loading && !data.data && <Skeleton style={{ height: 50 }} />}
        {data.error && <ErrorBanner message={data.error} onRetry={data.reload} />}
        {data.data && <>
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="mono break-all">{data.data.url}</span>
            <Badge tone={data.data.source === "settings" ? "info" : "neutral"}>
              {data.data.source === "settings" ? "Workspace settings" : "Server environment"}
            </Badge>
          </div>
          {data.data.spark_url && <div className="break-all" style={secondary}>Spark driver · {data.data.spark_url}</div>}
          {data.data.source === "settings" &&
            <Button className="justify-self-start" variant="tertiary" size="sm" onClick={() => setReset(true)}>Use server defaults</Button>}
        </>}
      </div>
      {open && data.data && <CatalogForm current={data.data} close={() => setOpen(false)} saved={data.setData} />}
      {reset && <RemoveConnection name="workspace catalog override" close={() => setReset(false)}
        remove={async () => { data.setData(await api.integrations.resetCatalog()); }} />}
    </Panel>
  );
}

function CatalogForm({ current, close, saved }: { current: CatalogConnection; close: () => void; saved: (value: CatalogConnection) => void }) {
  const [url, setUrl] = useState(current.url);
  const [sparkUrl, setSparkUrl] = useState(current.spark_url);
  const [credential, setCredential] = useState<CredentialInput>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true);
    setError("");
    try {
      saved(await api.integrations.saveCatalog({ url, spark_url: sparkUrl, ...credential }));
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not connect to Unity Catalog");
    } finally { setBusy(false); }
  }
  return (
    <Modal open title="Configure Unity Catalog" onClose={() => !busy && close()}
      footer={<DoneFooter label="Verify and save" busy={busy} disabled={!url.trim() || missingCredential(credential)} onSave={submit} onCancel={close} />}>
      <div className="grid gap-3">
        {error && <ErrorBanner message={error} />}
        <Field label="Unity Catalog URL" required hint="The Unity Catalog REST origin reachable from the workspace API.">
          <Input className="mono" value={url} onChange={(event) => setUrl(event.target.value)} />
        </Field>
        <Field label="URL from Spark" hint="Set this when the Spark driver reaches the same catalog at a different address.">
          <Input className="mono" value={sparkUrl} placeholder="Use the same URL" onChange={(event) => setSparkUrl(event.target.value)} />
        </Field>
        <CredentialFields current={current} value={credential} label="Bearer token" onChange={setCredential} />
      </div>
    </Modal>
  );
}
