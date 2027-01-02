"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/components/ui";

const TABS = [
  { href: "/admin/vertrieb", label: "Pipeline" },
  { href: "/admin/vertrieb/kampagnen", label: "Kampagnen" },
  { href: "/admin/vertrieb/aktionscodes", label: "Aktionscodes" },
  { href: "/admin/vertrieb/import", label: "CSV-Import" },
  { href: "/admin/vertrieb/vorlagen", label: "Vorlagen" },
  { href: "/admin/vertrieb/datenschutzhinweis", label: "Datenschutzhinweis" },
  { href: "/admin/vertrieb/einstellungen", label: "Einstellungen & Sperrliste" },
];

export function VertriebTabs() {
  const path = usePathname();
  return (
    <nav aria-label="Vertrieb" className="mt-5 flex flex-wrap gap-2 border-b border-border pb-3">
      {TABS.map((t) => {
        const active = t.href === "/admin/vertrieb" ? path === t.href || /^\/admin\/vertrieb\/(neu|[0-9a-f-]{36})$/.test(path) : path.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cx("rounded-xl px-3 py-2 text-sm font-semibold", active ? "bg-primary-soft text-primary-soft-text" : "text-text hover:bg-surface-2")}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
