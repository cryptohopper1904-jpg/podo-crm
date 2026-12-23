import { describe, expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP_WEEKS, followUpSpan, followUpSuggestion } from "./follow-up-date";

describe("Vorschlag nächster Termin", () => {
  it("nimmt zuerst das Wunsch-Intervall der Akte", () => {
    expect(followUpSuggestion({ treatedDate: "2026-03-04", visitIntervalWeeks: 4, frequency: "1x alle 6 Wochen" })).toEqual({ date: "2026-04-01", days: 28, source: "akte" });
  });
  it("nimmt ohne Intervall die Frequenz der Verordnung (frühester Abstand)", () => {
    expect(followUpSuggestion({ treatedDate: "2026-03-04", visitIntervalWeeks: null, frequency: "1x alle 4-6 Wochen" })).toEqual({ date: "2026-04-01", days: 28, source: "verordnung" });
    expect(followUpSuggestion({ treatedDate: "2026-03-04", frequency: "14-tägig" })).toMatchObject({ date: "2026-03-18", source: "verordnung" });
  });
  it("fällt ohne beides auf 6 Wochen zurück", () => {
    expect(DEFAULT_FOLLOW_UP_WEEKS).toBe(6);
    expect(followUpSuggestion({ treatedDate: "2026-03-04" })).toEqual({ date: "2026-04-15", days: 42, source: "standard" });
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
    expect(followUpSuggestion({ treatedDate: "2026-03-04", frequency: "2x pro Woche" })).toEqual({ date: "2026-03-09", days: 3, source: "verordnung" });
    // Behandlung am Samstag + 4 Wochen = Samstag → Montag
    expect(followUpSuggestion({ treatedDate: "2026-03-07", visitIntervalWeeks: 4 }).date).toBe("2026-04-06");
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
