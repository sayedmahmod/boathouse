"use client";

import { ChevronDown, PanelLeft } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { CatalogTree } from "@/components/catalog/CatalogTree";

export default function CatalogLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [browsePath, setBrowsePath] = useState<string | null>(null);
  const browse = browsePath === pathname;

  return (
    <div className="flex min-h-full flex-col lg:h-full lg:min-h-0 lg:flex-row">
      <button type="button" className="flex min-h-9 items-center gap-2 border-b border-[var(--border)] px-4 text-sm lg:hidden"
        aria-expanded={browse} aria-controls="catalog-browse" onClick={() => setBrowsePath(browse ? null : pathname)}>
        <PanelLeft size={15} /> Browse catalog <ChevronDown size={14} />
      </button>
      <div id="catalog-browse" className={browse ? "flex h-[min(42dvh,22rem)] min-h-0 lg:h-auto lg:w-64 lg:shrink-0" : "hidden min-h-0 lg:flex lg:w-64 lg:shrink-0"}>
        <CatalogTree />
      </div>
      <div className="min-w-0 flex-1 lg:overflow-y-auto">{children}</div>
    </div>
  );
}
