import { describe, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import { NOTHING_SAVED, SAVE_UNCLEAR, submitLock, withConnection } from "./forms";
import { issueBlockedReason } from "./invoice-blocked";
import { formInputHash } from "./records";
import { appointmentCount, newMessagesHint, todayFocus } from "./today-focus";
import { formSignature, onlyHashChanged, replacesPage } from "./unsaved";

const at = (t: string) => new Date(`2026-12-24T${t}:00Z`);
const appt = (id: string, from: string, to: string, status = "planned", therapistId: string | null = "ich") => ({ a: { id, startsAt: at(from), endsAt: at(to), status, therapistId } });
const focus = (rows: ReturnType<typeof appt>[], now: string) => {
  const f = todayFocus(rows, at(now), "ich");
  return f ? `${f.kind}:${f.row.a.id}` : null;
};

describe("Heute: aktueller bzw. nächster Termin", () => {
  const rows = [appt("a", "08:00", "08:45", "done"), appt("b", "09:00", "09:45"), appt("c", "10:00", "10:45", "confirmed")];
  it("laufender Termin vor dem nächsten", () => expect(focus(rows, "09:10")).toBe("now:b"));
  it("in der Pause der nächste", () => expect(focus(rows, "09:50")).toBe("next:c"));
  it("nach dem letzten Termin keiner", () => expect(focus(rows, "11:00")).toBeNull());
  it("erledigte, abgesagte und nicht erschienene zählen nicht", () => expect(focus([appt("a", "09:00", "09:45", "cancelled"), appt("b", "09:00", "09:45", "no_show"), appt("c", "09:00", "09:45", "done")], "09:10")).toBeNull());
  it("eigener Termin vor dem laufenden einer Kollegin", () => expect(focus([appt("k", "09:00", "09:45", "planned", "kollegin"), appt("e", "10:00", "10:45")], "09:10")).toBe("next:e"));
  it("ohne eigene Termine (Empfang) zählt die ganze Praxis", () => expect(focus([appt("k", "09:00", "09:45", "planned", "kollegin")], "09:10")).toBe("now:k"));
  it("überschneiden sich zwei, gilt der zuletzt begonnene", () => expect(focus([appt("a", "09:00", "10:00"), appt("b", "09:30", "10:15")], "09:40")).toBe("now:b"));
});

describe("Kurze Texte", () => {
  it("Neue Nachrichten: KI-Vorschlag nur, wenn es einen gibt", () => {
    expect(newMessagesHint(0, 0)).toBe("nichts Neues");
    expect(newMessagesHint(3, 0)).toBe("im Posteingang");
    expect(newMessagesHint(3, 2)).toBe("2 mit KI-Antwortvorschlag");
    expect(newMessagesHint(1, 1)).toBe("mit KI-Antwortvorschlag");
  });
  it("Einzahl und Mehrzahl", () => expect([0, 1, 2].map(appointmentCount)).toEqual(["0 Termine", "1 Termin", "2 Termine"]));
});

describe("Rechnung ausstellen: Grund am gesperrten Knopf", () => {
  const ok = { ofDoc: "der Rechnung", loadingReceiver: false, missingPracticeData: [], alreadyBilled: false, totalCents: 4500, productError: false, needsConfirm: false, openAfterDepositsCents: 4500, duplicateUnconfirmed: false };
  it("alles da: kein Grund", () => expect(issueBlockedReason(ok)).toBeNull());
  it.each([
    [{ loadingReceiver: true }, /Rechnungsempfänger wird noch geladen/],
    [{ alreadyBilled: true }, /schon abgerechnet/],
    [{ totalCents: 0, openAfterDepositsCents: 0 }, /fehlt noch eine Leistung/],
    [{ productError: true }, /Produkten/],
    [{ needsConfirm: true }, /Heilbehandlung/],
    [{ openAfterDepositsCents: -1 }, /höher als der Betrag der Rechnung/],
    [{ duplicateUnconfirmed: true }, /trotz des ähnlichen Belegs/],
  ])("%j", (patch, text) => expect(issueBlockedReason({ ...ok, ...patch })).toMatch(text));
});

describe("submitLock: kein doppeltes Absenden trotz aria-disabled", () => {
  const event = () => ({ preventDefault: vi.fn() }) as unknown as FormEvent<HTMLFormElement>;
  it("verwirft jedes weitere Absenden, bis die Aktion fertig ist", () => {
    const lock = submitLock();
    const send = vi.fn();
    const submit = lock.wrap(send);
    submit(event());
    const second = event();
    submit(second); // Doppelklick, bevor React den Stand kennt
    lock.sync(false);
    submit(event());
    lock.sync(true);
    submit(event());
    expect(send).toHaveBeenCalledTimes(1);
    expect(second.preventDefault).toHaveBeenCalled();
    lock.sync(false);
    submit(event());
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("Rückfrage bei ungespeicherten Eingaben", () => {
  const click = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  const link = (href: string, o = {}) => ({ href, target: "", download: false, ...o });
  const here = "https://praxis.test/kunden/1/doku/neu?termin=2";
  it("nur Links, die diese Seite ersetzen", () => {
    expect(replacesPage(link("https://praxis.test/heute"), here, click)).toBe(true);
    expect(replacesPage(link(`${here}#befund`), here, click)).toBe(false);
    expect(replacesPage(link("https://praxis.test/heute", { target: "_blank" }), here, click)).toBe(false);
    expect(replacesPage(link("https://praxis.test/a.pdf", { download: true }), here, click)).toBe(false);
    expect(replacesPage(link("tel:030123"), here, click)).toBe(false);
    expect(replacesPage(link("https://praxis.test/heute"), here, { ...click, ctrlKey: true })).toBe(false);
  });
  it("erkennt geänderte Felder und Dateien", () => {
    const a = formSignature([["befund", "x"]]);
    expect(formSignature([["befund", "x"]])).toBe(a);
    expect(formSignature([["befund", "y"]])).not.toBe(a);
    expect(formSignature([["f", new File(["1"], "a.jpg")]])).not.toBe(formSignature([["f", new File([], "")]]));
  });
});

describe("Verbindungsabbruch beim Speichern", () => {
  const fail = (e: unknown) => withConnection<{ error?: string } | undefined>(async () => { throw e; });
  it("Netzfehler werden zur Meldung: offline sicher nichts gespeichert, sonst Ausgang offen", async () => {
    for (const e of [new TypeError("Failed to fetch"), new TypeError("NetworkError when attempting to fetch resource."), new TypeError("Load failed"), new TypeError("network error"), new Error("Connection closed."), new Error("An unexpected response was received from the server.")]) {
      expect(await fail(e)(undefined, new FormData()), e.message).toEqual({ error: SAVE_UNCLEAR });
    }
    vi.stubGlobal("navigator", { onLine: false });
    expect(await fail(new TypeError("Failed to fetch"))(undefined, new FormData())).toEqual({ error: NOTHING_SAVED });
    vi.unstubAllGlobals();
  });
  it("Rückfragen aus dem letzten Stand bleiben, die alte Erfolgsmeldung nicht", async () => {
    const run = withConnection<{ error?: string; ok?: string; conflict?: boolean } | undefined>(async () => { throw new TypeError("Failed to fetch"); });
    expect(await run({ ok: "Gespeichert.", conflict: true }, new FormData())).toEqual({ error: SAVE_UNCLEAR, conflict: true });
  });
  it("Meldungen an einzelnen Feldern aus dem letzten Versuch verschwinden, Rückfragen bleiben", async () => {
    const run = withConnection<{ error?: string; field?: string; fieldErrors?: Record<string, string>; duplicates?: string[] } | undefined>(async () => { throw new TypeError("Failed to fetch"); });
    const res = await run({ error: "Uhrzeit fehlt", field: "hba1c", fieldErrors: { time: "Uhrzeit fehlt" }, duplicates: ["d"] }, new FormData());
    expect(res).toEqual({ error: SAVE_UNCLEAR, duplicates: ["d"] });
  });
  it("Weiterleitungen, Anwendungs- und Programmfehler gehen unverändert durch", async () => {
    for (const e of [Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/x;303;" }), Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }), new TypeError("x is not a function"), new Error("Keine Berechtigung")]) {
      await expect(fail(e)(undefined, new FormData())).rejects.toBe(e);
    }
  });
});

describe("formInputHash: erneutes Absenden der Doku erkennt jede Änderung", () => {
  const base: Record<string, string> = {
    recordId: "k1", confirm: "on", patientId: "p", appointmentId: "t1", treatedOn: "2026-12-24", prescriptionId: "v1", frequencyDeviationNote: "Absprache", findings: "Zeile 1\r\nZeile 2", servicesText: "PK",
    material: "M", reaction: "R", recommendation: "E", sterileBatchCode: "C1", footPoints: "[]", mediaIds: "[]", serviceIds: "[]", missingPhotoReason: "Kamera", aiAssisted: "0", braceAction: "set", braceEpisodeId: "s1",
    braceSide: "left", braceToe: "1", braceStage: "2", braceType: "3TO", braceChange: "Wechsel", signatureData: "bild", signerName: "Name", signerRole: "self", paperSigned: "1", spaeterNeu: "x",
  };
  const hash = (over: Record<string, string> = {}) => formInputHash(Object.entries({ ...base, ...over }), ["recordId", "confirm"]);
  it("gleich bei Reihenfolge, Zeilenenden, leeren Feldern und Kennung", () => {
    expect(formInputHash(Object.entries(base).reverse(), ["recordId", "confirm"])).toBe(hash());
    expect(hash({ findings: " Zeile 1\nZeile 2 ", leer: "", $ACTION_ID_1: "", recordId: "k2" })).toBe(hash());
  });
  it.each(Object.keys(base).filter((k) => k !== "recordId" && k !== "confirm"))("Änderung an „%s“", (k) => {
    expect(hash({ [k]: `${base[k]}9` })).not.toBe(hash());
    expect(hash({ [k]: "" })).not.toBe(hash());
  });
  it("„ohne Termin“ statt Termin", () => expect(hash({ appointmentId: "", withoutAppointment: "1" })).not.toBe(hash()));
});

describe("onlyHashChanged", () => {
  it("nur eine andere Sprungmarke derselben Seite zählt", () => {
    expect(onlyHashChanged("https://x/a?b=1", "https://x/a?b=1#inhalt")).toBe(true);
    expect(onlyHashChanged("https://x/a", "https://x/a")).toBe(false);
    expect(onlyHashChanged("https://x/a", "https://x/b#inhalt")).toBe(false);
  });
});
