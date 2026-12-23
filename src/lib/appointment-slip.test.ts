import { describe, expect, it } from "vitest";
import { berlinToUtc } from "./format";
import { isUpcomingAppointment, practiceAddress, slipIcs, slipIcsFilename, slipTitle } from "./appointment-slip";

const practice = { name: "Fußgesund; Müller, Schmidt", street: "Hauptstr. 1", zip: "12345", city: "Musterstadt", phone: "030 123456" };
const unfold = (ics: string) => ics.replace(/\r\n /g, "");
const appt = (id: string, date: string, time: string, min = 30, homeVisit = false) => {
  const startsAt = berlinToUtc(date, time);
  return { id, startsAt, endsAt: new Date(startsAt.getTime() + min * 60_000), homeVisit };
};

describe("Terminzettel: Kalenderdatei", () => {
  const now = new Date("2026-01-02T03:04:05Z");

  it("Winterzeit: 10:00 Uhr Berlin = 09:00 UTC", () => {
    const ics = unfold(slipIcs(practice, [appt("a1", "2026-01-15", "10:00")], now));
    expect(ics).toContain("DTSTART:20260115T090000Z");
    expect(ics).toContain("DTEND:20260115T093000Z");
    expect(ics).toContain("DTSTAMP:20260102T030405Z");
  });
  it("Sommerzeit: 10:00 Uhr Berlin = 08:00 UTC", () => {
    const ics = unfold(slipIcs(practice, [appt("a1", "2026-07-15", "10:00", 45)], now));
    expect(ics).toContain("DTSTART:20260715T080000Z");
    expect(ics).toContain("DTEND:20260715T084500Z");
  });
  it("am Tag der Zeitumstellung (29.03.2026 und 25.10.2026) stimmt die Ortszeit", () => {
    const ics = unfold(slipIcs(practice, [appt("a1", "2026-03-29", "09:00"), appt("a2", "2026-10-25", "09:00"), appt("a3", "2026-10-24", "09:00")], now));
    expect(ics).toContain("DTSTART:20260329T070000Z"); // schon Sommerzeit (UTC+2)
    expect(ics).toContain("DTSTART:20261025T080000Z"); // schon Winterzeit (UTC+1)
    expect(ics).toContain("DTSTART:20261024T070000Z");
    for (const m of ics.matchAll(/DTSTART:(\d{8})T(\d{2})(\d{2})00Z/g)) {
      const d = new Date(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}T${m[2]}:${m[3]}:00Z`);
      expect(new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(d)).toBe("09:00");
    }
  });
  it("neutraler Titel, Sonderzeichen maskiert (RFC 5545)", () => {
    const ics = unfold(slipIcs(practice, [appt("a1", "2026-01-15", "10:00")], now));
    expect(slipTitle(practice)).toBe("Termin Praxis Fußgesund; Müller, Schmidt");
    expect(ics).toContain("SUMMARY:Termin Praxis Fußgesund\\; Müller\\, Schmidt");
    expect(ics).toContain("LOCATION:Fußgesund\\; Müller\\, Schmidt\\, Hauptstr. 1\\, 12345 Musterstadt");
    expect(ics).toContain("DESCRIPTION:Wenn Sie den Termin nicht wahrnehmen können\\, sagen Sie bitte rechtzeitig ab.\\nTelefon: 030 123456");
    expect(ics).toContain("UID:a1@podohero-termin");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
  it("maskiert Backslash und Zeilenumbruch im Praxisnamen", () => {
    const ics = unfold(slipIcs({ name: "A\\B\nC" }, [appt("a1", "2026-01-15", "10:00")], now));
    expect(ics).toContain("SUMMARY:Termin Praxis A\\\\B\\nC");
    expect(ics).not.toMatch(/SUMMARY:[^\r]*\n[^ ]C/);
  });
  it("einzelnes CR, CRLF und Steuerzeichen schleusen keine eigene Zeile ein", () => {
    const ics = unfold(slipIcs({ name: "A\rATTENDEE:x\r\nB\u0000\u000BC" }, [appt("a1", "2026-01-15", "10:00")], now));
    expect(ics).toContain("SUMMARY:Termin Praxis A\\nATTENDEE:x\\nBC\r\n");
    expect(ics.split(/\r\n|\r|\n/).some((l) => l.startsWith("ATTENDEE"))).toBe(false);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\u0000-\u001F]/);
  });
  it("faltet lange Zeilen auf höchstens 75 Oktette", () => {
    const ics = slipIcs({ ...practice, name: "Podologische Praxis ".repeat(8) }, [appt("a1", "2026-01-15", "10:00")], now);
    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });
  it("mehrere Termine in einer Datei, Hausbesuch ohne Ort", () => {
    const ics = unfold(slipIcs(practice, [appt("a1", "2026-01-15", "10:00"), appt("a2", "2026-02-12", "10:00", 30, true)], now));
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics.match(/LOCATION:/g)).toHaveLength(1);
  });
  it("ohne Adresse und Telefon bleibt nur der Praxisname", () => {
    const ics = unfold(slipIcs({ name: "Praxis X" }, [appt("a1", "2026-01-15", "10:00")], now));
    expect(ics).toContain("LOCATION:Praxis X\r\n");
    expect(ics).not.toContain("Telefon");
    expect(practiceAddress({ name: "Praxis X", zip: "12345", city: "Ort" })).toBe("12345 Ort");
  });
  it("Dateiname ohne Personenbezug", () => {
    expect(slipIcsFilename(["2026-03-04"])).toBe("termin-2026-03-04.ics");
    expect(slipIcsFilename(["2026-03-04", "2026-04-01"])).toBe("termine.ics");
    expect(slipIcsFilename([])).toBe("termine.ics");
  });
  it("kommender Termin: geplant/bestätigt und in der Zukunft", () => {
    const at = new Date("2026-03-04T09:00:00Z");
    const later = new Date("2026-03-04T10:00:00Z");
    expect(isUpcomingAppointment({ status: "planned", startsAt: later }, at)).toBe(true);
    expect(isUpcomingAppointment({ status: "confirmed", startsAt: later }, at)).toBe(true);
    expect(isUpcomingAppointment({ status: "cancelled", startsAt: later }, at)).toBe(false);
    expect(isUpcomingAppointment({ status: "done", startsAt: later }, at)).toBe(false);
    expect(isUpcomingAppointment({ status: "planned", startsAt: at }, at)).toBe(false);
  });
});
