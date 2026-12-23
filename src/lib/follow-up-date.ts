/**
 * Vorschlag für den nächsten Termin direkt nach der Dokumentation.
 * Reihenfolge: Wunsch-Intervall der Akte → Frequenz der Verordnung → Standard (6 Wochen).
 * Ist die Frequenz der gebuchten Verordnung bindend, wird das Wunsch-Intervall auf ihren Rahmen begrenzt.
 * Wochenenden und Feiertage (Bundesland der Praxis) werden übersprungen, vergangene Tage durch heute ersetzt.
 * Keine Server-Importe; die Verfügbarkeit prüft danach wie gewohnt die Terminanlage.
 */
import { addDaysIso } from "./calendar-grid";
import { dateDe } from "./format";
import { holidayOn, type StateCode } from "./holidays";
import { frequencyGap } from "./rules/prescription";

export const DEFAULT_FOLLOW_UP_WEEKS = 6;

export type FollowUpSuggestion = {
  /** Berliner Kalendertag (JJJJ-MM-TT) */
  date: string;
  /** Abstand zur Behandlung in Tagen (vor dem Ausweichen auf den nächsten Werktag) */
  days: number;
  source: "akte" | "verordnung" | "standard";
  /** Wunsch-Intervall lag außerhalb der bindenden Frequenz und wurde angepasst */
  adjusted: boolean;
  /** rechnerisches Datum, falls es schon vorbei war (dann ab heute vorgeschlagen), sonst null */
  past: string | null;
};

/** Samstag, Sonntag und gesetzliche Feiertage → nächster Werktag (Mittags-UTC: unabhängig von Zeitzone und Sommerzeit) */
export function nextOpenDay(iso: string, state: StateCode): string {
  let d = iso;
  // längste Kette (Ostern, Weihnachten + Wochenende) ist deutlich kürzer als 14 Tage
  for (let i = 0; i < 14; i++) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && !holidayOn(d, state)) return d;
    d = addDaysIso(d, 1);
  }
  return d;
}

export function followUpSuggestion(input: {
  /** Tag der Behandlung (Berliner Kalendertag) */
  treatedDate: string;
  /** Wunsch-Intervall der Akte in Wochen */
  visitIntervalWeeks?: number | null;
  /** Frequenzangabe der Verordnung, z. B. „1x alle 4-6 Wochen“ */
  frequency?: string | null;
  /** Frequenz der gebuchten Verordnung ist bindend (nicht UI1/UI2) */
  frequencyBinding?: boolean;
  /** Bundesland der Praxis (Feiertage) */
  state: StateCode;
  /** heutiger Berliner Kalendertag */
  today: string;
}): FollowUpSuggestion {
  const weeks = input.visitIntervalWeeks;
  let days = DEFAULT_FOLLOW_UP_WEEKS * 7;
  let source: FollowUpSuggestion["source"] = "standard";
  let adjusted = false;
  const gap = frequencyGap(input.frequency);
  if (typeof weeks === "number" && Number.isInteger(weeks) && weeks >= 1 && weeks <= 52) {
    days = weeks * 7;
    source = "akte";
    if (gap && gap.min >= 1 && input.frequencyBinding) {
      const clamped = Math.min(Math.max(days, gap.min), gap.max);
      adjusted = clamped !== days;
      days = clamped;
    }
  } else {
    // frühester Abstand laut Frequenz („alle 4-6 Wochen“ → 4 Wochen); „nach Bedarf“/unverständlich → Standard
    if (gap && gap.min >= 1) {
      days = gap.min;
      source = "verordnung";
    }
  }
  const planned = nextOpenDay(addDaysIso(input.treatedDate, days), input.state);
  const past = planned < input.today ? planned : null;
  return { date: past ? nextOpenDay(input.today, input.state) : planned, days, source, adjusted, past };
}

/** Begründung des Vorschlags für den Hinweistext, z. B. „in 4 Wochen – Wunsch-Intervall aus der Akte“ */
export function followUpReason(s: FollowUpSuggestion, frequency: string | null, today: string): string {
  const quoted = frequency ? ` („${frequency}“)` : "";
  const base =
    s.source === "akte"
      ? `in ${followUpSpan(s.days)} – Wunsch-Intervall aus der Akte${s.adjusted ? `, an die Frequenz der Verordnung angepasst${quoted}` : ""}`
      : s.source === "verordnung"
        ? `in ${followUpSpan(s.days)} – frühester Abstand laut Verordnung${quoted}`
        : `in ${followUpSpan(s.days)} – Standard, weil in der Akte kein Wunsch-Intervall steht`;
  if (!s.past) return base;
  return `${base}. Der ${dateDe(s.past)} ist schon vorbei, deshalb ist ${s.date === today ? "heute" : "der nächste Werktag"} eingetragen`;
}

/** „4 Wochen“, „10 Tage“ – für den Hinweistext */
export function followUpSpan(days: number): string {
  if (days % 7 === 0) return days === 7 ? "1 Woche" : `${days / 7} Wochen`;
  return days === 1 ? "1 Tag" : `${days} Tage`;
}
