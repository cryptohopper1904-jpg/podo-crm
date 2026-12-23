import { cx } from "./ui";

/**
 * Weg einer Verordnung in fünf Schritten – in der Übersicht und in der Akte gleich benannt.
 * „bezahlt“ ist die Auszahlung des Abrechnungslaufs (wird am Lauf eingetragen, nicht je Verordnung gespeichert).
 */
export const PRESCRIPTION_STEPS = [
  { key: "erfasst", label: "Erfasst", where: "in der Patientenakte oder per eVerordnung" },
  { key: "behandelt", label: "Behandelt", where: "jede Behandlung in der Doku auf die Verordnung buchen" },
  { key: "abrechnungsreif", label: "Abrechnungsreif", where: "nach der letzten Behandlung in der Akte markieren" },
  { key: "abgerechnet", label: "Abgerechnet", where: "unter „Abrechnung“ einen Lauf erzeugen und übergeben" },
  { key: "bezahlt", label: "Bezahlt", where: "Auszahlung am Abrechnungslauf eintragen" },
] as const;

/** Schritt (1–4) zum Status; null = außerhalb des Wegs (storniert, Frist überschritten, Korrektur nötig) */
export function prescriptionStep(status: string): number | null {
  switch (status) {
    case "open":
      return 1;
    case "active":
    case "completed":
      return 2;
    case "billing_ready":
      return 3;
    case "billed":
      return 4;
    default:
      return null;
  }
}

/**
 * Kompakte Fortschrittsanzeige je Verordnung: fünf Segmente, darunter der aktuelle Schritt in Worten (nie nur Farbe).
 * `detail` ergänzt den Schritt, z. B. „3 von 6“.
 */
export function PrescriptionSteps({ status, detail, className }: { status: string; detail?: string; className?: string }) {
  const step = prescriptionStep(status);
  if (!step) return null;
  const current = PRESCRIPTION_STEPS[step - 1];
  return (
    <div className={cx("min-w-28", className)}>
      <div aria-hidden className="flex gap-1">
        {PRESCRIPTION_STEPS.map((s, i) => (
          <span key={s.key} className={cx("h-1.5 flex-1 rounded-full", i < step ? "bg-primary" : "bg-border")} />
        ))}
      </div>
      <p className="mt-1 text-[13px] leading-4 text-muted">
        <span className="sr-only">Schritt </span>
        <span className="tabular-nums">{step}</span>
        <span aria-hidden>/</span>
        <span className="sr-only"> von </span>
        <span className="tabular-nums">{PRESCRIPTION_STEPS.length}</span> · <span className="font-semibold text-text">{current.label.toLowerCase()}</span>
        {detail ? ` (${detail})` : ""}
      </p>
    </div>
  );
}
