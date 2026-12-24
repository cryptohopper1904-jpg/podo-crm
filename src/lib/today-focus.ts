/** „Heute“: welcher Termin steht groß oben, und kurze Texte der Kacheln (reine Funktionen, testbar). */

type Row = { a: { id: string; startsAt: Date; endsAt: Date; status: string; therapistId?: string | null } };

/**
 * Laufender Termin, sonst der nächste. Nur offene Termine (geplant/bestätigt). Wer selbst behandelt, sieht den eigenen
 * Termin; hat die Person keinen eigenen mehr, zählt die ganze Praxis (z. B. am Empfang).
 */
export function todayFocus<R extends Row>(rows: readonly R[], now: Date, userId: string): { row: R; kind: "now" | "next" } | null {
  const open = rows.filter((r) => (r.a.status === "planned" || r.a.status === "confirmed") && r.a.endsAt > now).sort((x, y) => x.a.startsAt.getTime() - y.a.startsAt.getTime());
  const own = open.filter((r) => r.a.therapistId === userId);
  const list = own.length ? own : open;
  // Bei Überschneidung zählt der zuletzt begonnene: Der vorige ist meist nur noch nicht dokumentiert
  const running = list.filter((r) => r.a.startsAt <= now).at(-1);
  if (running) return { row: running, kind: "now" };
  return list[0] ? { row: list[0], kind: "next" } : null;
}

/** Zeile unter „Neue Nachrichten“: nennt KI-Vorschläge nur, wenn es welche gibt */
export function newMessagesHint(count: number, withSuggestion: number): string {
  if (!count) return "nichts Neues";
  if (!withSuggestion) return "im Posteingang";
  return withSuggestion === count ? "mit KI-Antwortvorschlag" : `${withSuggestion} mit KI-Antwortvorschlag`;
}

export const appointmentCount = (n: number) => `${n} ${n === 1 ? "Termin" : "Termine"}`;
