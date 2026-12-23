"use client";

import { usePathname } from "next/navigation";
import { LinkButton } from "@/components/ui";

/** Seiten ohne Leiste: dort ist das Formular bzw. ein eigenes Angebot schon das Ziel */
const HIDDEN = ["/kontakt", "/aktion"];

/**
 * Smartphone: Testknopf fest am unteren Rand. Wird auf dem Server gerendert, funktioniert also ohne JavaScript.
 * Der Platzhalter hält das Seitenende frei; damit der Fokus nie hinter der Leiste liegt, setzt globals.css
 * `scroll-padding-bottom`, solange die Leiste (data-trial-bar) auf der Seite steht.
 */
export function MobileTrialBar({ href, label }: { href: string; label: string }) {
  const path = usePathname();
  if (HIDDEN.some((p) => path === p || path.startsWith(`${p}/`))) return null;
  return (
    <>
      <div aria-hidden className="h-[calc(4.5rem+env(safe-area-inset-bottom))] bg-surface sm:hidden" />
      <div data-trial-bar className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-bg px-4 pb-[calc(0.625rem+env(safe-area-inset-bottom))] pt-2.5 sm:hidden">
        <LinkButton href={href} variant="accent" className="h-12 w-full text-base">{label}</LinkButton>
      </div>
    </>
  );
}
