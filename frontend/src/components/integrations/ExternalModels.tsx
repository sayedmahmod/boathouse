"use client";

import { Braces, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, DataTable, Dropdown, EmptyState, ErrorBanner, Field, Input, Modal, SearchInput, Select, Skeleton, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import type { ExternalModel, ProviderConnection, ProviderModel } from "@/lib/integrations";
import { useAsync } from "@/lib/useAsync";
import { ProviderIcon } from "./ConnectionIcon";

const secondary = { color: "var(--text-secondary)" };

export function ExternalModels({ creating, setCreating }: { creating: boolean; setCreating: (value: boolean) => void }) {
  const registry = useAsync(api.integrations.models, []);
  const connections = useAsync(api.integrations.providers, []);
  const providers = connections.data?.providers ?? [];
  const [search, setSearch] = useState("");
  const [testing, setTesting] = useState<ExternalModel | null>(null);
  const [removing, setRemoving] = useState<ExternalModel | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [busy, setBusy] = useState(false);

  const needle = search.toLowerCase().trim();
  const providerName = (id: string) => providers.find((provider) => provider.id === id)?.name ?? "Provider unavailable";
  const rows = (registry.data ?? []).filter((model) =>
    [model.name, model.model, model.description, providerName(model.provider_id)].some((value) => value.toLowerCase().includes(needle)),
  );

  async function remove() {
    if (!removing) return;
    setBusy(true);
    setRemoveError("");
    try {
      await api.integrations.removeModel(removing.id);
      setRemoving(null);
      registry.reload();
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : "Could not remove the model");
    } finally { setBusy(false); }
  }

  return (
    <>
      {registry.loading && !registry.data && <Skeleton style={{ height: 130 }} />}
      {registry.error && <ErrorBanner message={registry.error} onRetry={registry.reload} />}
      {connections.error && <ErrorBanner message={connections.error} onRetry={connections.reload} />}
      {registry.data?.length === 0 && <EmptyState icon={<Braces size={26} />} title="No external models"
        description="Register a model from a configured API provider or a local CLI."
        action={<Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>Register external model</Button>} />}
      {!!registry.data?.length && (
        <>
          <div className="mb-3"><SearchInput value={search} onChange={setSearch} placeholder="Filter external models" className="max-w-80" /></div>
          <div className="lh-card">
            <DataTable rows={rows} keyOf={(row) => row.id} emptyMessage="No matching models"
              columns={[
                { key: "name", header: "Name", render: (row) => <div><div className="font-medium">{row.name}</div>
                  {row.description && <div className="text-xs" style={secondary}>{row.description}</div>}</div> },
                { key: "provider", header: "Provider", render: (row) => {
                  const provider = providers.find((item) => item.id === row.provider_id);
                  return <span className="flex items-center gap-2">{provider && <ProviderIcon preset={provider.preset} />}{providerName(row.provider_id)}</span>;
                } },
                { key: "model", header: "Upstream model ID", render: (row) => <span className="mono text-xs">{row.model}</span> },
                { key: "actions", header: "", align: "right", render: (row) => <Dropdown trigger={<Button size="sm">Actions</Button>}
                  items={[
                    { label: "Test model", icon: <Play size={13} />, onClick: () => setTesting(row) },
                    { label: "Remove from registry", danger: true, onClick: () => { setRemoveError(""); setRemoving(row); } },
                  ]} /> },
              ]} />
          </div>
        </>
      )}
      {creating && <RegisterModel providers={providers} close={() => setCreating(false)} saved={registry.reload} />}
      {testing && <TestModel model={testing} provider={providerName(testing.provider_id)} onClose={() => setTesting(null)} />}
      {removing && <Modal open onClose={() => !busy && setRemoving(null)} title={`Remove ${removing.name}?`} footer={
        <><Button disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={remove}>Remove</Button></>
      }>
        {removeError && <ErrorBanner message={removeError} />}
        <p className="text-sm" style={secondary}>The model will be removed from the workspace registry.</p>
      </Modal>}
    </>
  );
}

function RegisterModel({ providers, close, saved }: { providers: ProviderConnection[]; close: () => void; saved: () => void }) {
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [discovered, setDiscovered] = useState<ProviderModel[] | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selection = provider || providers[0]?.id || "";

  async function discover() {
    setDiscovering(true);
    setError("");
    try { setDiscovered(await api.integrations.providerModels(selection)); }
    catch (error) { setError(error instanceof Error ? error.message : "Could not discover models"); }
    finally { setDiscovering(false); }
  }

  async function register() {
    setBusy(true);
    setError("");
    try {
      await api.integrations.addModel({ name: name.trim() || model.trim(), provider_id: selection, model: model.trim(), description });
      saved();
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not register the model");
    } finally { setBusy(false); }
  }

  return (
    <Modal open onClose={() => !busy && close()} title="Register external model" footer={
      <><Button disabled={busy} onClick={close}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!selection || !model.trim() || discovering} onClick={register}>Register model</Button></>
    }>
      <div className="grid gap-3">
        {error && <ErrorBanner message={error} />}
        <Field label="Provider connection" required>
          <Select ariaLabel="Provider connection" disabled={discovering || busy} value={selection} onChange={(value) => {
            setProvider(value);
            setDiscovered(null);
            setModel("");
            setError("");
          }} options={providers.map((item) => ({ value: item.id, label: item.name }))} />
        </Field>
        <Link href="/settings#model-providers" className="text-xs text-[var(--link)] hover:underline">Manage provider connections</Link>
        <div className="flex items-end gap-2">
          <Field label="Upstream model ID" required className="flex-1">
            <Input className="mono" value={model} placeholder="Enter the identifier from the provider" onChange={(event) => setModel(event.target.value)} />
          </Field>
          <Button loading={discovering} disabled={!selection || busy} onClick={discover}>Find models</Button>
        </div>
        {discovered && (discovered.length ? <Select ariaLabel="Discovered models" value={discovered.some((item) => item.id === model) ? model : ""}
          options={[{ value: "", label: "Choose a discovered model" }, ...discovered.map((item) => ({ value: item.id, label: item.name || item.id }))]}
          onChange={setModel} /> : <p className="text-xs" style={secondary}>No models were listed. Enter a model ID above.</p>)}
        <Field label="Display name"><Input value={name} onChange={(event) => setName(event.target.value)} placeholder={model || "Defaults to the model ID"} /></Field>
        <Field label="Description"><Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} /></Field>
      </div>
    </Modal>
  );
}

function TestModel({ model, provider, onClose }: { model: ExternalModel; provider: string; onClose: () => void }) {
  const [prompt, setPrompt] = useState("Reply with OK.");
  const [output, setOutput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    setError("");
    setOutput("");
    try {
      setOutput((await api.integrations.generate(model.id, prompt)).output);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Model request failed");
    } finally { setBusy(false); }
  }
  return <Modal open onClose={() => !busy && onClose()} title={`Test ${model.name}`} footer={
    <><Button disabled={busy} onClick={onClose}>Close</Button><Button loading={busy} disabled={!prompt.trim()} variant="primary" onClick={run}>Run test</Button></>
  }>
    <div className="grid gap-3">
      <p className="text-xs" style={secondary}>{provider} · <span className="mono">{model.model}</span></p>
      {error && <ErrorBanner message={error} />}
      <Field label="Prompt" hint="Runs one request on the configured provider and can incur usage charges.">
        <Textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} />
      </Field>
      {output && <pre role="status" className="mono max-h-64 overflow-auto whitespace-pre-wrap rounded bg-[var(--bg-secondary)] p-3 text-xs">{output}</pre>}
    </div>
  </Modal>;
}
