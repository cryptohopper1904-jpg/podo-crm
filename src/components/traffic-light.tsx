import type { ReactNode } from "react";
import type { Light } from "@/lib/rules/prescription";
import { cx } from "./ui";

/** Je Zustand eigene Form und eigenes Zeichen – auch ohne Farbsehen und im Schwarz-Weiß-Druck zu unterscheiden */
const LIGHT: Record<Light, { label: string; shape: ReactNode }> = {
  // Kreis mit Haken
  green: {
    label: "in Ordnung",
    shape: (
      <>
        <circle cx="10" cy="10" r="9" className="fill-primary" />
        <path d="M5.8 10.4l2.8 2.8 5.6-6" className="stroke-surface" />
      </>
    ),
  },
  // gelbes Dreieck mit Ausrufezeichen
  yellow: {
    label: "Achtung",
    shape: (
      <>
        <path d="M10 2.2L18.6 17.4H1.4z" strokeWidth={1.6} className="fill-[var(--signal)] stroke-[var(--on-signal)]" />
        <path d="M10 7.6v4.4M10 14.7v.1" className="stroke-[var(--on-signal)]" />
      </>
    ),
  },
  // Achteck (Stoppschild) mit Kreuz
  red: {
    label: "Frist verpasst",
    shape: (
      <>
        <path d="M6.3 1h7.4L19 6.3v7.4L13.7 19H6.3L1 13.7V6.3z" className="fill-danger" />
        <path d="M7 7l6 6M13 7l-6 6" className="stroke-surface" />
      </>
    ),
  },
  // Quadrat mit Pfeil (weiter zur Abrechnung)
  blue: {
    label: "abrechnungsreif",
    shape: (
      <>
        <rect x="1.5" y="1.5" width="17" height="17" rx="3.5" className="fill-info-soft-text" />
        <path d="M5.5 10h8.5M10.8 6.4L14.4 10l-3.6 3.6" className="stroke-surface" />
      </>
    ),
  },
  // offener Kreis mit Strich
  gray: {
    label: "abgeschlossen",
    shape: (
      <>
        <circle cx="10" cy="10" r="8" className="stroke-muted" />
        <path d="M6.5 10h7" className="stroke-muted" />
      </>
    ),
  },
};

/**
 * Ampel für Fristen – überall dieselben Zeichen: Kreis mit Haken = in Ordnung, gelbes Dreieck = Achtung, rotes Achteck =
 * Frist verpasst, blaues Quadrat = abrechnungsreif, offener Kreis = abgeschlossen. `label` ersetzt den Text, wo er
 * genauer sein kann (z. B. „Frist in ≤ 30 Tagen“); ohne `showLabel` steht er für Screenreader und als Hinweis am Zeichen.
 */
export function TrafficLight({ light, className, showLabel = false, label }: { light: Light; className?: string; showLabel?: boolean; label?: string }) {
  const l = LIGHT[light];
  const text = label ?? l.label;
  return (
    <span className={cx("inline-flex items-center gap-2", className)} title={showLabel ? undefined : text}>
      <svg viewBox="0 0 20 20" aria-hidden data-light={light} fill="none" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" className="size-5 shrink-0">
        {l.shape}
      </svg>
      <span className={showLabel ? "text-sm font-medium" : "sr-only"}>{text}</span>
    </span>
  );
}
