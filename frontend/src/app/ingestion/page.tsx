"use client";

import { Eye, FileUp, Import, Play, RefreshCw, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useRef, useState } from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import { ResultGrid } from "@/components/sql/ResultGrid";
import {
  Badge,
  Button,
  DataTable,
  ErrorBanner,
  Field,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
  useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatBytes, formatDuration, formatRelative } from "@/lib/format";
import type { LandingFile, QueryResult } from "@/lib/types";
import { tableLocation } from "@/lib/storage";
import { useAsync } from "@/lib/useAsync";

type Format = "csv" | "json" | "parquet" | "orc" | "text" | "table";
type Mode = "create" | "replace" | "append";

const TABLE_NAME = /^[A-Za-z_][\w]*\.[A-Za-z_][\w]*\.[A-Za-z_][\w]*$/;

const quote = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

interface Recipe {
  format: Format;
  source: string;
  target: string;
  mode: Mode;
  header: boolean;
  delimiter: string;
  multiLine: boolean;
  createSchema: boolean;
  view: string;
}

/** The statement that creates a temporary view over the source files. */
function sourceView(r: Recipe): string | null {
  if (r.format === "table") return null;
  const options = [`path ${quote(r.source)}`];
  if (r.format === "csv") {
    options.push(`header ${quote(String(r.header))}`, `inferSchema 'true'`);
    if (r.delimiter && r.delimiter !== ",") options.push(`delimiter ${quote(r.delimiter)}`);
  }
  if (r.format === "json" && r.multiLine) options.push(`multiLine 'true'`);
  return `CREATE OR REPLACE TEMPORARY VIEW ${r.view}\nUSING ${r.format}\nOPTIONS (\n  ${options.join(",\n  ")}\n)`;
}

const sourceRef = (r: Recipe) => (r.format === "table" ? r.source : r.view);

/** The full load script; Spark Connect runs ';'-separated statements in order. */
function loadScript(r: Recipe): string {
  const parts: string[] = [];
  const [catalog, schema, table] = r.target.split(".");
  if (r.createSchema && r.mode !== "append") parts.push(`CREATE SCHEMA IF NOT EXISTS ${catalog}.${schema}`);
  const view = sourceView(r);
  if (view) parts.push(view);
  if (r.mode === "append") {
    parts.push(`INSERT INTO ${r.target}\nSELECT * FROM ${sourceRef(r)}`);
  } else {
    parts.push(
      `${r.mode === "replace" ? "CREATE OR REPLACE TABLE" : "CREATE TABLE"} ${r.target}\nUSING DELTA\n` +
        `LOCATION '${tableLocation(catalog, schema, table)}'\nAS SELECT * FROM ${sourceRef(r)}`,
    );
  }
  return parts.join(";\n\n");
}

function previewScript(r: Recipe): string {
  const view = sourceView(r);
  return [view, `SELECT * FROM ${sourceRef(r)} LIMIT 50`].filter(Boolean).join(";\n");
}

/** Run a statement and wait for it to settle. */
async function runToEnd(sql: string): Promise<QueryResult> {
  let result = await api.sql.execute({ sql, source: "ingestion" });
  while (result.status === "RUNNING") {
    await new Promise((resolve) => setTimeout(resolve, 700));
    result = await api.sql.status(result.id);
  }
  return result;
}

function tableNameFor(file: string): string {
  const base = file.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return `unity.bronze.${/^[a-z_]/.test(base) ? base : `t_${base || "upload"}`}`;
}

