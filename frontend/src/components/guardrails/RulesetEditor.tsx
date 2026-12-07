"use client";

/** Ruleset editor: typed rule forms, a raw JSON view and a live test against the draft. */
import { ChevronDown, ChevronRight, Copy, FlaskConical, Plus, Trash2 } from "lucide-react";
import React, { useEffect, useState } from "react";

import {
  Badge, Button, Dropdown, Field, IconButton, Input, Modal, SegmentedControl, Select, Spinner, Switch, Textarea, useToast,
} from "@/components/ui";
import { api } from "@/lib/api";
import { RULE_KIND_LABEL, newRule } from "@/lib/guardrails";
import type {
  EvaluationResult, GuardrailCatalog, GuardrailRule, GuardrailRuleset, GuardrailRulesetInput, GuardrailStage, RuleKind,
} from "@/lib/guardrails";

import { DecisionBadge, FindingList, HighlightedText, LinesInput, ToggleChips } from "./shared";

const STAGES = [{ value: "input", label: "Input" }, { value: "output", label: "Output" }];
const LANGUAGES = ["text", "sql", "python", "markdown"];
const SEVERITIES = ["low", "medium", "high", "critical"].map((value) => ({ value, label: value }));

const list = (rule: GuardrailRule, key: string) => (rule[key] as string[] | undefined) ?? [];
const num = (rule: GuardrailRule, key: string) => Number(rule[key] ?? 0);
const bool = (rule: GuardrailRule, key: string) => Boolean(rule[key]);

