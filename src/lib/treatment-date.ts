/**
 * Behandlungstag einer Doku (rein, ohne DB – getestet in treatment-date.test.ts).
 *
 * Der Behandlungstag ist eine Eingabe, nicht der Zeitpunkt des Speicherns: Wer am Montag die Behandlung vom Freitag
 * nachträgt, dokumentiert den Freitag. Davon hängen Beginnfrist, Unterbrechung und Frequenz der Verordnung, der
 * Preisstand, die Zuzahlung je Tag, der Leistungsnachweis und das Leistungsdatum der Rechnung ab (alle lesen
 * treatment_records.treated_at). Die Erfassungszeit steht getrennt in treatment_records.created_at.
 *
 * Regeln:
 *  - Standard: Tag des verknüpften Termins, sonst heute (Berliner Kalendertag).
 *  - Nie in der Zukunft.
 *  - Rückwirkend höchstens BACKDATE_MAX_DAYS Tage – ältere Nachträge wären an der Kasse und in der Akte nicht mehr
 *    glaubwürdig zeitnah (§ 630f BGB: Dokumentation „in unmittelbarem zeitlichen Zusammenhang“).
 *  - Uhrzeit: heute → jetzt; Tag des Termins → Beginn des Termins; sonst 12:00 Uhr (Berlin).
 */
import { addDaysIso } from "./calendar-grid";
import { berlinDateIso, berlinToUtc } from "./format";

export const BACKDATE_MAX_DAYS = 14;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const de = (iso: string) => iso.split("-").reverse().join(".");

export function isIsoDay(v: string): boolean {
  if (!ISO_DAY.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Frühester zulässiger Behandlungstag (Berliner Datum) für eine Doku, die jetzt gespeichert wird. */
export const earliestTreatmentDay = (now: Date = new Date()) => addDaysIso(berlinDateIso(now), -BACKDATE_MAX_DAYS);

/** Lässt sich ein Termin mit einer Doku verknüpfen (und damit auf „erledigt“ setzen)? Nicht abgesagt/nicht erschienen, nicht an einem künftigen Tag. */
export function appointmentLinkable(a: { status: string; startsAt: Date }, now: Date = new Date()): boolean {
  if (a.status !== "planned" && a.status !== "confirmed" && a.status !== "done") return false;
  return berlinDateIso(a.startsAt) <= berlinDateIso(now);
}

/** Vermerk „nachgetragen“ in treatment_records.structured – geht damit in die Hash-Kette ein */
export type Backdated = { treatedOn: string; recordedAt: string };

/** Vermerk für die Akte, wenn der Behandlungstag vom Tag der Erfassung abweicht; sonst null (Eintrag bleibt wie bisher). */
export function backdatedInfo(treatedOn: string, now: Date): Backdated | null {
  return treatedOn === berlinDateIso(now) ? null : { treatedOn, recordedAt: now.toISOString() };
}

/** Anzeige „nachgetragen am TT.MM.JJJJ“ aus dem gespeicherten Vermerk; null bei Einträgen ohne Vermerk. */
export function backdatedLabel(structured: unknown): string | null {
  const b = (structured as { backdated?: Partial<Backdated> } | null)?.backdated;
  const at = typeof b?.recordedAt === "string" ? new Date(b.recordedAt) : null;
  return at && !Number.isNaN(at.getTime()) ? `nachgetragen am ${de(berlinDateIso(at))}` : null;
}

export type ResolvedTreatmentDate = { treatedAt: Date; date: string } | { error: string };

export function resolveTreatedAt(input: { treatedOn?: string | null; appointmentStartsAt?: Date | null; now?: Date }): ResolvedTreatmentDate {
  const now = input.now ?? new Date();
  const today = berlinDateIso(now);
  const apptDay = input.appointmentStartsAt ? berlinDateIso(input.appointmentStartsAt) : null;
  const date = input.treatedOn || apptDay || today;
  if (!isIsoDay(date)) return { error: "Bitte ein gültiges Behandlungsdatum angeben." };
  if (date > today) return { error: "Das Behandlungsdatum darf nicht in der Zukunft liegen." };
  const earliest = earliestTreatmentDay(now);
  if (date < earliest) {
    return { error: `Das Behandlungsdatum ${de(date)} liegt mehr als ${BACKDATE_MAX_DAYS} Tage zurück. Nachtragen lässt sich eine Behandlung nur bis ${BACKDATE_MAX_DAYS} Tage rückwirkend (frühestens ${de(earliest)}).` };
  }
  if (date === today) return { treatedAt: now, date };
  if (date === apptDay && input.appointmentStartsAt) return { treatedAt: input.appointmentStartsAt, date };
  return { treatedAt: berlinToUtc(date, "12:00"), date };
}
