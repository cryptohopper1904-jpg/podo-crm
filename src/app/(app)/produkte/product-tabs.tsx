"use client";

import { Tabs } from "@/components/ui";
import { usePathname } from "next/navigation";

const TABS = [
  ["/produkte", "Katalog"],
  ["/produkte/bestand", "Bestand"],
  ["/produkte/wareneingang", "Wareneingang"],
  ["/produkte/nachbestellen", "Nachbestellen"],
  ["/produkte/lieferanten", "Lieferanten"],
] as const;

export function ProductTabs() {
  const path = usePathname();
  const active = (href: string) =>
    href === "/produkte" ? path === href || (/^\/produkte\/[^/]+$/.test(path) && !TABS.some(([h]) => h === path)) : path === href || path.startsWith(href + "/");
  return <Tabs label="Produkte" className="mb-6" items={TABS.map(([href, label]) => ({ href, label, active: active(href) }))} />;
}
