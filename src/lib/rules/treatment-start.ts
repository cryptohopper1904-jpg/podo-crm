/**
 * Behandlungsbeginn vor PodoHero (reine Funktionen): Der erste Behandlungstag entscheidet, ob und in welcher Höhe die
 * Pauschale je Verordnung anfällt (10 €, ab 01.01.2027 15 € – ./copayment-flat.ts). Bei Verordnungen aus einer anderen
 * Praxissoftware kann dieser Tag vor der ersten in PodoHero dokumentierten Behandlung liegen. Er wird an der Verordnung
 * unter import_data.treatmentStart gespeichert; fehlt er, wird nachgefragt statt still etwas anzunehmen.
 */
import { addDaysIso } from "@/lib/calendar-grid";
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

type ImportedFields = { rulesVersion?: string | null; importData?: unknown; externalRef?: string | null };

/**
 * Aus einer anderen Praxissoftware übernommen? Beim Bearbeiten bekommt die Verordnung das aktuelle Regelwerk; die Herkunft
 * bleibt dann unter import_data.importedRules (withImportOrigin). Früher bearbeitete erkennt man an der Kennung „tinana:…“.
 */
export const isImportedPrescription = (vo: ImportedFields) =>
  !!vo.rulesVersion?.startsWith("import-") || !!vo.externalRef?.startsWith("tinana:") || typeof (vo.importData as Record<string, unknown> | null | undefined)?.importedRules === "string";

/** import_data mit gemerkter Herkunft, bevor das Regelwerk „import-…“ überschrieben wird */
export function withImportOrigin(importData: unknown, old: ImportedFields | undefined): unknown {
  if (!old || !isImportedPrescription(old)) return importData;
  const kept = (old.importData as Record<string, unknown> | null | undefined)?.importedRules;
  return { ...(importData && typeof importData === "object" ? importData : {}), importedRules: kept ?? (old.rulesVersion?.startsWith("import-") ? old.rulesVersion : "import-tinana") };
}

/** Zustände, in denen sich der Behandlungsbeginn noch angeben lässt (danach stehen die Beträge fest) */
const START_EDITABLE: readonly string[] = ["open", "active", "completed", "correction_needed", "expired"];

/** Beginn an der Verordnung noch änderbar? Abgerechnete sperrt auch die Datenbank – dort wird er beim Quittieren angegeben. */
export const treatmentStartEditable = (vo: { status: string }) => START_EDITABLE.includes(vo.status);

/** Beginn nur bei übernommenen Verordnungen bzw. wenn beim Erfassen schon einer angegeben wurde */
export const treatmentStartAllowed = (vo: ImportedFields) => isImportedPrescription(vo) || treatmentStart(vo.importData) !== null;

/**
 * An der Verordnung nach dem Beginn fragen? Bei beendeten nur, wenn es für die Zuzahlung noch zählt. Bei „Korrektur nötig“
 * nur, wenn der Betrag davon abhängt: Jede Angabe ändert die Verordnung, danach geht es nur noch mit Neuabrechnung weiter.
 */
export const askTreatmentStart = (vo: ImportedFields & { status: string }, o: { unclear: boolean; receipts: number }) =>
  isImportedPrescription(vo) && !treatmentStart(vo.importData) && treatmentStartEditable(vo) && (o.unclear || ["open", "active", "completed"].includes(vo.status) || (vo.status === "expired" && o.receipts > 0));

/**
 * Übernommene Verordnung, bei der die Höhe der Pauschale am unbekannten Behandlungsbeginn hängt: ausgestellt vor dem
 * Stichtag, erste bekannte Behandlung (sonst heute) erst danach und keine Angabe zum Beginn.
 */
export function treatmentStartUnclear(vo: ImportedFields & { issuedAt?: string | null }, dates: string[], today: string): boolean {
  if (!isImportedPrescription(vo) || !vo.issuedAt || treatmentStart(vo.importData)) return false;
  const first = dates.length ? dates.reduce((a, d) => (d < a ? d : a)) : today;
  return vo.issuedAt < COPAYMENT_FLAT_CHANGE_DATE && first >= COPAYMENT_FLAT_CHANGE_DATE;
}

/**
 * Tage, die als Behandlungsbeginn in Frage kommen und zu verschiedenen Beträgen führen können: vom Ausstellen bis zur ersten
 * bekannten Behandlung, dazu jede Grenze dazwischen – Jahreswechsel (10/15 €), Beginn und Ende einer Befreiung, 18. Geburtstag.
 */
export function possibleStartDays(from: string, to: string, exemptions: { validFrom: string; validTo: string }[] | null | undefined, birthDate: string | null): string[] {
  const edges = [from, to, COPAYMENT_FLAT_CHANGE_DATE, ...(exemptions ?? []).flatMap((e) => [e.validFrom, addDaysIso(e.validTo, 1)])];
  if (birthDate) edges.push(`${Number(birthDate.slice(0, 4)) + 18}${birthDate.slice(4)}`);
  return [...new Set(edges)].filter((d) => d >= from && d <= to).sort();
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
