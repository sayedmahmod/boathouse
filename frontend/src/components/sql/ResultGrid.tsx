"use client";

import { ArrowDown, ArrowUp, Calendar, Download, Search, X } from "lucide-react";
import React, { useMemo, useState } from "react";

import { api } from "@/lib/api";
import { formatCell, formatDuration, formatNumber, isNumeric, isNumericType } from "@/lib/format";
import type { QueryResult } from "@/lib/types";
import { EmptyState, IconButton } from "../ui";

/** Small glyph before a column name: 1²3 numbers, ABC text, calendar dates, T/F booleans. */
function TypeGlyph({ type }: { type: string }) {
  const t = type.toLowerCase();
  const style: React.CSSProperties = { fontSize: 9, fontWeight: 600, color: "var(--text-secondary)", letterSpacing: -0.3 };
  if (/date|timestamp/.test(t)) return <Calendar size={11} style={{ color: "var(--text-secondary)" }} />;
  if (isNumericType(t))
    return (
      <span style={style}>
        1<sup>2</sup>3
      </span>
    );
  if (t.startsWith("bool")) return <span style={style}>T/F</span>;
  if (/^(string|varchar|char)/.test(t))
    return (
      <span style={style}>
        A<sup>B</sup>
        <sub>C</sub>
      </span>
    );
  return <span style={style}>{"{ }"}</span>;
}

function refreshedAt(result: QueryResult): string {
  const at = result.ended_at ? new Date(result.ended_at) : new Date();
  return at.toLocaleString(undefined, { month: "numeric", day: "numeric", year: "2-digit", hour: "numeric", minute: "2-digit" });
}

