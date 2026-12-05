"use client";

import { PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { matchesItem, NAV } from "./nav";
import { useWorkspaceSession } from "./WorkspaceSession";
import { BrandMark } from "./BrandMark";

export function WorkspaceNavigation({ collapsed, mobileOpen, onToggle, onClose }: {
  collapsed: boolean;
  mobileOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const pathname = usePathname();
  const { canManage } = useWorkspaceSession();
  const sections = canManage ? NAV : [{ label: "Workspace", items: NAV[0].items.filter(({ href }) => href === "/catalog") }];

  return (
    <nav id="workspace-navigation" aria-label="Workspace navigation" className="workspace-sidebar"
      data-collapsed={collapsed} data-mobile-open={mobileOpen}>
      <div className="workspace-sidebar-header">
        <Link href={canManage ? "/" : "/catalog"} className="workspace-wordmark" aria-label="Boathouse home" onClick={onClose}>
          <span className="workspace-mark" aria-hidden="true"><BrandMark /></span>
          <span>Boathouse</span>
        </Link>
        <button type="button" className="workspace-mobile-close" aria-label="Close navigation" onClick={onClose}><X size={17} /></button>
      </div>
      <div className="workspace-sidebar-links">
        {sections.map((section) => (
          <section key={section.label} aria-label={section.label} className="workspace-sidebar-group">
            <h2>{section.label}</h2>
            {section.items.map((item) => {
              const Icon = item.icon;
              return (
                <Link key={item.href} href={item.href} aria-label={item.label} title={item.label}
                  aria-current={matchesItem(item, pathname) ? "page" : undefined} onClick={onClose}>
                  <Icon size={16} aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </section>
        ))}
      </div>
      <button type="button" className="workspace-sidebar-toggle" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-controls="workspace-navigation" aria-expanded={!collapsed} onClick={onToggle}>
        {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        <span>Collapse sidebar</span>
      </button>
    </nav>
  );
}