export default function IngestionPage() {
  const kafka = useAsync(() => api.streaming.status(), []);
  const config = useAsync(() => api.config(), []);
  const landing = useAsync(() => api.ingestion.files(), []);
  const router = useRouter();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);

  const [view] = useState(() => `ingest_src_${Math.random().toString(36).slice(2, 8)}`);
  const [format, setFormat] = useState<Format>("csv");
  const [source, setSource] = useState("file:///data/landing/orders.csv");
  const [target, setTarget] = useState("unity.bronze.orders");
  const [mode, setMode] = useState<Mode>("create");
  const [header, setHeader] = useState(true);
  const [delimiter, setDelimiter] = useState(",");
  const [multiLine, setMultiLine] = useState(false);
  const [createSchema, setCreateSchema] = useState(true);

  const [upload, setUpload] = useState<{ name: string; progress: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<QueryResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<QueryResult | null>(null);

  const recipe: Recipe = { format, source, target, mode, header, delimiter, multiLine, createSchema, view };
  const targetValid = TABLE_NAME.test(target);
  const sourceValid = source.trim() !== "";
  const sql = targetValid && sourceValid ? loadScript(recipe) : "";

  const selectFile = (file: LandingFile) => {
    setSource(file.spark_path);
    const fmt = (["csv", "json", "parquet", "orc", "text"] as const).find((f) => f === file.format) ?? "text";
    setFormat(fmt);
    setDelimiter(file.delimiter ?? ",");
    setTarget(tableNameFor(file.name));
    setPreview(null);
    setOutcome(null);
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    let last: LandingFile | null = null;
    for (const file of list) {
      const existing = landing.data?.files.some((f) => f.name === file.name);
      if (existing && !window.confirm(`${file.name} is already in the landing zone. Replace it?`)) continue;
      setUpload({ name: file.name, progress: 0 });
      try {
        last = await api.ingestion.upload(file, {
          overwrite: existing,
          onProgress: (progress) => setUpload({ name: file.name, progress }),
        });
        toast(`Uploaded ${file.name}`, "success");
      } catch (err) {
        toast(err instanceof Error ? err.message : `Could not upload ${file.name}`, "danger");
      }
    }
    setUpload(null);
    landing.reload();
    if (last && list.length === 1) selectFile(last);
  };

  const removeFile = async (file: LandingFile) => {
    if (!window.confirm(`Delete ${file.name} from the landing zone? Tables already loaded from it are not affected.`)) {
      return;
    }
    try {
      await api.ingestion.deleteFile(file.name);
      toast(`Deleted ${file.name}`, "success");
      landing.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the file", "danger");
    }
  };

  const runPreview = async () => {
    setPreviewing(true);
    setPreview(null);
    try {
      setPreview(await runToEnd(previewScript(recipe)));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Preview failed", "danger");
    } finally {
      setPreviewing(false);
    }
  };

  const runLoad = async () => {
    setRunning(true);
    setOutcome(null);
    try {
      const result = await runToEnd(sql);
      setOutcome(result);
      if (result.status === "FINISHED") {
        toast(`${mode === "append" ? "Appended to" : "Loaded"} ${target}`, "success");
      } else {
        toast(`Load ${result.status.toLowerCase()}`, "danger");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Load failed", "danger");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="pb-10">
      <PageHeader
        title="Data Ingestion"
        description="Upload files to the landing zone, preview them, and load them into Delta tables"
      />

      <div className="flex flex-col gap-4 px-6">
        {/* Landing zone */}
        <div className="lh-card p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold" style={{ fontSize: 14 }}>
              <FileUp size={15} style={{ color: "var(--action-icon-default)" }} />
              Landing zone
            </h2>
            <IconButton title="Refresh file list" onClick={landing.reload}>
              <RefreshCw size={13} />
            </IconButton>
          </div>

          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInput.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") fileInput.current?.click();
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files.length) void uploadFiles(e.dataTransfer.files);
            }}
            className="mb-3 flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md px-4 py-6 text-center"
            style={{
              border: `1px dashed ${dragging ? "var(--link)" : "var(--border)"}`,
              background: dragging ? "var(--action-default-bg-hover)" : "transparent",
              fontSize: 13,
            }}
          >
            <Upload size={18} style={{ color: "var(--action-icon-default)" }} />
            {upload ? (
              <span>
                Uploading {upload.name} — {Math.round(upload.progress * 100)}%
              </span>
            ) : (
              <span>
                Drop CSV, JSON, Parquet, ORC, Avro or text files here, or <span style={{ color: "var(--link)" }}>browse</span>
              </span>
            )}
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {landing.data
                ? `Stored in ${landing.data.directory} — Spark reads it as ${landing.data.spark_root}. Up to ${landing.data.max_upload_mb} MB per file.`
                : "Files are stored where every Spark container can read them."}
            </span>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              accept=".csv,.tsv,.txt,.json,.jsonl,.ndjson,.parquet,.orc,.avro"
              onChange={(e) => {
                if (e.target.files?.length) void uploadFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {landing.loading && <Skeleton style={{ height: 80 }} />}
          {landing.error && <ErrorBanner message={landing.error} onRetry={landing.reload} />}
          {landing.data && (
            <DataTable<LandingFile>
              dense
              rows={landing.data.files}
              keyOf={(f) => f.name}
              onRowClick={selectFile}
              emptyMessage="No files yet. Upload one to load it into a table."
              columns={[
                {
                  key: "name",
                  header: "File",
                  render: (f) => (
                    <span className="mono" style={{ fontSize: 12, fontWeight: source === f.spark_path ? 600 : 400 }}>
                      {f.name}
                    </span>
                  ),
                },
                { key: "format", header: "Format", width: 90, render: (f) => <Badge>{f.format}</Badge> },
                { key: "size", header: "Size", width: 100, align: "right", render: (f) => formatBytes(f.size) },
                {
                  key: "modified",
                  header: "Modified",
                  width: 130,
                  render: (f) => <span style={{ color: "var(--text-secondary)" }}>{formatRelative(f.modified)}</span>,
                },
                {
                  key: "actions",
                  header: "",
                  width: 110,
                  align: "right",
                  render: (f) => (
                    <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" onClick={() => selectFile(f)}>
                        Use
                      </Button>
                      <IconButton title={`Delete ${f.name}`} onClick={() => removeFile(f)}>
                        <Trash2 size={13} />
                      </IconButton>
                    </span>
                  ),
                },
              ]}
            />
          )}
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          {/* Load recipe */}
          <div className="lh-card p-4">
            <h2 className="mb-3 flex items-center gap-2 font-semibold" style={{ fontSize: 14 }}>
              <Import size={15} style={{ color: "var(--action-icon-default)" }} />
              Load into a table
            </h2>
            <div className="flex flex-col gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Source format">
                  <Select
                    value={format}
                    onChange={(v) => {
                      setFormat(v as Format);
                      setPreview(null);
                    }}
                    options={[
                      { value: "csv", label: "CSV / TSV" },
                      { value: "json", label: "JSON" },
                      { value: "parquet", label: "Parquet" },
                      { value: "orc", label: "ORC" },
                      { value: "text", label: "Text (one row per line)" },
                      { value: "table", label: "Another table (CTAS)" },
                    ]}
                  />
                </Field>
                <Field label="Mode">
                  <SegmentedControl
                    value={mode}
                    onChange={(v) => setMode(v as Mode)}
                    options={[
                      { value: "create", label: "Create", title: "Fail if the table exists" },
                      { value: "replace", label: "Replace", title: "Overwrite the table" },
                      { value: "append", label: "Append", title: "Insert into an existing table" },
                    ]}
                  />
                </Field>
              </div>
              <Field
                label={format === "table" ? "Source table" : "Source path"}
                hint={
                  format === "table"
                    ? "catalog.schema.table"
                    : "A file or directory as Spark sees it. Pick a landing-zone file above, or use any path under /data."
                }
              >
                <Input
                  value={source}
                  onChange={(e) => {
                    setSource(e.target.value);
                    setPreview(null);
                  }}
                  className="mono"
                />
              </Field>
              {format === "csv" && (
                <div className="flex flex-wrap items-end gap-4" style={{ fontSize: 13 }}>
                  <label className="inline-flex items-center gap-2">
                    <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} />
                    First row is a header
                  </label>
                  <label className="inline-flex items-center gap-2">
                    Delimiter
                    <Select
                      value={delimiter}
                      onChange={setDelimiter}
                      ariaLabel="Delimiter"
                      options={[
                        { value: ",", label: "Comma" },
                        { value: ";", label: "Semicolon" },
                        { value: "\t", label: "Tab" },
                        { value: "|", label: "Pipe" },
                      ]}
                    />
                  </label>
                </div>
              )}
              {format === "json" && (
                <label className="inline-flex items-center gap-2" style={{ fontSize: 13 }}>
                  <input type="checkbox" checked={multiLine} onChange={(e) => setMultiLine(e.target.checked)} />
                  Whole file is one JSON document or array (multiLine)
                </label>
              )}
              <Field label="Target table" hint="catalog.schema.table — stored as an external Delta table under /data/warehouse">
                <Input
                  value={target}
                  onChange={(e) => setTarget(e.target.value.trim())}
                  className="mono"
                  aria-invalid={!targetValid}
                />
              </Field>
              {!targetValid && (
                <span style={{ fontSize: 12, color: "var(--text-danger)" }}>
                  Use a three-part name with letters, digits and underscores, e.g. unity.bronze.orders.
                </span>
              )}
              {mode !== "append" && (
                <label className="inline-flex items-center gap-2" style={{ fontSize: 13 }}>
                  <input type="checkbox" checked={createSchema} onChange={(e) => setCreateSchema(e.target.checked)} />
                  Create the schema if it does not exist
                </label>
              )}
              <Field label="Generated statement">
                <Textarea value={sql} readOnly rows={10} className="mono" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  icon={<Play size={14} />}
                  onClick={runLoad}
                  loading={running}
                  disabled={!sql}
                >
                  Run now
                </Button>
                <Button icon={<Eye size={14} />} onClick={runPreview} loading={previewing} disabled={!sourceValid}>
                  Preview source
                </Button>
                <Button
                  icon={<Import size={14} />}
                  onClick={() => router.push(`/sql-editor?sql=${encodeURIComponent(sql)}`)}
                  disabled={!sql}
                >
                  Open in SQL editor
                </Button>
              </div>
              {outcome && (
                <div
                  className="rounded-md p-3"
                  style={{ border: "1px solid var(--border)", fontSize: 13 }}
                  role="status"
                >
                  {outcome.status === "FINISHED" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="success">Loaded</Badge>
                      <span>
                        {target} in {formatDuration(outcome.duration_ms)}.
                      </span>
                      <Button
                        size="sm"
                        onClick={() => router.push(`/catalog/${target.split(".").map(encodeURIComponent).join("/")}`)}
                      >
                        Open table
                      </Button>
                    </div>
                  ) : (
                    <ErrorBanner message={outcome.error ?? `Load ${outcome.status.toLowerCase()}`} />
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-4">
            <div className="lh-card p-4">
              <h2 className="mb-3 font-semibold" style={{ fontSize: 14 }}>
                Streaming source
              </h2>
              {kafka.loading && <Skeleton style={{ height: 60 }} />}
              {kafka.error && <ErrorBanner message={kafka.error} onRetry={kafka.reload} />}
              {kafka.data && (
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div style={{ fontSize: 13 }}>Apache Kafka</div>
                    <div className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      {kafka.data.bootstrap}
                    </div>
                  </div>
                  <Badge tone={kafka.data.reachable ? "success" : "danger"}>
                    {kafka.data.reachable ? "Reachable" : "Unreachable"}
                  </Badge>
                </div>
              )}
              <p className="mt-3" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Structured Streaming jobs run through Spark Connect. Write the readStream/writeStream in a Python
                notebook cell and drive it from a scheduled job.
              </p>
            </div>

            <div className="lh-card p-4">
              <h2 className="mb-3 font-semibold" style={{ fontSize: 14 }}>
                Storage
              </h2>
              {config.error && <ErrorBanner message={config.error} onRetry={config.reload} />}
              {config.data && (
                <dl className="grid gap-y-2">
                  {[
                    ["Object store", config.data.s3_endpoint],
                    ["Warehouse root", config.data.warehouse_root],
                    ["Landing zone (Spark)", landing.data?.spark_root ?? "—"],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt style={{ fontSize: 12, color: "var(--text-secondary)" }}>{label}</dt>
                      <dd className="mono truncate" style={{ fontSize: 12 }}>
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              <p className="mt-3" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Unity Catalog tables in this stack are created under <span className="mono">file:///data/warehouse</span>,
                a host directory mounted into every Spark container.
              </p>
            </div>
          </div>
        </div>

        {(preview || previewing) && (
          <div className="lh-card overflow-hidden">
            <div
              className="flex items-center justify-between px-4 py-2"
              style={{ borderBottom: "1px solid var(--border)", fontSize: 13 }}
            >
              <span className="font-semibold">Source preview</span>
              <span style={{ color: "var(--text-secondary)" }}>First 50 rows of {source}</span>
            </div>
            {previewing && <Skeleton style={{ height: 120, margin: 12 }} />}
            {preview && <ResultGrid result={preview} />}
          </div>
        )}
      </div>
    </div>
  );
}
