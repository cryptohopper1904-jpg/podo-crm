"use client";

import { MoreHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/** Eintrag im „Weitere“-Menü (Link oder Knopf): volle Breite, 44 px hoch */
export const moreMenuItemCls =
  "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm font-semibold whitespace-nowrap hover:bg-surface-2 focus-visible:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * „⋯“-Menü für seltene Aktionen (Terminzeile: Nicht da, Absagen; Seitenköpfe: Weitere). Bedienung per Maus, Touch und
 * Tastatur: Enter/Leertaste öffnet, Pfeiltasten wechseln den Eintrag, Pos1/Ende springen, Escape schließt und setzt den
 * Fokus zurück auf den Knopf; ein Klick außerhalb oder auf einen Eintrag schließt.
 * Die Einträge (Links, Knöpfe) kommen als Kinder und sollten `moreMenuItemCls` tragen.
 */
export function MoreMenu({
  label,
  children,
  className = "",
  text,
  align = "right",
}: {
  /** zugänglicher Name, z. B. „Weitere Aktionen für 10:00 Erika Beispiel“ */
  label: string;
  children: ReactNode;
  /** Klassen des Auslösers (Größe, Rahmen) */
  className?: string;
  /** sichtbare Beschriftung statt nur „⋯“ (z. B. „Weitere“) */
  text?: string;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const items = () => Array.from(wrap.current?.querySelectorAll<HTMLElement>("[data-more-menu] :is(a, button):not(:disabled)") ?? []);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
      btn.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    if (!open) {
      setOpen(true);
      // nach dem Rendern den ersten Eintrag fokussieren
      requestAnimationFrame(() => items()[0]?.focus());
      return;
    }
    const list = items();
    if (!list.length) return;
    const i = list.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowDown" ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
    list[next]?.focus();
  };

  return (
    <div ref={wrap} className="relative inline-flex shrink-0" onKeyDown={onKey}>
      <button
        ref={btn}
        type="button"
        aria-label={label}
        title={text ? undefined : "Weitere Aktionen"}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
        className={className}
      >
        {text ? <span>{text}</span> : null}
        <MoreHorizontal size={18} aria-hidden />
      </button>
      {open ? (
        <div
          id={id}
          data-more-menu
          role="group"
          aria-label={label}
          onClick={() => setOpen(false)}
          className={`absolute top-full z-30 mt-1 flex min-w-44 flex-col rounded-xl border border-border bg-surface p-1 shadow-[0_8px_24px_-8px_color-mix(in_srgb,var(--text)_35%,transparent)] ${align === "right" ? "right-0" : "left-0"}`}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
