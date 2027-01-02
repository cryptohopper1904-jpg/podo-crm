"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/components/ui";

const TABS = [
  { href: "/admin", label: "Übersicht" },
  { href: "/admin/analytics", label: "Analytics" },
  { href: "/admin/praxis-neu", label: "Praxis anlegen" },
  { href: "/admin/benutzer", label: "Benutzer" },
  { href: "/admin/vertrieb", label: "Vertrieb" },
];

export function AdminTabs() {
  const path = usePathname();
  return (
    <nav aria-label="Admin-Bereiche" className="mx-auto mb-5 flex max-w-7xl flex-wrap gap-2 border-b border-border pb-3">
      {TABS.map((t) => {
        const active = t.href === "/admin" ? path === t.href : path.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cx("inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold", active ? "bg-primary-soft text-primary-soft-text" : "text-text hover:bg-surface-2")}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