/** CSV of the rows in memory, for results that have no stored query to export. */
function downloadLocalCsv(result: QueryResult) {
  const esc = (v: unknown) => {
    const t = v === null || v === undefined ? "" : formatCell(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [result.columns.map((c) => esc(c.name)).join(","), ...result.rows.map((r) => r.map(esc).join(","))];
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "result.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function ResultGrid({ result, localExport }: { result: QueryResult; localExport?: boolean }) {
  const download = () => (localExport || !result.id ? downloadLocalCsv(result) : window.open(api.sql.exportUrl(result.id), "_blank"));
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [filter, setFilter] = useState("");
  const [searching, setSearching] = useState(false);

  const rows = useMemo(() => {
    let out = result.rows;
    if (filter.trim()) {
      const needle = filter.toLowerCase();
      out = out.filter((row) => row.some((cell) => formatCell(cell).toLowerCase().includes(needle)));
    }
    if (sortCol !== null) {
      out = [...out].sort((a, b) => {
        const av = a[sortCol];
        const bv = b[sortCol];
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        let cmp: number;
        if (isNumeric(av) && isNumeric(bv)) cmp = (av as number) - (bv as number);
        else cmp = formatCell(av).localeCompare(formatCell(bv));
        return sortDir === "asc" ? cmp : -cmp;
      });
    }
    return out;
  }, [result.rows, sortCol, sortDir, filter]);

  const toggleSort = (index: number) => {
    if (sortCol === index) {
      if (sortDir === "asc") setSortDir("desc");
      else {
        setSortCol(null);
        setSortDir("asc");
      }
    } else {
      setSortCol(index);
      setSortDir("asc");
    }
  };

  if (result.status === "FAILED") {
    return (
      <div className="p-4">
        <div
          className="rounded-[4px] p-3"
          style={{ background: "var(--bg-danger)", border: "1px solid var(--border-danger)" }}
        >
          <div className="mb-1 font-medium" style={{ fontSize: 13, color: "var(--text-danger)" }}>
            Query failed
          </div>
          <pre
            className="mono overflow-x-auto whitespace-pre-wrap"
            style={{ fontSize: 12, color: "var(--text-primary)", margin: 0 }}
          >
            {result.error}
          </pre>
        </div>
      </div>
    );
  }

  if (result.status === "CANCELED") {
    return <EmptyState title="Query cancelled" description="The statement was interrupted before it finished." />;
  }

  if (result.columns.length === 0) {
    return (
      <EmptyState
        title="Statement completed"
        description={`${result.statement_type ?? "The statement"} ran successfully and returned no result set.${
          result.duration_ms ? ` Took ${formatDuration(result.duration_ms)}.` : ""
        }`}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3" style={{ borderBottom: "1px solid var(--border)", height: 36 }}>
        <span
          className="flex h-full items-center px-1 font-semibold"
          style={{ fontSize: 13, borderBottom: "2px solid var(--action-primary-bg)", marginBottom: -1 }}
        >
          Table
        </span>
        <span className="ml-auto flex items-center gap-1">
          {searching && (
            <input
              autoFocus
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Search results"
              className="h-7 w-52 rounded-[4px] px-2 outline-none"
              style={{ fontSize: 12, background: "var(--bg-primary)", border: "1px solid var(--border-strong)", color: "var(--text-primary)" }}
            />
          )}
          <IconButton
            title={searching ? "Close search" : "Search results"}
            onClick={() => {
              if (searching) setFilter("");
              setSearching(!searching);
            }}
          >
            {searching ? <X size={14} /> : <Search size={14} />}
          </IconButton>
          <IconButton title="Download CSV" onClick={download}>
            <Download size={14} />
          </IconButton>
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse" style={{ fontSize: 12 }}>
          <thead className="sticky top-0 z-10">
            <tr style={{ background: "var(--table-header-bg)" }}>
              <th
                className="px-2 py-1.5 text-right font-medium"
                style={{
                  color: "var(--text-secondary)",
                  borderBottom: "1px solid var(--border)",
                  borderRight: "1px solid var(--border)",
                  width: 48,
                  position: "sticky",
                  left: 0,
                  background: "var(--table-header-bg)",
                }}
              >
                #
              </th>
              {result.columns.map((col, i) => (
                <th
                  key={`${col.name}-${i}`}
                  onClick={() => toggleSort(i)}
                  className="cursor-pointer select-none px-2 py-1.5 text-left font-medium"
                  style={{
                    color: "var(--text-secondary)",
                    borderBottom: "1px solid var(--border)",
                    whiteSpace: "nowrap",
                  }}
                  title={`${col.name} — ${col.type}`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <TypeGlyph type={col.type} />
                    <span style={{ color: "var(--text-primary)" }}>{col.name}</span>
                    {sortCol === i && (sortDir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr
                key={ri}
                style={{ borderBottom: "1px solid var(--border)" }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--table-row-hover)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "transparent";
                }}
              >
                <td
                  className="mono px-2 py-1 text-right"
                  style={{
                    color: "var(--text-secondary)",
                    borderRight: "1px solid var(--border)",
                    position: "sticky",
                    left: 0,
                    background: "var(--bg-primary)",
                  }}
                >
                  {ri + 1}
                </td>
                {row.map((cell, ci) => (
                  <td
                    key={ci}
                    className="mono px-2 py-1"
                    style={{
                      color: cell === null ? "var(--text-secondary)" : "var(--text-primary)",
                      fontStyle: cell === null ? "italic" : "normal",
                      whiteSpace: "nowrap",
                      maxWidth: 420,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      textAlign: isNumeric(cell) ? "right" : "left",
                    }}
                    title={formatCell(cell)}
                  >
                    {formatCell(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="px-4 py-8 text-center" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            No rows match “{filter}”.
          </div>
        )}
      </div>

      <div
        className="flex shrink-0 flex-wrap items-center gap-4 px-3"
        style={{ borderTop: "1px solid var(--border)", height: 32, fontSize: 12, color: "var(--text-secondary)" }}
      >
        <IconButton title="Download CSV" onClick={download}>
          <Download size={13} />
        </IconButton>
        <span>
          {formatNumber(result.row_count)} {result.row_count === 1 ? "row" : "rows"}
          {result.truncated && " (truncated)"}
          {filter && ` · ${formatNumber(rows.length)} shown`}
        </span>
        {result.duration_ms !== undefined && <span>{formatDuration(result.duration_ms)} runtime</span>}
        <span className="ml-auto">Refreshed at {refreshedAt(result)}</span>
      </div>
    </div>
  );
}
