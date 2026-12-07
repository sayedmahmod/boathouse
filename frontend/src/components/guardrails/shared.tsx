"use client";

/** Small building blocks shared by the guardrail editors and the playground. */
import React from "react";

import { Badge } from "@/components/ui";
import { DECISION_TONE } from "@/lib/guardrails";
import type { GuardrailDecision, GuardrailFinding } from "@/lib/guardrails";

/** Toggle buttons for a multi-select over a short list of values. */
export function ToggleChips({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: string; label?: string }[];
  value: string[];
  onChange: (next: string[]) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((option) => {
        const on = value.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== option.value) : [...value, option.value])}
            className="rounded-[4px] px-2 py-0.5"
            style={{
              fontSize: 12,
              border: `1px solid ${on ? "var(--action-primary-bg)" : "var(--border-strong)"}`,
              background: on ? "var(--bg-info)" : "var(--bg-primary)",
              color: on ? "var(--text-primary)" : "var(--text-secondary)",
              fontWeight: on ? 600 : 400,
            }}
          >
            {option.label ?? option.value}
          </button>
        );
      })}
    </div>
  );
}

/** One value per line, for lists of patterns, words and names. */
export function LinesInput({
  value,
  onChange,
  placeholder,
  rows = 3,
  mono,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  rows?: number;
  mono?: boolean;
}) {
  return (
    <textarea
      value={value.join("\n")}
      onChange={(e) => onChange(e.target.value.split("\n"))}
      onBlur={() => onChange(value.map((v) => v.trim()).filter(Boolean))}
      rows={rows}
      placeholder={placeholder}
      className={"w-full resize-y rounded-[4px] px-2 py-1.5 outline-none" + (mono ? " mono" : "")}
      style={{
        background: "var(--bg-primary)",
        color: "var(--text-primary)",
        border: "1px solid var(--action-default-border)",
        fontSize: 12,
      }}
    />
  );
}

export function DecisionBadge({ decision, enforced = true }: { decision: GuardrailDecision; enforced?: boolean }) {
  const label = decision === "allow" ? "Allowed" : decision === "block" ? (enforced ? "Blocked" : "Would block") : decision;
  return (
    <Badge tone={enforced ? DECISION_TONE[decision] : "neutral"} className="capitalize">
      {label}
    </Badge>
  );
}

/** Text with the spans of findings marked. The text itself never leaves the browser. */
export function HighlightedText({ text, findings }: { text: string; findings: GuardrailFinding[] }) {
  const spans = findings
    .filter((f) => f.start !== null && f.end !== null && f.end! > f.start!)
    .map((f) => ({ start: f.start!, end: f.end!, finding: f }))
    .sort((a, b) => a.start - b.start);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  spans.forEach((span, index) => {
    if (span.start < cursor) return;
    parts.push(text.slice(cursor, span.start));
    const tone = span.finding.action === "block" ? "danger" : span.finding.action === "redact" ? "info" : "warning";
    parts.push(
      <mark
        key={index}
        title={`${span.finding.rule_name}: ${span.finding.message}`}
        style={{
          background: `var(--bg-${tone})`,
          color: "var(--text-primary)",
          borderBottom: `2px solid var(--${tone === "info" ? "link" : `text-${tone}`})`,
          borderRadius: 2,
        }}
      >
        {text.slice(span.start, span.end)}
      </mark>,
    );
    cursor = span.end;
  });
  parts.push(text.slice(cursor));
  return (
    <pre
      className="mono m-0 overflow-auto whitespace-pre-wrap break-words rounded-[4px] p-2.5"
      style={{ fontSize: 12, border: "1px solid var(--border)", background: "var(--bg-secondary)", maxHeight: 320, minHeight: 60 }}
    >
      {parts}
    </pre>
  );
}

export function FindingList({ findings, empty = "No rule matched." }: { findings: GuardrailFinding[]; empty?: string }) {
  if (!findings.length) return <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{empty}</div>;
  return (
    <ul className="flex flex-col gap-1.5">
      {findings.map((f, index) => (
        <li key={index} className="flex flex-wrap items-center gap-1.5" style={{ fontSize: 12 }}>
          <Badge tone={f.action === "block" ? "danger" : f.action === "redact" ? "info" : f.action === "warn" ? "warning" : "neutral"}>
            {f.action}
          </Badge>
          <span className="font-medium">{f.rule_name}</span>
          <span style={{ color: "var(--text-secondary)" }}>
            {f.ruleset_name} · {f.label}
            {f.field && f.field !== "text" ? ` · ${f.field}` : ""}
          </span>
          <span className="basis-full pl-1" style={{ color: "var(--text-secondary)" }}>
            {f.message}
          </span>
        </li>
      ))}
    </ul>
  );
}
