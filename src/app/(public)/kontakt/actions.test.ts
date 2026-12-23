/**
 * Kontaktformular: Spamschutz der Server Action (Honeypot, Feldfehler, Ausfüllzeit, Drosselung) und gleiche Antwort für
 * neue, bekannte und gesperrte Adressen – ohne Datenbank; das Speichern (src/server/kontakt.ts) ist gemockt und wird in
 * src/server/__tests__/kontakt-suite.ts (eingebunden in src/server/vertrieb.db.test.ts) geprüft.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Result = { outcome: string; leadId: string | null; notify: () => Promise<boolean> };
const submit = vi.fn(async (): Promise<Result> => ({ outcome: "created", leadId: "x", notify: async () => false }));
const warned = vi.fn();
/** mit after() eingeplante Aufgaben – laufen erst nach der Antwort */
const afterTasks: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (t: () => unknown) => void afterTasks.push(t) }));
const meta = vi.fn(async () => ({ ip: "203.0.113.7" as string | null, userAgent: "test" }));
vi.mock("@/lib/auth/session", () => ({ requestMeta: () => meta() }));
vi.mock("@/server/kontakt", async () => {
  const { createRateLimiter } = await import("@/lib/rate-limit");
  return {
    submitContactRequest: (...a: unknown[]) => submit(...(a as [])),
    kontaktLimiter: createRateLimiter({ windowMs: 3600_000, max: 6 }),
    kontaktNetLimiter: createRateLimiter({ windowMs: 3600_000, max: 12 }),
    kontaktGlobalLimiter: createRateLimiter({ windowMs: 3600_000, max: 300 }),
    warnLimitOnce: (e: string) => warned(e),
    KONTAKT_GLOBAL_KEY: "alle",
  };
});

import { formToken, MIN_FILL_MS } from "@/lib/kontakt/form-token";
import { kontaktAction } from "./actions";
import { KONTAKT_FAIL, KONTAKT_FIELDS, KONTAKT_LIMIT, KONTAKT_LIMIT_GESAMT, KONTAKT_OK, KONTAKT_OK_TITLE, KONTAKT_TIMING } from "./texte";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

function form(over: Record<string, string> = {}, ageMs = MIN_FILL_MS + 1000) {
  const fd = new FormData();
  const values = { praxis: "Podologie Muster", name: "Erika Muster", email: "praxis@muster.example", wunsch: "testzugang", t: formToken(Date.now() - ageMs), ...over };
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}

