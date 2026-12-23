/**
 * Vorschlag für den nächsten Termin direkt nach der Dokumentation.
 * Reihenfolge: Wunsch-Intervall der Akte → Frequenz der Verordnung → Standard (6 Wochen).
 * Keine Server-Importe; die Verfügbarkeit prüft danach wie gewohnt die Terminanlage.
 */
import { addDaysIso } from "./calendar-grid";
import { frequencyGap } from "./rules/prescription";

export const DEFAULT_FOLLOW_UP_WEEKS = 6;

export type FollowUpSuggestion = {
  /** Berliner Kalendertag (JJJJ-MM-TT) */
  date: string;
  /** Abstand zur Behandlung in Tagen (vor dem Ausweichen auf Montag) */
  days: number;
  source: "akte" | "verordnung" | "standard";
};

/** Sa/So → folgender Montag (Mittags-UTC: unabhängig von Zeitzone und Sommerzeit) */
function skipWeekend(iso: string): string {
  const wd = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return wd === 6 ? addDaysIso(iso, 2) : wd === 0 ? addDaysIso(iso, 1) : iso;
}

export function followUpSuggestion(input: {
  /** Tag der Behandlung (Berliner Kalendertag) */
  treatedDate: string;
  /** Wunsch-Intervall der Akte in Wochen */
  visitIntervalWeeks?: number | null;
  /** Frequenzangabe der Verordnung, z. B. „1x alle 4-6 Wochen“ */
  frequency?: string | null;
}): FollowUpSuggestion {
  const weeks = input.visitIntervalWeeks;
  let days = DEFAULT_FOLLOW_UP_WEEKS * 7;
  let source: FollowUpSuggestion["source"] = "standard";
  if (typeof weeks === "number" && Number.isInteger(weeks) && weeks >= 1 && weeks <= 52) {
    days = weeks * 7;
    source = "akte";
  } else {
    // frühester Abstand laut Frequenz („alle 4-6 Wochen“ → 4 Wochen); „nach Bedarf“/unverständlich → Standard
    const gap = frequencyGap(input.frequency);
    if (gap && gap.min >= 1) {
      days = gap.min;
      source = "verordnung";
    }
  }
  return { date: skipWeekend(addDaysIso(input.treatedDate, days)), days, source };
}

/** „4 Wochen“, „10 Tage“ – für den Hinweistext */
export function followUpSpan(days: number): string {
  if (days % 7 === 0) return days === 7 ? "1 Woche" : `${days / 7} Wochen`;
  return days === 1 ? "1 Tag" : `${days} Tage`;
}
