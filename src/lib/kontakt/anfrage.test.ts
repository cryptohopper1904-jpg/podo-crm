import { describe, expect, it } from "vitest";
import { anfrageMeta, anfrageZeilen, KONTAKT_SOURCE, MAX, parseAnfrage, rawValues, WERBUNG_UNBESTAETIGT, WERBUNG_WORTLAUT } from "./anfrage";
import { checkFormToken, formToken, MAX_AGE_MS, MIN_FILL_MS } from "./form-token";

const ok = { praxis: "Podologie Muster", name: "Erika Muster", email: "Praxis@Muster.example", telefon: "", behandler: "2-3", software: "pododesk", kasse: "ja", wunsch: "vorfuehrung", nachricht: "Bitte um einen Termin.", werbung: "" };

describe("Kontaktformular: Validierung (zod)", () => {
  it("gültige Anfrage: Werte bereinigt, E-Mail klein, Kästchen standardmäßig aus", () => {
    const r = parseAnfrage(ok);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toMatchObject({ praxis: "Podologie Muster", email: "praxis@muster.example", telefon: null, behandler: "2-3", wunsch: "vorfuehrung", werbung: false });
  });

  it("Pflichtfelder: Praxis, Name, E-Mail und Wunsch – je Feld eine Meldung", () => {
    const r = parseAnfrage({ ...ok, praxis: " ", name: "", email: "kein-mail", wunsch: "" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.keys(r.errors).sort()).toEqual(["email", "name", "praxis", "wunsch"]);
    expect(r.errors.email).toBe("Bitte eine gültige E-Mail-Adresse angeben.");
    expect(r.errors.praxis).toBe("Bitte den Namen Ihrer Praxis angeben.");
  });

  it("Längengrenzen aller Felder", () => {
    const r = parseAnfrage({ ...ok, praxis: "x".repeat(MAX.praxis + 1), name: "y".repeat(MAX.name + 1), email: `${"a".repeat(250)}@x.example`, telefon: "0".repeat(MAX.telefon + 1), nachricht: "z".repeat(MAX.nachricht + 1) });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.keys(r.errors).sort()).toEqual(["email", "nachricht", "name", "praxis", "telefon"]);
  });

  it("unbekannte Auswahlwerte werden abgelehnt, leere sind erlaubt", () => {
    expect(parseAnfrage({ ...ok, behandler: "99" }).ok).toBe(false);
    expect(parseAnfrage({ ...ok, software: "<script>" }).ok).toBe(false);
    expect(parseAnfrage({ ...ok, wunsch: "kaufen" }).ok).toBe(false);
    const r = parseAnfrage({ ...ok, behandler: "", software: "", kasse: "" });
    expect(r.ok && r.data).toMatchObject({ behandler: null, software: null, kasse: null });
  });

  it("Steuerzeichen und Zeilenumbrüche in einzeiligen Feldern werden entfernt (keine Kopfzeilen-Einschleusung)", () => {
    const r = parseAnfrage({ ...ok, praxis: "Praxis\r\nBcc: x@y.example", name: "Erika\u0000 Muster", email: "a@b.example\nBcc: c@d.example" });
    expect(r.ok).toBe(false); // E-Mail mit Zusatz ist ungültig
    const r2 = parseAnfrage({ ...ok, praxis: "Praxis\r\nBcc: x", name: "Erika\u0000 Muster" });
    expect(r2.ok && r2.data.praxis).toBe("Praxis Bcc: x");
    expect(r2.ok && r2.data.name).toBe("Erika Muster");
  });

  it("Praxis und Name: keine Internetadressen, Platzhalter oder unsichtbaren Zeichen – mit verständlicher Meldung", () => {
    const fehler = (v: string) => {
      const p = parseAnfrage({ ...ok, praxis: v });
      const n = parseAnfrage({ ...ok, name: v });
      return [p.ok ? null : p.errors.praxis, n.ok ? null : n.errors.name];
    };
    for (const v of ["Gewinn https://x.example", "Praxis WWW.x.example", "ftp://x"]) expect(fehler(v), v).toEqual(Array(2).fill("Bitte hier keine Internetadresse eintragen."));
    expect(fehler("Praxis {{code}}")).toEqual(Array(2).fill("Bitte keine doppelten geschweiften Klammern verwenden."));
    for (const c of ["\u200b", "\u202e", "\u00ad", "\ufeff", "\u2028", "\u2029"]) {
      for (const f of fehler(`Praxis${c}Muster`)) expect(f, c.charCodeAt(0).toString(16)).toMatch(/unsichtbare Zeichen/);
    }
    expect(fehler("Fußpflege & Podologie Dr. O’Neill-Müller {Mitte}")).toEqual([null, null]);
  });

  it("Telefon: freiwillig, aber Pflicht beim Rückrufwunsch; nur Telefonzeichen", () => {
    const r = parseAnfrage({ ...ok, wunsch: "rueckruf" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.telefon).toBe("Für einen Rückruf brauchen wir Ihre Telefonnummer.");
    expect(parseAnfrage({ ...ok, wunsch: "rueckruf", telefon: "+49 (0)30 123456-7" }).ok).toBe(true);
    expect(parseAnfrage({ ...ok, telefon: "ruf mich an" }).ok).toBe(false);
  });

  it("Kästchen für Neuigkeiten: nur ausdrücklich gesetzt", () => {
    expect(parseAnfrage({ ...ok, werbung: "on" })).toMatchObject({ ok: true, data: { werbung: true } });
    expect(parseAnfrage({ ...ok, werbung: "nein" })).toMatchObject({ ok: true, data: { werbung: false } });
    expect(parseAnfrage({ ...ok, werbung: undefined })).toMatchObject({ ok: true, data: { werbung: false } });
  });

  it("rawValues kürzt überlange Eingaben vor der erneuten Anzeige", () => {
    const fd = new FormData();
    fd.set("praxis", "p".repeat(5000));
    fd.set("nachricht", "n".repeat(50_000));
    const v = rawValues(fd);
    expect(v.praxis).toHaveLength(MAX.praxis);
    expect(v.nachricht).toHaveLength(MAX.nachricht);
    expect(v.email).toBe("");
  });

  it("Verlaufszeilen: Rückrufbitte ist keine Werbe-Einwilligung, das Kästchen nur ein unbestätigter Wunsch", () => {
    const r = parseAnfrage({ ...ok, wunsch: "rueckruf", telefon: "030 1234567" });
    if (!r.ok) throw new Error("ungültig");
    const zeilen = anfrageZeilen(anfrageMeta(r.data));
    expect(zeilen).toContain("Wunsch: Rückruf");
    expect(zeilen).toContain("Rückrufbitte unter: 030 1234567 (keine Einwilligung in Werbeanrufe)");
    expect(zeilen.at(-1)).toBe("Neuigkeiten per E-Mail: nein (keine Werbe-Einwilligung)");
    expect(anfrageMeta(r.data).werbung).toBeNull();
    // Kästchen: nur Wunsch mit Wortlaut und Zeitpunkt, nie als Einwilligung bezeichnet
    const at = new Date("2026-12-23T10:00:00Z");
    const m = anfrageMeta({ ...r.data, werbung: true }, at);
    expect(m.werbung).toEqual({ wortlaut: WERBUNG_WORTLAUT, zeitpunkt: at.toISOString() });
    expect(anfrageZeilen(m).at(-1)).toBe(WERBUNG_UNBESTAETIGT);
    expect(anfrageZeilen(m, { ohneNeuigkeiten: true }).join()).not.toContain("Neuigkeiten");
    expect(KONTAKT_SOURCE).toBe("Kontaktformular Website");
  });
});

describe("Kontaktformular: Mindest-Ausfüllzeit (signierter Zeitstempel)", () => {
  const key = Buffer.alloc(32, 3);
  const t0 = 1_800_000_000_000;

  it("zu schnell, in Ordnung, abgelaufen", () => {
    const token = formToken(t0, key);
    expect(checkFormToken(token, t0 + MIN_FILL_MS - 1, key)).toBe("zu-schnell");
    expect(checkFormToken(token, t0 + MIN_FILL_MS, key)).toBe("ok");
    expect(checkFormToken(token, t0 + MAX_AGE_MS, key)).toBe("ok");
    expect(checkFormToken(token, t0 + MAX_AGE_MS + 1, key)).toBe("abgelaufen");
  });

  it("fehlend, verändert oder mit anderem Schlüssel signiert: ungültig", () => {
    const token = formToken(t0, key);
    expect(checkFormToken(null, t0 + 5000, key)).toBe("ungueltig");
    expect(checkFormToken("", t0 + 5000, key)).toBe("ungueltig");
    expect(checkFormToken(`${t0 - 60_000}.${token.split(".")[1]}`, t0 + 5000, key)).toBe("ungueltig"); // Zeitstempel vordatiert
    expect(checkFormToken(token, t0 + 5000, Buffer.alloc(32, 4))).toBe("ungueltig");
    expect(checkFormToken(`${t0}.AAAAAAAAAAAAAAAAAAAAAA`, t0 + 5000, key)).toBe("ungueltig");
  });
});
