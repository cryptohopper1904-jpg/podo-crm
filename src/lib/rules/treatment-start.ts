/**
 * Behandlungsbeginn vor PodoHero (reine Funktionen): Der erste Behandlungstag entscheidet, ob und in welcher Höhe die
 * Pauschale je Verordnung anfällt (10 €, ab 01.01.2027 15 € – ./copayment-flat.ts). Bei Verordnungen aus einer anderen
 * Praxissoftware kann dieser Tag vor der ersten in PodoHero dokumentierten Behandlung liegen. Er wird an der Verordnung
 * unter import_data.treatmentStart gespeichert; fehlt er, wird nachgefragt statt still etwas anzunehmen.
 */
import { COPAYMENT_FLAT_CHANGE_DATE } from "./copayment-flat";

/** `on` = erste Behandlung vor PodoHero ("JJJJ-MM-TT"); null = bestätigt: die erste Behandlung ist in PodoHero erfasst */
export type TreatmentStart = { on: string | null };

export function treatmentStart(importData: unknown): TreatmentStart | null {
  const t = importData && typeof importData === "object" ? (importData as Record<string, unknown>).treatmentStart : undefined;
  if (!t || typeof t !== "object") return null;
  const on = (t as Record<string, unknown>).on;
  if (on === null) return { on: null };
  return typeof on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(on) ? { on } : null;
}

/** erfasster Behandlungsbeginn vor PodoHero, sonst null */
export const startedElsewhereOn = (importData: unknown): string | null => treatmentStart(importData)?.on ?? null;

/** import_data mit (bzw. bei null ohne) Angabe zum Behandlungsbeginn; andere Angaben bleiben, leer → null */
export function withTreatmentStart(importData: unknown, start: TreatmentStart | null): Record<string, unknown> | null {
  const rest: Record<string, unknown> = { ...(importData && typeof importData === "object" ? (importData as Record<string, unknown>) : {}) };
  delete rest.treatmentStart;
  if (start) rest.treatmentStart = { on: start.on };
  return Object.keys(rest).length ? rest : null;
}

export const isImportedPrescription = (rulesVersion: string | null | undefined) => !!rulesVersion?.startsWith("import-");

/**
 * Übernommene Verordnung, bei der die Höhe der Pauschale am unbekannten Behandlungsbeginn hängt: ausgestellt vor dem
 * Stichtag, erste bekannte Behandlung (sonst heute) erst danach und keine Angabe zum Beginn.
 */
export function treatmentStartUnclear(vo: { rulesVersion?: string | null; issuedAt?: string | null; importData?: unknown }, dates: string[], today: string): boolean {
  if (!isImportedPrescription(vo.rulesVersion) || !vo.issuedAt || treatmentStart(vo.importData)) return false;
  const first = dates.length ? dates.reduce((a, d) => (d < a ? d : a)) : today;
  return vo.issuedAt < COPAYMENT_FLAT_CHANGE_DATE && first >= COPAYMENT_FLAT_CHANGE_DATE;
}

export const TREATMENT_START_UNCLEAR =
  "Behandlungsbeginn unklar: Die Verordnung wurde aus einer anderen Praxissoftware übernommen. Wurde dort schon vor dem 01.01.2027 behandelt, sind es 10 € je Verordnung, sonst 15 €. Bitte an der Verordnung angeben, wann die erste Behandlung war – bis dahin ist die Zuzahlung nur vorläufig berechnet.";

/** Prüft die Eingabe; null = in Ordnung */
export function treatmentStartProblem(startedOn: string, vo: { issuedAt: string }, firstRecorded: string | null, today: string): string | null {
  const d = new Date(`${startedOn}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startedOn) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== startedOn) return "Datum der ersten Behandlung ist ungültig.";
  if (startedOn < vo.issuedAt) return "Die erste Behandlung kann nicht vor dem Ausstellungsdatum der Verordnung liegen.";
  if (startedOn > today) return "Die erste Behandlung kann nicht in der Zukunft liegen.";
  if (firstRecorded && startedOn > firstRecorded) return "In PodoHero ist schon eine frühere Behandlung dokumentiert – bitte das Datum prüfen.";
  return null;
}
