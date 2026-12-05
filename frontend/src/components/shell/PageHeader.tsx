"use client";

import { ChevronRight, Copy } from "lucide-react";
import Link from "next/link";
import React from "react";

import { useToast } from "@/components/ui";

/** Standard page chrome: breadcrumb, title, description and page actions. */
export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
  icon,
  objectIcon,
  copyText,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  breadcrumbs?: { label: string; href?: string }[];
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  /** Large title next to the object's icon in a tile. */
  objectIcon?: React.ReactNode;
  /** Adds a copy button after the title (e.g. an object's full name). */
  copyText?: string;
}) {
  const toast = useToast();
  return (
    <div className="px-6 pb-4 pt-5">
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mb-1.5 flex flex-wrap items-center gap-1" style={{ fontSize: 12 }}>
          {breadcrumbs.map((crumb, i) => (
            <React.Fragment key={`${crumb.label}-${i}`}>
              {i > 0 && <ChevronRight size={12} aria-hidden style={{ color: "var(--text-secondary)" }} />}
              {crumb.href ? (
                <Link href={crumb.href} style={{ color: "var(--link)" }}>
                  {crumb.label}
                </Link>
              ) : (
                <span style={{ color: "var(--text-secondary)" }}>{crumb.label}</span>
              )}
            </React.Fragment>
          ))}
          {/* A trail that ends on a parent link gets a trailing chevron. */}
          {breadcrumbs[breadcrumbs.length - 1].href && (
            <ChevronRight size={12} aria-hidden style={{ color: "var(--text-secondary)" }} />
          )}
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 font-semibold" style={{ fontSize: objectIcon ? 24 : 20, lineHeight: objectIcon ? "36px" : "28px" }}>
            {objectIcon && (
              <span
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[6px]"
                style={{ background: "var(--bg-secondary)", border: "1px solid var(--border)", color: "var(--text-secondary)" }}
              >
                {objectIcon}
              </span>
            )}
            {icon}
            <span className="truncate">{title}</span>
            {copyText && (
              <button
                className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] hover:bg-[var(--table-row-hover)]"
                style={{ color: "var(--text-secondary)" }}
                title={`Copy ${copyText}`}
                aria-label="Copy full name"
                onClick={() =>
                  navigator.clipboard?.writeText(copyText).then(
                    () => toast(`Copied ${copyText}`, "success"),
                    () => toast(copyText, "info"),
                  )
                }
              >
                <Copy size={15} />
              </button>
            )}
          </h1>
          {description && (
            <p className="mt-0.5" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              {description}
            </p>
          )}
        </div>
        {actions && <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
