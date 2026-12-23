import { describe, expect, it } from "vitest";
import { appointmentLinkable, backdatedInfo, backdatedLabel, resolveTreatedAt } from "./treatment-date";

// Montag, 01.12.2025, 09:30 Uhr Berlin
const now = new Date("2025-12-01T08:30:00Z");

describe("Behandlungstag (L-1)", () => {
  it("Standard ohne Termin: heute, Uhrzeit jetzt", () => {
    expect(resolveTreatedAt({ now })).toEqual({ treatedAt: now, date: "2025-12-01" });
  });

  it("Standard mit Termin: Tag und Beginn des Termins (Nachdokumentation am Montag für Freitag)", () => {
    const appt = new Date("2025-11-28T13:00:00Z");
    expect(resolveTreatedAt({ now, appointmentStartsAt: appt })).toEqual({ treatedAt: appt, date: "2025-11-28" });
  });

  it("gewähltes Datum ohne Termin: 12:00 Uhr Berlin an diesem Tag", () => {
    const r = resolveTreatedAt({ now, treatedOn: "2025-11-28" });
    expect(r).toEqual({ treatedAt: new Date("2025-11-28T11:00:00Z"), date: "2025-11-28" });
  });

  it("gewähltes Datum hat Vorrang vor dem Termin", () => {
    const r = resolveTreatedAt({ now, treatedOn: "2025-11-27", appointmentStartsAt: new Date("2025-11-28T13:00:00Z") });
    expect(r).toMatchObject({ date: "2025-11-27" });
  });

  it("Zukunft wird abgewiesen – auch kurz vor Mitternacht UTC (Berliner Folgetag zählt)", () => {
    expect(resolveTreatedAt({ now, treatedOn: "2025-12-02" })).toEqual({ error: expect.stringMatching(/Zukunft/) });
    const lateUtc = new Date("2025-12-01T23:30:00Z"); // Berlin: 02.12., 00:30 Uhr
    expect(resolveTreatedAt({ now: lateUtc, treatedOn: "2025-12-02" })).toMatchObject({ date: "2025-12-02" });
  });

  it("rückwirkend höchstens 14 Tage, mit klarer Meldung", () => {
    expect(resolveTreatedAt({ now, treatedOn: "2025-11-17" })).toMatchObject({ date: "2025-11-17" });
    const r = resolveTreatedAt({ now, treatedOn: "2025-11-16" });
    expect(r).toEqual({ error: expect.stringMatching(/16\.11\.2025 liegt mehr als 14 Tage zurück.*frühestens 17\.11\.2025/) });
    // alter Termin als Standard → dieselbe Meldung statt stillem „heute“
    expect(resolveTreatedAt({ now, appointmentStartsAt: new Date("2025-11-03T09:00:00Z") })).toEqual({ error: expect.stringMatching(/14 Tage/) });
  });

  it("ungültige Eingaben", () => {
    for (const v of ["2025-02-30", "28.11.2025", "x"]) expect(resolveTreatedAt({ now, treatedOn: v })).toEqual({ error: expect.stringMatching(/gültiges/) });
  });
});

describe("Termin mit Doku verknüpfen (L-9)", () => {
  const at = (iso: string) => new Date(iso);
  it("geplant/bestätigt/erledigt, heute oder früher → ja", () => {
    for (const status of ["planned", "confirmed", "done"]) expect(appointmentLinkable({ status, startsAt: at("2025-12-01T14:00:00Z") }, now)).toBe(true);
    expect(appointmentLinkable({ status: "planned", startsAt: at("2025-11-28T14:00:00Z") }, now)).toBe(true);
  });
  it("abgesagt, nicht erschienen oder an einem künftigen Tag → nein", () => {
    expect(appointmentLinkable({ status: "cancelled", startsAt: at("2025-12-01T07:00:00Z") }, now)).toBe(false);
    expect(appointmentLinkable({ status: "no_show", startsAt: at("2025-12-01T07:00:00Z") }, now)).toBe(false);
    expect(appointmentLinkable({ status: "planned", startsAt: at("2025-12-02T07:00:00Z") }, now)).toBe(false);
  });
});

describe("Vermerk „nachgetragen“", () => {
  it("nur bei abweichendem Tag (Berliner Kalendertag)", () => {
    const late = new Date("2025-12-01T23:30:00Z"); // in Berlin schon der 02.12.
    expect(backdatedInfo("2025-12-02", late)).toBeNull();
    expect(backdatedInfo("2025-12-01", late)).toEqual({ treatedOn: "2025-12-01", recordedAt: late.toISOString() });
    expect(backdatedLabel({ backdated: backdatedInfo("2025-12-01", late) })).toBe("nachgetragen am 02.12.2025");
  });
  it("ältere Einträge ohne Vermerk bzw. mit unlesbarem Inhalt: keine Anzeige", () => {
    for (const v of [null, {}, { backdated: null }, { backdated: { recordedAt: "x" } }]) expect(backdatedLabel(v)).toBeNull();
  });
});
