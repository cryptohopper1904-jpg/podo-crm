import { cx } from "./ui";

/**
 * Weg einer Verordnung in fünf Schritten – in der Übersicht und in der Akte gleich benannt, je Schritt genau ein Status
 * (STATUS_LABEL, src/lib/rules/prescription.ts). Eine Auszahlung steht nur am Abrechnungslauf, nicht an der Verordnung –
 * „bezahlt“ ist deshalb kein Schritt.
 */
export const PRESCRIPTION_STEPS = [
  { key: "erfasst", label: "Erfasst", text: "erfasst", where: "in der Patientenakte oder per eVerordnung" },
  { key: "in-behandlung", label: "In Behandlung", text: "in Behandlung", where: "jede Behandlung in der Doku auf die Verordnung buchen" },
  { key: "abgeschlossen", label: "Abgeschlossen", text: "abgeschlossen", where: "sobald alle verordneten Einheiten erbracht sind" },
  { key: "abrechnungsreif", label: "Abrechnungsreif", text: "abrechnungsreif", where: "in der Akte prüfen und markieren" },
  { key: "abgerechnet", label: "Abgerechnet", text: "abgerechnet", where: "unter „Abrechnung“ einen Lauf erzeugen und übergeben" },
] as const;

/** Schritt (1–5) zum Status; null = außerhalb des Wegs (storniert, Frist überschritten, Korrektur nötig) */
export function prescriptionStep(status: string): number | null {
  switch (status) {
    case "open":
      return 1;
    case "active":
      return 2;
    case "completed":
      return 3;
    case "billing_ready":
      return 4;
    case "billed":
      return 5;
    default:
      return null;
  }
}

/**
 * Kompakte Fortschrittsanzeige je Verordnung: fünf Segmente, darunter der aktuelle Schritt in Worten (nie nur Farbe).
 * `detail` ergänzt den Schritt, z. B. „in Behandlung (3 von 6)“.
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
        <span className="tabular-nums">{PRESCRIPTION_STEPS.length}</span> · <span className="font-semibold text-text">{current.text}</span>
        {detail ? ` (${detail})` : ""}
      </p>
    </div>
  );
}
