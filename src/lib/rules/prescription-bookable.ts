/**
 * Buchbare Verordnungen je Behandlungstag (rein, für Server und Browser): Beim Nachtragen zählt, ob die Verordnung am
 * gewählten Tag gültig war – nicht, ob sie es heute noch ist. Dieselben Regeln prüft beim Speichern prescriptionGate
 * (src/server/records.ts); hier geht es um Auswahl und Hinweise im Formular.
 */
import { dateDe } from "@/lib/format";
import { evaluatePrescription, expiredButBackdatable, frequencyDeviation, frequencyDeviationText, INTERRUPTION_WEEKS, STATUS_LABEL, type PrescriptionStatus } from "./prescription";

export type BackdatablePrescription = {
  id: string;
  issuedAt: string;
  urgent: boolean;
  units: number;
  status: string;
  expiredReason: string | null;
  diagnosisGroup: string;
  frequency: string | null;
  startBy: string | null;
  reopenedAt: string | null;
  rulesVersion: string | null;
  /** Tag der Erfassung in PodoHero (Berliner Datum) */
  importedOn: string | null;
  /** erfasster Behandlungsbeginn vor PodoHero (./treatment-start.ts) */
  startedOn?: string | null;
  /** Behandlungstage (Berliner Datum) */
  dates: string[];
};

export type BookableOnDay = { id: string; label: string; remaining: number; warning: string | null; deviationText: string | null };

export function prescriptionLabel(vo: { diagnosisGroup: string; issuedAt: string; units: number }, remaining: number) {
  return `${vo.diagnosisGroup} vom ${dateDe(vo.issuedAt)} · noch ${remaining} von ${vo.units} Einheiten`;
}

/** Status, mit dem eine nachzutragende Behandlung bewertet wird: automatisch abgelaufene zählen am früheren Tag als laufend. */
export function statusForDay(status: string, treatedBefore: boolean, back: { date: string; today: string; expiredReason: string | null }): string {
  return expiredButBackdatable(status, back) ? (treatedBefore ? "active" : "open") : status;
}

/** Lässt sich am Tag `date` eine Einheit buchen? null = an diesem Tag nicht (Grund: bookability). */
export function bookableOn(vo: BackdatablePrescription, date: string, today: string): BookableOnDay | null {
  const b = bookability(vo, date, today);
  return "reason" in b ? null : b;
}

/** Buchbar am Tag `date` – oder der Grund, warum nicht (noch nicht ausgestellt, keine Einheit frei, Status, Frist) */
export function bookability(vo: BackdatablePrescription, date: string, today: string): BookableOnDay | { reason: string } {
  if (date < vo.issuedAt) return { reason: `Das Behandlungsdatum liegt vor dem Ausstellungsdatum der Verordnung (${dateDe(vo.issuedAt)}).` };
  const remaining = vo.units - vo.dates.length;
  if (remaining <= 0) return { reason: vo.units === 1 ? "Die verordnete Einheit ist schon erbracht." : `Alle ${vo.units} Einheiten dieser Verordnung sind schon erbracht.` };
  // Stand am Behandlungstag: spätere, schon dokumentierte Behandlungen zählen nicht als „letzte Behandlung“
  const dates = vo.dates.filter((d) => d <= date).sort();
  const status = statusForDay(vo.status, dates.length > 0, { date, today, expiredReason: vo.expiredReason });
  if (status !== "open" && status !== "active") return { reason: `Auf die Verordnung kann nicht mehr gebucht werden (Stand: ${STATUS_LABEL[status as PrescriptionStatus] ?? status}).` };
  const ev = evaluatePrescription({
    issuedAt: vo.issuedAt,
    urgent: vo.urgent,
    units: vo.units,
    status,
    frequency: vo.frequency,
    treatmentDates: dates,
    today: date,
    startBy: vo.startBy,
    reopenedOn: vo.reopenedAt,
    rulesVersion: vo.rulesVersion,
    importedOn: vo.importedOn,
    startedOn: vo.startedOn && vo.startedOn <= date ? vo.startedOn : null,
  });
  if (ev.expiry === "start_missed") return { reason: `Frist überschritten: Die Behandlung hätte bis ${dateDe(ev.startBy)} beginnen müssen.` };
  if (ev.expiry) return { reason: `Frist überschritten: Am ${dateDe(date)} waren seit der letzten Behandlung mehr als ${INTERRUPTION_WEEKS} Wochen vergangen.` };
  const deviation = frequencyDeviation({ group: vo.diagnosisGroup, frequency: vo.frequency, lastDate: dates.at(-1), date });
  return { id: vo.id, label: prescriptionLabel(vo, remaining), remaining, warning: ev.messages[0] ?? null, deviationText: deviation ? frequencyDeviationText(deviation) : null };
}
