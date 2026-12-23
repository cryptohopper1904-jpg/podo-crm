import { describe, expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP_WEEKS, followUpReason, followUpSpan, followUpSuggestion as suggest, nextOpenDay } from "./follow-up-date";

type Input = Parameters<typeof suggest>[0];
/** Brandenburg, „heute“ = Behandlungstag, sofern nicht anders angegeben */
const followUpSuggestion = (i: Omit<Input, "state" | "today"> & Partial<Input>) => suggest({ state: "BB", today: i.treatedDate, ...i });

describe("Vorschlag nächster Termin", () => {
  it("nimmt zuerst das Wunsch-Intervall der Akte", () => {
    expect(followUpSuggestion({ treatedDate: "2026-03-04", visitIntervalWeeks: 4, frequency: "1x alle 6 Wochen" })).toEqual({ date: "2026-04-01", days: 28, source: "akte", adjusted: false, past: null });
  });
  it("nimmt ohne Intervall die Frequenz der Verordnung (frühester Abstand)", () => {
    expect(followUpSuggestion({ treatedDate: "2026-03-04", visitIntervalWeeks: null, frequency: "1x alle 4-6 Wochen" })).toEqual({ date: "2026-04-01", days: 28, source: "verordnung", adjusted: false, past: null });
    expect(followUpSuggestion({ treatedDate: "2026-03-04", frequency: "14-tägig" })).toMatchObject({ date: "2026-03-18", source: "verordnung" });
  });
  it("fällt ohne beides auf 6 Wochen zurück", () => {
    expect(DEFAULT_FOLLOW_UP_WEEKS).toBe(6);
    expect(followUpSuggestion({ treatedDate: "2026-03-04" })).toEqual({ date: "2026-04-15", days: 42, source: "standard", adjusted: false, past: null });
    expect(followUpSuggestion({ treatedDate: "2026-03-04", frequency: "nach Bedarf" }).source).toBe("standard");
    expect(followUpSuggestion({ treatedDate: "2026-03-04", frequency: "irgendwas" }).source).toBe("standard");
    expect(followUpSuggestion({ treatedDate: "2026-03-04", visitIntervalWeeks: 0 }).source).toBe("standard");
  });
  it("bleibt über die Zeitumstellung auf demselben Wochentag", () => {
    // 29.03.2026 Beginn Sommerzeit, 25.10.2026 Ende
    expect(followUpSuggestion({ treatedDate: "2026-03-11", visitIntervalWeeks: 4 }).date).toBe("2026-04-08");
    expect(followUpSuggestion({ treatedDate: "2026-10-07", visitIntervalWeeks: 6 }).date).toBe("2026-11-18");
  });
  it("weicht vom Wochenende auf Montag aus", () => {
    // Mi + 3 Tage (2x pro Woche) = Sa → Mo
    expect(followUpSuggestion({ treatedDate: "2026-03-04", frequency: "2x pro Woche" })).toEqual({ date: "2026-03-09", days: 3, source: "verordnung", adjusted: false, past: null });
    // Behandlung am Samstag + 4 Wochen = Samstag → Montag
    expect(followUpSuggestion({ treatedDate: "2026-03-14", visitIntervalWeeks: 4 }).date).toBe("2026-04-13");
  });
  it("überspringt Feiertage, auch in Verbindung mit dem Wochenende", () => {
    // 4 Wochen → Fr 25.12.2026; 26.12. Feiertag (Sa), 27.12. So → Mo 28.12.
    expect(followUpSuggestion({ treatedDate: "2026-11-27", visitIntervalWeeks: 4 })).toMatchObject({ date: "2026-12-28", days: 28 });
    // 4 Wochen → Fr 01.01.2027 → Mo 04.01.
    expect(followUpSuggestion({ treatedDate: "2026-12-04", visitIntervalWeeks: 4 }).date).toBe("2027-01-04");
    // Sa 04.04.2026 → So, Ostermontag → Di 07.04.
    expect(followUpSuggestion({ treatedDate: "2026-03-07", visitIntervalWeeks: 4 }).date).toBe("2026-04-07");
    // Mi 25.12.2030 und Do 26.12. → Fr 27.12.
    expect(nextOpenDay("2030-12-25", "BB")).toBe("2030-12-27");
    // nur im eigenen Bundesland: Heilige Drei Könige
    expect(nextOpenDay("2027-01-06", "BY")).toBe("2027-01-07");
    expect(nextOpenDay("2027-01-06", "BB")).toBe("2027-01-06");
  });
  it("begrenzt das Wunsch-Intervall auf die bindende Frequenz der Verordnung", () => {
    const base = { treatedDate: "2026-03-04", frequency: "1x alle 4-6 Wochen", frequencyBinding: true };
    expect(followUpSuggestion({ ...base, visitIntervalWeeks: 8 })).toEqual({ date: "2026-04-15", days: 42, source: "akte", adjusted: true, past: null });
    expect(followUpSuggestion({ ...base, visitIntervalWeeks: 2 })).toEqual({ date: "2026-04-01", days: 28, source: "akte", adjusted: true, past: null });
    expect(followUpSuggestion({ ...base, visitIntervalWeeks: 5 })).toMatchObject({ days: 35, adjusted: false });
    // nicht bindend (UI1/UI2) bzw. nicht auswertbar → Wunsch-Intervall bleibt
    expect(followUpSuggestion({ ...base, frequencyBinding: false, visitIntervalWeeks: 8 })).toMatchObject({ days: 56, adjusted: false });
    expect(followUpSuggestion({ ...base, frequency: "nach Bedarf", visitIntervalWeeks: 8 })).toMatchObject({ days: 56, adjusted: false });
  });
  it("vergangenes Datum → heute, bzw. nächster Werktag, wenn heute frei ist", () => {
    const old = { treatedDate: "2026-09-02", visitIntervalWeeks: 4 }; // rechnerisch Mi 30.09.2026
    expect(followUpSuggestion({ ...old, today: "2026-11-04" })).toMatchObject({ date: "2026-11-04", past: "2026-09-30" });
    expect(followUpSuggestion({ ...old, today: "2026-11-07" })).toMatchObject({ date: "2026-11-09", past: "2026-09-30" }); // Samstag
    expect(followUpSuggestion({ ...old, today: "2026-12-25" })).toMatchObject({ date: "2026-12-28", past: "2026-09-30" });
    expect(followUpSuggestion({ ...old, today: "2027-01-01" })).toMatchObject({ date: "2027-01-04", past: "2026-09-30" });
    expect(followUpSuggestion({ ...old, today: "2026-09-30" })).toMatchObject({ date: "2026-09-30", past: null });
  });
  it("begründet den Vorschlag", () => {
    const akte = { date: "2026-04-15", days: 42, source: "akte", adjusted: false, past: null } as const;
    expect(followUpReason(akte, null, "2026-03-04")).toBe("in 6 Wochen – Wunsch-Intervall aus der Akte");
    expect(followUpReason({ ...akte, adjusted: true }, "1x alle 4-6 Wochen", "2026-03-04")).toBe("in 6 Wochen – Wunsch-Intervall aus der Akte, an die Frequenz der Verordnung angepasst („1x alle 4-6 Wochen“)");
    expect(followUpReason({ ...akte, source: "verordnung" }, "14-tägig", "2026-03-04")).toContain("frühester Abstand laut Verordnung („14-tägig“)");
    expect(followUpReason({ ...akte, source: "standard" }, null, "2026-03-04")).toContain("Standard");
    expect(followUpReason({ ...akte, date: "2026-11-04", past: "2026-09-30" }, null, "2026-11-04")).toBe("in 6 Wochen – Wunsch-Intervall aus der Akte. Der 30.09.2026 ist schon vorbei, deshalb ist heute eingetragen");
    expect(followUpReason({ ...akte, date: "2026-11-09", past: "2026-09-30" }, null, "2026-11-07")).toContain("deshalb ist der nächste Werktag eingetragen");
  });
  it("über den Jahreswechsel", () => {
    expect(followUpSuggestion({ treatedDate: "2026-12-09", visitIntervalWeeks: 6 }).date).toBe("2027-01-20");
  });
  it("beschriftet den Abstand", () => {
    expect(followUpSpan(42)).toBe("6 Wochen");
    expect(followUpSpan(7)).toBe("1 Woche");
    expect(followUpSpan(10)).toBe("10 Tage");
  });
});