export function RulesetEditor({
  ruleset,
  catalog,
  onClose,
  onSaved,
}: {
  ruleset: GuardrailRuleset | GuardrailRulesetInput | null;
  catalog: GuardrailCatalog;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const existing = ruleset && "id" in ruleset ? ruleset : null;
  const [draft, setDraft] = useState<GuardrailRulesetInput>(() => ({
    name: ruleset?.name ?? "",
    description: ruleset?.description ?? "",
    enabled: ruleset?.enabled ?? true,
    is_global: ruleset?.is_global ?? false,
    priority: ruleset?.priority ?? 100,
    rules: structuredClone(ruleset?.rules ?? []),
  }));
  const [view, setView] = useState<"form" | "json">("form");
  const [json, setJson] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(draft.rules[0]?.id ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setRule = (index: number, rule: GuardrailRule) =>
    setDraft((d) => ({ ...d, rules: d.rules.map((r, i) => (i === index ? rule : r)) }));
  const kindInfo = (kind: string) => catalog.kinds.find((k) => k.kind === kind);

  const switchView = (next: string) => {
    if (next === "json") {
      setJson(JSON.stringify(draft, null, 2));
      setJsonError(null);
    } else {
      try {
        setDraft(JSON.parse(json));
      } catch (err) {
        setJsonError(err instanceof Error ? err.message : "Invalid JSON");
        return;
      }
    }
    setView(next as "form" | "json");
  };

  const current = (): GuardrailRulesetInput | null => {
    if (view === "form") return draft;
    try {
      return JSON.parse(json);
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : "Invalid JSON");
      return null;
    }
  };

  const save = async () => {
    const body = current();
    if (!body) return;
    setSaving(true);
    setError(null);
    try {
      if (existing) await api.guardrails.saveRuleset(existing.id, body);
      else await api.guardrails.createRuleset(body);
      toast(existing ? "Ruleset saved" : "Ruleset created", "success");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={existing ? `Edit ${existing.name}` : "New ruleset"}
      width={1080}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} disabled={!draft.name.trim() && view === "form"} onClick={save}>
            {existing ? "Save ruleset" : "Create ruleset"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center gap-2">
            <SegmentedControl
              size="sm"
              value={view}
              onChange={switchView}
              options={[{ value: "form", label: "Rules" }, { value: "json", label: "JSON" }]}
            />
            {view === "form" && (
              <Button
                size="sm"
                icon={<Copy size={13} />}
                className="ml-auto"
                onClick={() => {
                  void navigator.clipboard?.writeText(JSON.stringify(draft, null, 2));
                  toast("Ruleset JSON copied", "success");
                }}
              >
                Copy JSON
              </Button>
            )}
          </div>

          {view === "json" ? (
            <>
              <Textarea
                className="mono"
                rows={24}
                value={json}
                onChange={(e) => setJson(e.target.value)}
                style={{ fontSize: 12, lineHeight: "18px" }}
                aria-label="Ruleset JSON"
              />
              {jsonError && <div style={{ fontSize: 12, color: "var(--text-danger)" }}>{jsonError}</div>}
            </>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
                <Field label="Name" required>
                  <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={100} />
                </Field>
                <Field label="Priority" hint="Lower runs first">
                  <Input
                    type="number"
                    min={0}
                    max={1000}
                    value={draft.priority}
                    onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
                  />
                </Field>
              </div>
              <Field label="Description">
                <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </Field>
              <div className="flex flex-wrap items-center gap-5" style={{ fontSize: 13 }}>
                <span className="flex items-center gap-2">
                  <Switch label="Enabled" checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} />
                  Enabled
                </span>
                <span className="flex items-center gap-2">
                  <Switch label="Global" checked={draft.is_global} onChange={(is_global) => setDraft({ ...draft, is_global })} />
                  Applies to every AI request
                </span>
              </div>

              <div className="mt-1 flex items-center justify-between">
                <h3 className="font-semibold" style={{ fontSize: 13 }}>
                  Rules <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>({draft.rules.length})</span>
                </h3>
                <Dropdown
                  trigger={<Button size="sm" icon={<Plus size={13} />}>Add rule</Button>}
                  items={catalog.kinds.map((kind) => ({
                    label: RULE_KIND_LABEL[kind.kind],
                    hint: kind.redactable ? "can redact" : undefined,
                    onClick: () => {
                      const rule = newRule(kind.kind);
                      setDraft((d) => ({ ...d, rules: [...d.rules, rule] }));
                      setOpen(rule.id);
                    },
                  }))}
                />
              </div>
              {draft.rules.length === 0 && (
                <div className="rounded-[4px] p-4 text-center" style={{ fontSize: 13, color: "var(--text-secondary)", border: "1px dashed var(--border-strong)" }}>
                  No rules yet. Add a rule to check AI input or output.
                </div>
              )}
              <div className="flex flex-col gap-2">
                {draft.rules.map((rule, index) => (
                  <RuleCard
                    key={rule.id + index}
                    rule={rule}
                    expanded={open === rule.id}
                    onToggle={() => setOpen(open === rule.id ? null : rule.id)}
                    onChange={(next) => setRule(index, next)}
                    onRemove={() => setDraft((d) => ({ ...d, rules: d.rules.filter((_, i) => i !== index) }))}
                    redactable={!!kindInfo(rule.kind)?.redactable}
                    catalog={catalog}
                  />
                ))}
              </div>
            </>
          )}
          {error && <div style={{ fontSize: 12, color: "var(--text-danger)", whiteSpace: "pre-wrap" }}>{error}</div>}
        </div>
        <DraftTester rules={view === "form" ? draft.rules : null} />
      </div>
    </Modal>
  );
}

function RuleCard({
  rule,
  expanded,
  onToggle,
  onChange,
  onRemove,
  redactable,
  catalog,
}: {
  rule: GuardrailRule;
  expanded: boolean;
  onToggle: () => void;
  onChange: (rule: GuardrailRule) => void;
  onRemove: () => void;
  redactable: boolean;
  catalog: GuardrailCatalog;
}) {
  const set = (patch: Record<string, unknown>) => onChange({ ...rule, ...patch });
  const actions = ["block", ...(redactable ? ["redact"] : []), "warn", "log"].map((value) => ({ value, label: value }));
  return (
    <div className="rounded-[4px]" style={{ border: "1px solid var(--border)", opacity: rule.enabled ? 1 : 0.7 }}>
      <div className="flex items-center gap-2 px-2.5 py-2">
        <IconButton title={expanded ? "Collapse rule" : "Expand rule"} onClick={onToggle}>
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </IconButton>
        <button type="button" onClick={onToggle} className="min-w-0 flex-1 truncate text-left font-medium" style={{ fontSize: 13 }}>
          {rule.name || "Untitled rule"}
        </button>
        <Badge>{RULE_KIND_LABEL[rule.kind]}</Badge>
        <Badge tone={rule.action === "block" ? "danger" : rule.action === "redact" ? "info" : rule.action === "warn" ? "warning" : "neutral"}>
          {rule.action}
        </Badge>
        <span className="hidden sm:inline" style={{ fontSize: 11, color: "var(--text-secondary)" }}>{rule.stages.join(" + ")}</span>
        <Switch label={`Enable ${rule.name}`} checked={rule.enabled} onChange={(enabled) => set({ enabled })} />
        <IconButton title={`Remove ${rule.name}`} onClick={onRemove}>
          <Trash2 size={14} />
        </IconButton>
      </div>
      {expanded && (
        <div className="grid gap-3 px-3 pb-3 pt-1" style={{ borderTop: "1px solid var(--border)" }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name">
              <Input value={rule.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} />
            </Field>
            <Field label="Message shown when the rule fires">
              <Input value={rule.message ?? ""} onChange={(e) => set({ message: e.target.value })} maxLength={500} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Action">
              <Select value={rule.action} onChange={(action) => set({ action })} options={actions} ariaLabel="Action" />
            </Field>
            <Field label="Severity">
              <Select value={rule.severity} onChange={(severity) => set({ severity })} options={SEVERITIES} ariaLabel="Severity" />
            </Field>
            <Field label="Stages">
              <ToggleChips label="Stages" options={STAGES} value={rule.stages} onChange={(stages) => set({ stages: stages as GuardrailStage[] })} />
            </Field>
          </div>
          <Field label="Languages" hint="None selected: every language. Instructions and table names count as text.">
            <ToggleChips label="Languages" options={LANGUAGES.map((value) => ({ value }))} value={rule.languages} onChange={(languages) => set({ languages })} />
          </Field>
          <KindFields rule={rule} set={set} catalog={catalog} />
        </div>
      )}
    </div>
  );
}

function KindFields({ rule, set, catalog }: { rule: GuardrailRule; set: (patch: Record<string, unknown>) => void; catalog: GuardrailCatalog }) {
  const check = (key: string, label: string) => (
    <span className="flex items-center gap-2" style={{ fontSize: 13 }}>
      <Switch label={label} checked={bool(rule, key)} onChange={(value) => set({ [key]: value })} />
      {label}
    </span>
  );
  const numberField = (key: string, label: string, hint?: string, step = 1) => (
    <Field label={label} hint={hint}>
      <Input type="number" step={step} value={num(rule, key)} onChange={(e) => set({ [key]: Number(e.target.value) })} />
    </Field>
  );
  switch (rule.kind as RuleKind) {
    case "pattern":
      return (
        <>
          <Field label="Regular expressions" hint="One per line. Python syntax. Nested quantifiers such as (a+)+ are rejected.">
            <LinesInput mono value={list(rule, "patterns")} onChange={(patterns) => set({ patterns })} />
          </Field>
          <div className="flex flex-wrap items-end gap-5">
            <Field label="Mode" className="w-40">
              <Select value={String(rule.mode)} onChange={(mode) => set({ mode })} ariaLabel="Mode"
                options={[{ value: "deny", label: "Must not match" }, { value: "require", label: "Must match" }]} />
            </Field>
            <Field label="Label" className="w-40">
              <Input value={String(rule.label ?? "")} onChange={(e) => set({ label: e.target.value })} maxLength={40} />
            </Field>
            {check("case_sensitive", "Case sensitive")}
          </div>
        </>
      );
    case "keywords":
      return (
        <>
          <Field label="Words and phrases" hint="One per line.">
            <LinesInput value={list(rule, "words")} onChange={(words) => set({ words })} />
          </Field>
          <div className="flex flex-wrap items-end gap-5">
            <Field label="Label" className="w-40">
              <Input value={String(rule.label ?? "")} onChange={(e) => set({ label: e.target.value })} maxLength={40} />
            </Field>
            {check("whole_word", "Whole words only")}
            {check("case_sensitive", "Case sensitive")}
          </div>
        </>
      );
    case "sensitive_data":
      return (
        <>
          <Field label="Detect">
            <ToggleChips
              label="Categories"
              options={catalog.sensitive_categories.map((value) => ({ value, label: value.replaceAll("_", " ") }))}
              value={list(rule, "categories")}
              onChange={(categories) => set({ categories })}
            />
          </Field>
          <Field label="Allowed values" hint="Exact values that never count, one per line. For example a shared support address.">
            <LinesInput value={list(rule, "allow_values")} onChange={(allow_values) => set({ allow_values })} rows={2} />
          </Field>
        </>
      );
    case "prompt_injection":
      return (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {numberField("threshold", "Threshold", "0.05 to 1. Each signal raises the score.", 0.05)}
          </div>
          <Field label="Extra phrases" hint="Each adds a strong signal. One per line.">
            <LinesInput value={list(rule, "extra_phrases")} onChange={(extra_phrases) => set({ extra_phrases })} rows={2} />
          </Field>
        </>
      );
    case "length":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          {numberField("min_chars", "Minimum characters")}
          {numberField("max_chars", "Maximum characters")}
          {numberField("max_lines", "Maximum lines", "0: no limit")}
        </div>
      );
    case "sql_policy":
      return (
        <>
          <Field label="Statements that are not allowed">
            <ToggleChips
              label="Statements"
              options={catalog.sql_statements.map((value) => ({ value, label: value.replace("_", " ") }))}
              value={list(rule, "deny_statements")}
              onChange={(deny_statements) => set({ deny_statements })}
            />
          </Field>
          <Field label="Allowed catalogs" hint="Applies to catalog.schema.table names. Empty: every catalog.">
            <LinesInput value={list(rule, "allowed_catalogs")} onChange={(allowed_catalogs) => set({ allowed_catalogs })} rows={2} />
          </Field>
          <div className="flex flex-wrap items-end gap-5">
            <div className="w-44">{numberField("max_statements", "Maximum statements", "0: no limit")}</div>
            {check("deny_table_wildcards", "Reject catalog.schema.* as a table")}
          </div>
        </>
      );
    case "python_policy":
      return (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Modules that may not be imported" hint="One per line. os also covers os.path.">
              <LinesInput mono value={list(rule, "deny_imports")} onChange={(deny_imports) => set({ deny_imports })} />
            </Field>
            <Field label="Calls that are not allowed" hint="One per line. subprocess.* covers a module.">
              <LinesInput mono value={list(rule, "deny_calls")} onChange={(deny_calls) => set({ deny_calls })} />
            </Field>
          </div>
          <Field label="SQL statements not allowed inside sql(...) and spark.sql(...)">
            <ToggleChips
              label="Embedded SQL statements"
              options={catalog.sql_statements.map((value) => ({ value, label: value.replace("_", " ") }))}
              value={list(rule, "deny_sql_statements")}
              onChange={(deny_sql_statements) => set({ deny_sql_statements })}
            />
          </Field>
          {check("block_unparseable", "Fire when the code does not parse")}
        </>
      );
    case "json_schema":
      return <JsonSchemaField value={rule.json_schema} onChange={(json_schema) => set({ json_schema })} />;
    default:
      return null;
  }
}

function JsonSchemaField({ value, onChange }: { value: unknown; onChange: (value: unknown) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? {}, null, 2));
  const [error, setError] = useState<string | null>(null);
  return (
    <Field label="JSON schema" hint="Supported: type, properties, required, items, enum, min/max, pattern, additionalProperties.">
      <Textarea
        className="mono"
        rows={8}
        value={text}
        style={{ fontSize: 12, lineHeight: "18px" }}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setError(null);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Invalid JSON");
          }
        }}
      />
      {error && <span style={{ fontSize: 12, color: "var(--text-danger)" }}>{error}</span>}
    </Field>
  );
}

