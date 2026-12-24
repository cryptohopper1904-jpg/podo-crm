import { describe, expect, it, vi } from "vitest";
import { BOOKING_UNCLEAR, bookingRequest } from "./booking";
import { NOTHING_SAVED } from "./forms";
import { REQUEST_ID } from "./request-id";

type S = { error?: string; ok?: string; link?: object; duplicate?: object } | undefined;

describe("Buchungsformular: feste Kennung bis zur Bestätigung", () => {
  /** schickt nacheinander ab; jeder Schritt ist das Ergebnis oder der Fehler der Server Action */
  const setup = () => {
    const ids: string[] = [];
    const request = bookingRequest();
    const send = async (answer: S | Error, prev: S = undefined) =>
      request<S>(async (_, f) => {
        ids.push(String(f.get("requestId")));
        if (answer instanceof Error) throw answer;
        return answer;
      })(prev, new FormData());
    return { ids, send };
  };
  const lost = new TypeError("Failed to fetch");

  it("bleibt nach Abbruch und Fehlermeldung gleich, wechselt nach der Bestätigung", async () => {
    const { ids, send } = setup();
    await send(lost);
    await send({ error: "Betrag fehlt" });
    await send({ ok: "Gebucht." });
    await send({ ok: "Gebucht." });
    expect(ids[0]).toMatch(REQUEST_ID);
    expect([ids[1], ids[2]]).toEqual([ids[0], ids[0]]);
    expect(ids[3]).not.toBe(ids[0]);
  });

  it("Weiterleitung nach dem Buchen zählt als Bestätigung und geht durch, andere Fehler nicht", async () => {
    const { ids, send } = setup();
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/rechnungen/1;303;" });
    const crash = Object.assign(new Error("Server"), { digest: "123" });
    await expect(send(crash)).rejects.toBe(crash);
    await expect(send(redirect)).rejects.toBe(redirect);
    await send({ ok: "x" });
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("offline: „nichts gespeichert“ nur, solange kein Versuch ohne Antwort blieb", async () => {
    const { send } = setup();
    vi.stubGlobal("navigator", { onLine: false });
    expect(await send(lost)).toEqual({ error: NOTHING_SAVED });
    vi.stubGlobal("navigator", { onLine: true });
    expect(await send(lost)).toEqual({ error: BOOKING_UNCLEAR });
    vi.stubGlobal("navigator", { onLine: false });
    expect(await send(lost)).toEqual({ error: BOOKING_UNCLEAR });
    await send({ ok: "Gebucht." });
    expect(await send(lost)).toEqual({ error: NOTHING_SAVED });
    vi.unstubAllGlobals();
  });

  it("Rückfrage bleibt, Link der alten Meldung nicht", async () => {
    const { send } = setup();
    expect(await send(lost, { error: "schon abgerechnet", duplicate: { id: "1" }, link: { href: "/x" } })).toEqual({ error: BOOKING_UNCLEAR, duplicate: { id: "1" } });
  });
});
