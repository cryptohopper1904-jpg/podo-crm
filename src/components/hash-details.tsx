"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { revealMessage } from "./form-error";

/** Etwas im Abschnitt verlangt Aufmerksamkeit: Fehlermeldung oder als ungültig markiertes Feld */
const ATTENTION = '[role="alert"], [aria-invalid="true"]';

/**
 * Eingeklappter Abschnitt (`<details>`). Öffnet sich von selbst, wenn
 * - die Adresse oder ein angeklickter Link auf ihn bzw. ein Element darin zeigt (z. B. /einstellungen/praxis#mahnwesen),
 * - beim Speichern ein Feld darin fehlt oder ungültig ist bzw. darin eine Fehlermeldung erscheint.
 * Die Inhalte bleiben eingeklappt im Formular/DOM. `status` (z. B. ein Badge) steht immer sichtbar in der Kopfzeile;
 * `defaultOpen` klappt beim Laden auf, z. B. wenn der Abschnitt einen Fehler meldet.
 */
export function HashDetails({ title, hint, status, children, id, defaultOpen = false, className = "" }: { title: ReactNode; hint?: ReactNode; status?: ReactNode; children: ReactNode; id?: string; defaultOpen?: boolean; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  // nur der Anfangswert zählt: Was jemand auf- oder zuklappt, setzt kein späteres Laden der Seite zurück
  const [initialOpen] = useState(defaultOpen);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const holds = (hash: string) => {
      const target = hash ? document.getElementById(decodeURIComponent(hash)) : null;
      return target && el.contains(target) ? target : null;
    };
    const reveal = () => {
      const target = holds(window.location.hash.slice(1));
      if (!target) return;
      el.open = true;
      target.scrollIntoView({ block: "start" });
    };
    // Links innerhalb der App lösen kein „hashchange“ aus: schon beim Klick öffnen, das Springen übernimmt der Link
    const onClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href*='#']") : null;
      if (link && link.pathname === window.location.pathname && holds(link.hash.slice(1))) el.open = true;
    };
    const onInvalid = () => {
      el.open = true;
    };
    // FormError steht versteckt schon vor der ersten Meldung im DOM – maßgeblich ist, dass sie sichtbar wird
    const demands = (n: Node) => {
      const hit = n instanceof Element ? (n.closest<HTMLElement>(ATTENTION) ?? n.querySelector<HTMLElement>(ATTENTION)) : null;
      return hit && el.contains(hit) && !hit.closest("[hidden]") ? hit : null;
    };
    const attention = new MutationObserver((records) => {
      if (el.open) return;
      const hit = records.flatMap((r) => (r.type === "attributes" ? [r.target] : [...r.addedNodes])).map(demands).find(Boolean);
      if (!hit) return;
      el.open = true;
      // das Anspringen der Meldung lief im geschlossenen Abschnitt ins Leere
      if (hit.matches('[role="alert"]')) requestAnimationFrame(() => revealMessage(hit));
    });
    reveal();
    window.addEventListener("hashchange", reveal);
    document.addEventListener("click", onClick, true);
    el.addEventListener("invalid", onInvalid, true);
    attention.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-invalid", "hidden"] });
    return () => {
      window.removeEventListener("hashchange", reveal);
      document.removeEventListener("click", onClick, true);
      el.removeEventListener("invalid", onInvalid, true);
      attention.disconnect();
    };
  }, []);
  return (
    <details ref={ref} id={id} open={initialOpen} className={`group min-w-0 scroll-mt-24 rounded-[var(--radius-card)] border border-border bg-surface ${className}`}>
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-[var(--radius-card)] px-5 py-3 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="min-w-0 font-display text-lg font-semibold wrap-break-word">{title}</h2>
          {status}
          {hint ? <span className="min-w-0 text-sm text-muted">{hint}</span> : null}
        </span>
        <ChevronDown size={18} aria-hidden className="shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-6 border-t border-border p-5">{children}</div>
    </details>
  );
}