/** Runs the unsaved rules against sample text. Nothing reaches a model. */
function DraftTester({ rules }: { rules: GuardrailRule[] | null }) {
  const [text, setText] = useState("");
  const [stage, setStage] = useState<GuardrailStage>("input");
  const [language, setLanguage] = useState("text");
  const [result, setResult] = useState<EvaluationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(rules);

  useEffect(() => {
    if (!text.trim() || !rules) return;
    const timer = setTimeout(() => {
      setBusy(true);
      api.guardrails
        .evaluate({ text, stage, language, scope: "draft", rules: rules.filter((r) => r.enabled) })
        .then((value) => {
          setResult(value);
          setError(null);
        })
        .catch((err) => setError(err instanceof Error ? err.message : "Test failed"))
        .finally(() => setBusy(false));
    }, 350);
    return () => clearTimeout(timer);
  }, [text, stage, language, key, rules]);

  return (
    <aside className="flex flex-col gap-2 rounded-[4px] p-3" style={{ background: "var(--bg-secondary)", border: "1px solid var(--border)" }}>
      <div className="flex items-center gap-1.5 font-semibold" style={{ fontSize: 13 }}>
        <FlaskConical size={14} /> Test these rules
        {busy && <Spinner size={12} className="ml-auto" />}
      </div>
      <p style={{ fontSize: 12, color: "var(--text-secondary)" }}>Runs the unsaved rules on sample text. Nothing is sent to a model.</p>
      <div className="flex gap-2">
        <SegmentedControl size="sm" value={stage} onChange={(v) => setStage(v as GuardrailStage)} options={STAGES} />
        <Select className="flex-1" value={language} onChange={setLanguage} options={LANGUAGES.map((value) => ({ value, label: value }))} ariaLabel="Language" />
      </div>
      <Textarea
        rows={7}
        className="mono"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Paste a prompt, a cell or a model answer"
        style={{ fontSize: 12, lineHeight: "18px" }}
      />
      {!rules && <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Switch back to Rules to test.</div>}
      {error && <div style={{ fontSize: 12, color: "var(--text-danger)" }}>{error}</div>}
      {result && text.trim() && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2" style={{ fontSize: 12 }}>
            <DecisionBadge decision={result.decision} />
            <span style={{ color: "var(--text-secondary)" }}>
              {result.findings.length} finding{result.findings.length === 1 ? "" : "s"} · {result.duration_ms} ms
            </span>
          </div>
          <HighlightedText text={text} findings={result.findings} />
          <FindingList findings={result.findings} />
          {result.text !== text && (
            <>
              <div className="font-medium" style={{ fontSize: 12 }}>Sent to the model</div>
              <HighlightedText text={result.text} findings={[]} />
            </>
          )}
        </div>
      )}
    </aside>
  );
}
