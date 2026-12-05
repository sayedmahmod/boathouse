"use client";

import { Boxes, ChevronDown, Copy, MoreVertical, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import React, { useEffect, useState } from "react";

import { Chart } from "@/components/charts/Chart";
import { AboutGrid, DescriptionEditor, SectionTitle, TagsEditor } from "@/components/models/ModelParts";
import { PageHeader } from "@/components/shell/PageHeader";
import { SERVING_HREF, ServingStateLabel, endpointHref, invocationUrl, isBusy } from "@/components/serving/serving";
import { Button, DataTable, Dropdown, ErrorBanner, IconButton, Modal, Select, Skeleton, Tabs, Textarea, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { modelHrefFromFullName } from "@/lib/models";
import type { ServingEndpoint } from "@/lib/types";
import { useAsync, useInterval } from "@/lib/useAsync";

export default function ServingEndpointPage() {
  const name = decodeURIComponent(useParams<{ name: string }>().name);
  const router = useRouter();
  const toast = useToast();
  const endpoint = useAsync(() => api.serving.get(name), [name]);
  const [tab, setTab] = useState("metrics");
  const [querying, setQuerying] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const e = endpoint.data;
  useInterval(() => endpoint.reload(), isBusy(e) ? 2000 : null);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      toast(label, "success");
      endpoint.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Request failed", "danger");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.serving.remove(name);
      toast(`Endpoint ${name} deleted`, "success");
      router.push(SERVING_HREF);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the endpoint", "danger");
      setBusy(false);
    }
  };

  const copy = (text: string, what: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => toast(`${what} copied`, "success"))
      .catch(() => toast("Clipboard not available", "danger"));

  const curl = e
    ? `curl -X POST ${invocationUrl(e)} \\\n  -H "Content-Type: application/json" \\\n  -d '{"dataframe_split": {"columns": [...], "data": [[...]]}}'`
    : "";

  return (
    <div className="pb-10">
      <PageHeader
        title={name}
        breadcrumbs={[{ label: "Serving endpoints", href: SERVING_HREF }]}
        actions={
          e && (
            <>
              <Dropdown
                trigger={
                  <IconButton title="More actions">
                    <MoreVertical size={16} />
                  </IconButton>
                }
                items={[{ label: "Delete", icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting(true) }]}
              />
              <Button onClick={() => router.push(`${endpointHref(name)}/edit`)}>Edit</Button>
              {e.state === "STOPPED" ? (
                <Button onClick={() => act("Endpoint starting", () => api.serving.start(name))} loading={busy}>
                  Start
                </Button>
              ) : (
                <Button onClick={() => act("Endpoint stopped", () => api.serving.stop(name))} loading={busy} disabled={isBusy(e)}>
                  Stop
                </Button>
              )}
              <span className="inline-flex">
                <Button variant="primary" className="rounded-r-none" onClick={() => setQuerying(true)}>
                  Query endpoint
                </Button>
                <Dropdown
                  trigger={
                    <Button variant="primary" className="rounded-l-none border-l px-1.5" aria-label="More ways to use the endpoint">
                      <ChevronDown size={14} />
                    </Button>
                  }
                  items={[
                    { label: "Copy invocation URL", onClick: () => void copy(invocationUrl(e), "Invocation URL") },
                    { label: "Copy curl command", onClick: () => void copy(curl, "curl command") },
                  ]}
                />
              </span>
            </>
          )
        }
      />

      <div className="px-6">
        {endpoint.loading && !e && <Skeleton style={{ height: 240 }} />}
        {endpoint.error && <ErrorBanner message={endpoint.error} onRetry={endpoint.reload} />}

        {e && (
          <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-w-0 flex-col gap-6">
              <div className="lh-card flex items-stretch overflow-hidden" style={{ fontSize: 13 }}>
                <div className="flex shrink-0 items-center px-4 py-3" style={{ borderRight: "1px solid var(--border)" }}>
                  <ServingStateLabel state={e.state} title={e.state_message} />
                </div>
                <div className="mono flex min-w-0 flex-1 items-center px-4 py-3" style={{ fontSize: 12 }}>
                  <span className="truncate">{invocationUrl(e)}</span>
                </div>
                <div className="flex items-center px-2">
                  <IconButton title="Copy invocation URL" onClick={() => void copy(invocationUrl(e), "Invocation URL")}>
                    <Copy size={14} />
                  </IconButton>
                </div>
              </div>
              {e.state === "FAILED" && e.state_message && <ErrorBanner message={e.state_message} />}

              <section>
                <h2 className="mb-2 font-semibold" style={{ fontSize: 18 }}>
                  Active configuration
                </h2>
                <DataTable
                  dense
                  rows={e.served_entities}
                  keyOf={(s) => s.name}
                  columns={[
                    {
                      key: "entity",
                      header: "Entity",
                      render: (s) => (
                        <Link href={modelHrefFromFullName(s.entity_name)} className="inline-flex items-center gap-1.5">
                          <Boxes size={13} />
                          {s.entity_name}
                        </Link>
                      ),
                    },
                    {
                      key: "version",
                      header: "Version",
                      width: 90,
                      render: (s) => <Link href={`${modelHrefFromFullName(s.entity_name)}/version/${s.entity_version}`}>{s.entity_version}</Link>,
                    },
                    { key: "name", header: "Name", render: (s) => <span className="mono whitespace-nowrap" style={{ fontSize: 12 }}>{s.name}</span> },
                    { key: "state", header: "State", width: 190, render: () => <ServingStateLabel state={e.state} title={e.state_message} /> },
                    {
                      key: "compute",
                      header: "Compute",
                      render: () => (
                        <span className="whitespace-nowrap" title="Scored in the workspace API process">
                          <b>CPU</b> <span style={{ color: "var(--text-secondary)" }}>in-process</span>
                        </span>
                      ),
                    },
                    { key: "traffic", header: "Traffic (%)", width: 100, render: (s) => s.traffic_percentage },
                  ]}
                />
              </section>

              <section>
                <Tabs
                  active={tab}
                  onChange={setTab}
                  className="mb-4"
                  tabs={[
                    { id: "metrics", label: "Metrics" },
                    { id: "events", label: "Events" },
                  ]}
                />
                {tab === "metrics" ? <MetricsTab name={name} /> : <EventsTab name={name} state={e.state} />}
              </section>
            </div>

            <aside className="flex flex-col">
              <section className="pb-5" style={{ borderBottom: "1px solid var(--border)" }}>
                <SectionTitle>About this endpoint</SectionTitle>
                <AboutGrid
                  rows={[
                    ["Created by", e.created_by || "—"],
                    ["Created at", formatDateTime(e.created_at)],
                    ["Last modified", formatDateTime(e.updated_at)],
                    ["Task", e.task],
                    ["Route optimization", "Not enabled"],
                  ]}
                />
              </section>
              <section className="py-5" style={{ borderBottom: "1px solid var(--border)" }}>
                <SectionTitle>Tags</SectionTitle>
                <TagsEditor
                  tags={e.tags}
                  onSave={async (tags) => {
                    await api.serving.update(name, { tags });
                    endpoint.reload();
                  }}
                />
              </section>
              <section className="pt-5">
                <SectionTitle>Description</SectionTitle>
                <DescriptionEditor
                  variant="link"
                  value={e.description}
                  onSave={async (description) => {
                    await api.serving.update(name, { description });
                    endpoint.reload();
                  }}
                />
              </section>
            </aside>
          </div>
        )}
      </div>

      {e && <QueryModal open={querying} onClose={() => setQuerying(false)} endpoint={e} />}

      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete serving endpoint"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={remove} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13 }}>
          Delete <b>{name}</b>? Clients calling its URL get an error afterwards. The registered model is not changed.
        </p>
      </Modal>
    </div>
  );
}

