"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

/**
 * Eingeklappter Abschnitt (`<details>`), der sich von selbst öffnet, wenn die Adresse auf ein Element darin zeigt
 * (z. B. /einstellungen/praxis#direktabrechnung) – Sprungmarken aus anderen Seiten funktionieren weiter.
 * Die Inhalte bleiben im Formular/DOM, auch eingeklappt.
 */
export function HashDetails({ title, hint, children, id, className = "" }: { title: ReactNode; hint?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const reveal = () => {
      const hash = decodeURIComponent(window.location.hash.slice(1));
      const el = ref.current;
      if (!hash || !el) return;
      const target = document.getElementById(hash);
      if (target && (target === el || el.contains(target))) {
        el.open = true;
        target.scrollIntoView({ block: "start" });
      }
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);
  return (
    <details ref={ref} id={id} className={`group min-w-0 scroll-mt-24 rounded-[var(--radius-card)] border border-border bg-surface ${className}`}>
      <summary className="flex min-h-14 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-0.5 px-5 py-2 font-display text-lg font-semibold [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{title}</span>
        {hint ? <span className="min-w-0 font-sans text-sm font-normal text-muted">{hint}</span> : null}
        <ChevronDown size={18} aria-hidden className="ml-auto shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-6 border-t border-border p-5">{children}</div>
    </details>
  );
}
