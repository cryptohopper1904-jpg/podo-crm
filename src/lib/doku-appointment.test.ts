import { describe, expect, it } from "vitest";
import { appointmentChoice, type DokuAppointment, type OriginAppointment } from "./doku-appointment";

const a = (id: string, day: string, invoiced = false): DokuAppointment => ({ id, day, time: "10:00", invoiced });
const origin = (day: string, x: Partial<OriginAppointment> = {}): OriginAppointment => ({ ...a("o", day), linkable: true, ...x });
const choice = (treatedOn: string, o: OriginAppointment | null, open: DokuAppointment[] = [], picked: string | null = null) =>
  appointmentChoice({ treatedOn, earliest: "2026-12-07", maxDays: 14, origin: o, open, picked });

describe("Terminbezug im Doku-Formular", () => {
  it("Tag des Termins: vorbelegt, kein Hinweis – auch wenn der Termin schon dokumentiert ist", () => {
    expect(choice("2026-12-18", origin("2026-12-18"), [a("x", "2026-12-18", true), a("o", "2026-12-18")])).toMatchObject({ selected: "o", notice: null });
    expect(choice("2026-12-18", origin("2026-12-18")).options.map((x) => x.id)).toEqual(["o"]);
  });
  it("anderer Behandlungstag: Ursprungstermin bleibt gewählt (auch abgerechnet), Hinweis nennt beide Tage", () => {
    for (const invoiced of [false, true]) {
      const r = choice("2026-12-29", origin("2026-12-30", { invoiced }), [a("y", "2026-12-29")]);
      expect(r).toMatchObject({ selected: "o", notice: { tone: "warn", text: expect.stringContaining("Termin vom 30.12.2026 – Behandlung am 29.12.2026.") } });
      expect(r.options.map((x) => x.id)).toEqual(["o", "y"]);
    }
  });
  it("nur eine ausdrückliche Wahl löst den Bezug: ohne Termin bzw. anderer Termin", () => {
    const open = [a("y", "2026-12-21")];
    expect(choice("2026-12-21", origin("2026-12-18"), open, "")).toMatchObject({ selected: "", notice: { text: expect.stringMatching(/nicht mit dem Termin vom 18\.12\.2026 verknüpft/) } });
    expect(choice("2026-12-21", origin("2026-12-18", { invoiced: true }), open, "")).toMatchObject({ selected: "", notice: { text: expect.stringMatching(/doppelt abgerechnet/) } });
    expect(choice("2026-12-21", origin("2026-12-18"), open, "y")).toMatchObject({ selected: "y", notice: { text: expect.stringMatching(/sondern mit dem gewählten/) } });
    // nicht (mehr) angebotene Wahl: Vorbelegung
    expect(choice("2026-12-20", origin("2026-12-18"), open, "y").selected).toBe("o");
  });
  it("Termin älter als 14 Tage: bleibt gewählt, Hinweis schon bei leerem Datum", () => {
    expect(choice("", origin("2026-12-01"))).toMatchObject({ selected: "o", notice: { text: expect.stringMatching(/mehr als 14 Tage zurück.*bleibt mit dem Termin verknüpft/) } });
    expect(choice("2026-12-10", origin("2026-12-01")).selected).toBe("o");
  });
  it("ohne Termin geöffnet: Termin des Tags anbieten, abgerechneter zuerst; sonst keine Auswahl", () => {
    expect(choice("2026-12-18", null, [a("x", "2026-12-18"), a("b", "2026-12-18", true)])).toMatchObject({ selected: "b", notice: null });
    expect(choice("2026-12-17", null, [a("x", "2026-12-18")])).toEqual({ options: [], selected: "", notice: null });
  });
  it("abgesagter Termin: wird nicht verknüpft; ist er abgerechnet, geht das Speichern nicht", () => {
    expect(choice("2026-12-18", origin("2026-12-18", { linkable: false })).notice?.text).toBe("Doku wird nicht mit dem Termin vom 18.12.2026 verknüpft.");
    expect(choice("2026-12-18", origin("2026-12-18", { linkable: false, invoiced: true }), [a("y", "2026-12-18")])).toMatchObject({ options: [], notice: { tone: "error" } });
  });
});