/** "Query endpoint" dialog: edit a JSON request, send it and show the response. */
function QueryModal({ open, onClose, endpoint }: { open: boolean; onClose: () => void; endpoint: ServingEndpoint }) {
  const [body, setBody] = useState<string | null>(null);
  const [result, setResult] = useState<{ status: number; text: string; ms: number; servedBy: string | null } | null>(null);
  const [sending, setSending] = useState(false);
  const [loadingExample, setLoadingExample] = useState(false);

  const showExample = async () => {
    setLoadingExample(true);
    try {
      const { example } = await api.serving.example(endpoint.name);
      setBody(JSON.stringify(example ?? { dataframe_split: { columns: [], data: [] } }, null, 2));
    } catch {
      setBody(JSON.stringify({ dataframe_split: { columns: [], data: [] } }, null, 2));
    } finally {
      setLoadingExample(false);
    }
  };

  useEffect(() => {
    if (!open || body !== null) return;
    const empty = JSON.stringify({ dataframe_split: { columns: [], data: [] } }, null, 2);
    api.serving
      .example(endpoint.name)
      .then(({ example }) => setBody(example ? JSON.stringify(example, null, 2) : empty))
      .catch(() => setBody(empty));
  }, [open, body, endpoint.name]);

  const send = async () => {
    if (body === null) return;
    setSending(true);
    try {
      setResult(await api.serving.invoke(endpoint.name, body));
    } catch (err) {
      setResult({ status: 0, text: err instanceof Error ? err.message : "Request failed", ms: 0, servedBy: null });
    } finally {
      setSending(false);
    }
  };

  let pretty = result?.text ?? "";
  try {
    pretty = JSON.stringify(JSON.parse(pretty), null, 2);
  } catch {
    /* not JSON: show as is */
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Query endpoint"
      width={760}
      footer={
        <>
          <Button onClick={() => void showExample()} loading={loadingExample}>
            Show example
          </Button>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" onClick={send} loading={sending} disabled={endpoint.state !== "READY" || !body}>
            Send request
          </Button>
        </>
      }
    >
      {endpoint.state !== "READY" && (
        <p className="mb-2" style={{ fontSize: 12, color: "var(--text-warning)" }}>
          The endpoint is not ready, so requests are rejected.
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <div className="mb-1 font-semibold" style={{ fontSize: 13 }}>
            Request
          </div>
          <Textarea
            aria-label="Request body"
            className="mono"
            style={{ minHeight: 280, fontSize: 12 }}
            value={body ?? ""}
            onChange={(ev) => setBody(ev.target.value)}
          />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between font-semibold" style={{ fontSize: 13 }}>
            Response
            {result && (
              <span className="font-normal" style={{ fontSize: 12, color: result.status === 200 ? "var(--text-success)" : "var(--text-danger)" }}>
                {result.status || "error"} · {formatNumber(result.ms)} ms{result.servedBy ? ` · ${result.servedBy}` : ""}
              </span>
            )}
          </div>
          <pre
            aria-label="Response body"
            className="mono overflow-auto rounded-[4px] p-2"
            style={{ minHeight: 280, maxHeight: 360, fontSize: 12, background: "var(--bg-secondary)", border: "1px solid var(--border)" }}
          >
            {result ? pretty : "Send a request to see the response."}
          </pre>
        </div>
      </div>
    </Modal>
  );
}

function MetricsTab({ name }: { name: string }) {
  const [range, setRange] = useState("60");
  const metrics = useAsync(() => api.serving.metrics(name, Number(range)), [name, range]);
  useInterval(() => metrics.reload(), 15000);
  const m = metrics.data;
  const label = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const muted = { color: "var(--text-secondary)" };
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Select
          ariaLabel="Time range"
          value={range}
          onChange={setRange}
          className="w-44"
          options={[
            { value: "15", label: "Last 15 minutes" },
            { value: "60", label: "Last hour" },
            { value: "360", label: "Last 6 hours" },
            { value: "1440", label: "Last 24 hours" },
          ]}
        />
        {m && (
          <span style={{ ...muted, fontSize: 12 }}>
            {formatNumber(m.total_requests)} requests · {formatNumber(m.total_errors)} errors · kept for 7 days
          </span>
        )}
      </div>
      {metrics.error && <ErrorBanner message={metrics.error} onRetry={metrics.reload} />}
      {m && (
        <div className="grid gap-4 xl:grid-cols-2">
          <div className="lh-card p-3">
            <div className="mb-2 font-semibold" style={{ fontSize: 13 }}>
              Requests per minute
            </div>
            <Chart
              type="line"
              height={200}
              seriesNames={["Requests", "Errors"]}
              data={m.points.map((p) => ({ label: label(p.ts), values: [p.requests, p.errors] }))}
              valueFormat={(v) => formatNumber(v)}
            />
          </div>
          <div className="lh-card p-3">
            <div className="mb-2 font-semibold" style={{ fontSize: 13 }}>
              Latency (ms)
            </div>
            <Chart
              type="line"
              height={200}
              seriesNames={["Median", "Max"]}
              data={m.points.map((p) => ({ label: label(p.ts), values: [p.latency_p50 ?? 0, p.latency_max ?? 0] }))}
              valueFormat={(v) => `${formatNumber(v, v < 10 ? 1 : 0)} ms`}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function EventsTab({ name, state }: { name: string; state: string }) {
  const events = useAsync(() => api.serving.events(name), [name, state]);
  return (
    <div className="lh-card overflow-hidden">
      {events.error && <ErrorBanner message={events.error} onRetry={events.reload} />}
      <DataTable
        dense
        rows={events.data ?? []}
        keyOf={(ev) => ev.id}
        emptyMessage={events.loading ? "Loading…" : "No events"}
        columns={[
          { key: "time", header: "Time", width: 190, render: (ev) => formatDateTime(ev.time) },
          { key: "type", header: "Type", width: 150, render: (ev) => <span className="mono" style={{ fontSize: 12 }}>{ev.type}</span> },
          { key: "message", header: "Message", render: (ev) => ev.message },
        ]}
      />
    </div>
  );
}
