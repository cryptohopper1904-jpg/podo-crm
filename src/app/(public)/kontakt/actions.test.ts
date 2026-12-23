/**
 * Kontaktformular: Spamschutz der Server Action (Honeypot, Feldfehler, Ausfüllzeit, Drosselung, Sperrliste ohne
 * Benachrichtigung) – ohne Datenbank; das Speichern (src/server/kontakt.ts) ist gemockt und wird in kontakt.db.test.ts geprüft.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const submit = vi.fn(async () => ({ outcome: "created", leadId: "x", notified: false }) as { outcome: string; leadId: string | null; notified: boolean });
const meta = vi.fn(async () => ({ ip: "203.0.113.7" as string | null, userAgent: "test" }));
vi.mock("@/lib/auth/session", () => ({ requestMeta: () => meta() }));
vi.mock("@/server/kontakt", async () => {
  const { createRateLimiter } = await import("@/lib/rate-limit");
  return {
    submitContactRequest: (...a: unknown[]) => submit(...(a as [])),
    kontaktLimiter: createRateLimiter({ windowMs: 3600_000, max: 6 }),
    kontaktGlobalLimiter: createRateLimiter({ windowMs: 3600_000, max: 60 }),
    KONTAKT_GLOBAL_KEY: "alle",
  };
});

import { formToken, MIN_FILL_MS } from "@/lib/kontakt/form-token";
import { kontaktAction } from "./actions";
import { KONTAKT_FAIL, KONTAKT_FIELDS, KONTAKT_LIMIT, KONTAKT_OK, KONTAKT_TIMING } from "./texte";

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
    meta.mockResolvedValue({ ip: "203.0.113.7", userAgent: "test" });
    const k = await import("@/server/kontakt");
    k.kontaktLimiter.reset();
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
    const fast = await kontaktAction(undefined, form({}, 500));
    expect(fast).toMatchObject({ error: KONTAKT_TIMING });
    expect(fast?.token).toBeUndefined();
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

  it("Gesamtlimit: höchstens 60 Anfragen je Stunde über alle Anschlüsse", async () => {
    for (let i = 0; i < 60; i++) {
      meta.mockResolvedValue({ ip: `203.0.113.${i}`, userAgent: "test" });
      expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
    }
    meta.mockResolvedValue({ ip: "198.51.100.200", userAgent: "test" });
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_LIMIT });
    expect(submit).toHaveBeenCalledTimes(60);
  });

  it("Sperrliste ohne Benachrichtigung oder Fehler beim Speichern: neutrale Fehlermeldung statt Erfolg", async () => {
    submit.mockResolvedValueOnce({ outcome: "blocked", leadId: null, notified: false });
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_FAIL });
    submit.mockResolvedValueOnce({ outcome: "blocked", leadId: null, notified: true });
    expect(await kontaktAction(undefined, form())).toEqual({ ok: KONTAKT_OK });
    submit.mockRejectedValueOnce(new Error("db weg"));
    expect(await kontaktAction(undefined, form())).toMatchObject({ error: KONTAKT_FAIL });
  });
});