describe("Kontaktformular: Server Action", () => {
  beforeEach(async () => {
    submit.mockClear();
    warned.mockClear();
    afterTasks.length = 0;
    meta.mockResolvedValue({ ip: "203.0.113.7", userAgent: "test" });
    const k = await import("@/server/kontakt");
    k.kontaktLimiter.reset();
    k.kontaktNetLimiter.reset();
    k.kontaktGlobalLimiter.reset();
  });

  it("gültige Anfrage wird gespeichert und bestätigt", async () => {
    expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]).toMatchObject([{ praxis: "Podologie Muster", email: "praxis@muster.example", wunsch: "testzugang", werbung: false }]);
  });

  it("Honeypot gefüllt: gleiche Erfolgsmeldung, aber nichts gespeichert", async () => {
    expect(await kontaktAction(undefined, form({ website: "https://spam.example" }))).toEqual({ ok: KONTAKT_OK });
    expect(submit).not.toHaveBeenCalled();
  });

  it("Feldfehler: Meldung je Feld, Werte bleiben erhalten, nichts gespeichert", async () => {
    const r = await kontaktAction(undefined, form({ email: "kein-mail", praxis: "" }));
    expect(r?.error).toBe(KONTAKT_FIELDS);
    expect(r?.errors).toMatchObject({ email: "Bitte eine gültige E-Mail-Adresse angeben.", praxis: "Bitte den Namen Ihrer Praxis angeben." });
    expect(r?.values).toMatchObject({ name: "Erika Muster", email: "kein-mail" });
    expect(submit).not.toHaveBeenCalled();
  });

  it("zu schnell abgeschickt, ohne oder mit abgelaufenem Zeitstempel: nichts gespeichert", async () => {
    const early = form({}, 500);
    const fast = await kontaktAction(undefined, early);
    expect(fast).toMatchObject({ error: KONTAKT_TIMING });
    expect(fast?.token).toBe(early.get("t")); // gültiger Zeitstempel bleibt
    const none = await kontaktAction(undefined, form({ t: "" }));
    expect(none).toMatchObject({ error: KONTAKT_TIMING });
    expect(none?.token).toMatch(/^\d+\.[\w-]{22}$/);
    expect(await kontaktAction(undefined, form({}, 13 * 3600_000))).toMatchObject({ error: KONTAKT_TIMING });
    expect(submit).not.toHaveBeenCalled();
  });

  it("Drosselung je Anschluss: nach 6 angenommenen Anfragen in einer Stunde ist Schluss – andere Anschlüsse nicht betroffen", async () => {
    for (let i = 0; i < 6; i++) expect(await kontaktAction(undefined, form({ email: `p${i}@muster.example` }))).toEqual({ ok: KONTAKT_OK });
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_LIMIT });
    expect(submit).toHaveBeenCalledTimes(6);
    // Feldfehler zählen nicht mit und geben bei erreichtem Limit ebenfalls nur die Limit-Meldung
    expect(await kontaktAction(undefined, form({ email: "x" }))).toMatchObject({ error: KONTAKT_LIMIT });
    meta.mockResolvedValue({ ip: "198.51.100.9", userAgent: "test" });
    expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
  });

  it("ohne verlässliche IP gilt das halbe Limit", async () => {
    meta.mockResolvedValue({ ip: null, userAgent: "bot" });
    for (let i = 0; i < 3; i++) expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_LIMIT });
  });

  it("IPv6: höchstens 12 Anfragen je Stunde aus einem /48, auch mit wechselnden /64", async () => {
    for (let i = 0; i < 12; i++) {
      meta.mockResolvedValue({ ip: `2001:db8:1:${i}::1`, userAgent: "test" });
      expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
    }
    meta.mockResolvedValue({ ip: "2001:db8:1:ffff::1", userAgent: "test" });
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_LIMIT });
    meta.mockResolvedValue({ ip: "2001:db8:2:1::1", userAgent: "test" });
    expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
  });

  it("Gesamtlimit: höchstens 300 Anfragen je Stunde über alle Anschlüsse – eigene Meldung und Warnung", async () => {
    for (let i = 0; i < 300; i++) {
      meta.mockResolvedValue({ ip: `10.0.${i >> 8}.${i & 255}`, userAgent: "test" });
      expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
    }
    expect(warned).not.toHaveBeenCalled();
    meta.mockResolvedValue({ ip: "198.51.100.200", userAgent: "test" });
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_LIMIT_GESAMT });
    expect(warned).toHaveBeenCalledWith("kontakt.gesamtlimit");
    expect(submit).toHaveBeenCalledTimes(300);
  });

  it("neue, bekannte und gesperrte Adresse: gleiche Antwort – mit und ohne Mailversand", async () => {
    expect(`${KONTAKT_OK_TITLE} ${KONTAKT_OK}`).toBe(
      "Danke – Ihre Anfrage ist angekommen. Wir melden uns bei Ihnen: bei einer Rückrufbitte telefonisch, sonst per E-Mail. Falls Sie innerhalb von zwei Werktagen nichts hören, schreiben Sie uns bitte direkt (Kontakt im Impressum).",
    );
    let n = 0;
    for (const outcome of ["created", "merged", "blocked"]) {
      for (const sent of [true, false]) {
        meta.mockResolvedValue({ ip: `203.0.113.${n++}`, userAgent: "test" });
        submit.mockResolvedValueOnce({ outcome, leadId: outcome === "blocked" ? null : "x", notify: async () => sent });
        expect(await kontaktAction(undefined, form()), `${outcome}/${sent}`).toEqual({ ok: KONTAKT_OK });
      }
    }
  });

  it("Benachrichtigung läuft erst nach der Antwort (after)", async () => {
    const notify = vi.fn(async () => true);
    submit.mockResolvedValueOnce({ outcome: "created", leadId: "x", notify });
    expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
    expect(notify).not.toHaveBeenCalled();
    expect(afterTasks).toHaveLength(1);
    await afterTasks[0]();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("Fehler beim Speichern: neutrale Fehlermeldung statt Erfolg", async () => {
    submit.mockRejectedValueOnce(new Error("db weg"));
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_FAIL });
    expect(afterTasks).toHaveLength(0);
  });

  it("drei Absendungen: abgelaufener Zeitstempel → Feldfehler → Erfolg, ohne in eine Schleife zu geraten", async () => {
    vi.useFakeTimers();
    try {
      const page = formToken(Date.now() - 13 * 3600_000); // Seite war lange offen
      const first = await kontaktAction(undefined, form({ t: page }));
      expect(first).toMatchObject({ error: KONTAKT_TIMING });
      expect(first?.token).not.toBe(page);
      vi.advanceTimersByTime(MIN_FILL_MS + 1000);
      const second = await kontaktAction(first, form({ t: first!.token!, email: "x" }));
      expect(second).toMatchObject({ error: KONTAKT_FIELDS, token: first!.token });
      expect(await kontaktAction(second, form({ t: second!.token! }))).toEqual({ ok: KONTAKT_OK });
    } finally {
      vi.useRealTimers();
    }
  });
});
