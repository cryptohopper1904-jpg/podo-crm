import { describe, expect, it } from "vitest";
import { appointmentChoice, type DokuAppointment, type OriginAppointment } from "./doku-appointment";

const a = (id: string, day: string, invoiced = false): DokuAppointment => ({ id, day, time: "10:00", invoiced });
const origin = (day: string, x: Partial<OriginAppointment> = {}): OriginAppointment => ({ ...a("o", day), linkable: true, ...x });
const choice = (treatedOn: string, o: OriginAppointment | null, open: DokuAppointment[] = []) => appointmentChoice({ treatedOn, earliest: "2026-12-07", maxDays: 14, origin: o, open });

describe("Terminbezug im Doku-Formular", () => {
  it("Tag des Termins: vorbelegt, kein Hinweis – auch wenn der Termin schon dokumentiert ist", () => {
    expect(choice("2026-12-18", origin("2026-12-18"), [a("x", "2026-12-18", true), a("o", "2026-12-18")])).toMatchObject({ preselected: "o", notice: null });
    expect(choice("2026-12-18", origin("2026-12-18")).options.map((x) => x.id)).toEqual(["o"]);
  });
  it("anderer Tag: Hinweis vor dem Speichern, Termine des gewählten Tags werden angeboten", () => {
    const r = choice("2026-12-21", origin("2026-12-18"), [a("o", "2026-12-18"), a("y", "2026-12-21")]);
    expect(r.notice).toEqual({ tone: "warn", text: "Doku wird nicht mit dem Termin vom 18.12.2026 verknüpft." });
    expect(r).toMatchObject({ options: [{ id: "y" }], preselected: "y" });
  });
  it("abgerechneter Termin, anderer Tag: Fehlerhinweis und keine Auswahl", () => {
    const r = choice("2026-12-21", origin("2026-12-18", { invoiced: true }), [a("y", "2026-12-21")]);
    expect(r).toMatchObject({ options: [], preselected: "", notice: { tone: "error", text: expect.stringMatching(/bereits abgerechnet oder angezahlt.*den 18\.12\.2026 wählen/) } });
  });
  it("Termin älter als 14 Tage: Hinweis schon bei leerem Datum", () => {
    expect(choice("", origin("2026-12-01")).notice).toMatchObject({ tone: "warn", text: expect.stringMatching(/mehr als 14 Tage zurück/) });
  });
  it("ohne Termin geöffnet: Termin des Tags anbieten, abgerechneter zuerst; sonst keine Auswahl", () => {
    expect(choice("2026-12-18", null, [a("x", "2026-12-18"), a("b", "2026-12-18", true)])).toMatchObject({ preselected: "b", notice: null });
    expect(choice("2026-12-17", null, [a("x", "2026-12-18")])).toEqual({ options: [], preselected: "", notice: null });
  });
  it("abgesagter Termin: wird nicht verknüpft", () => {
    expect(choice("2026-12-18", origin("2026-12-18", { linkable: false })).notice?.text).toBe("Doku wird nicht mit dem Termin vom 18.12.2026 verknüpft.");
  });
});
