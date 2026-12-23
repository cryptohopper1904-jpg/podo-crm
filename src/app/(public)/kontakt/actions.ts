"use server";

import { requestMeta } from "@/lib/auth/session";
import { parseAnfrage, rawValues, type AnfrageFeld, type FeldFehler } from "@/lib/kontakt/anfrage";
import { checkFormToken, formToken } from "@/lib/kontakt/form-token";
import { log } from "@/lib/log";
import { clientKey } from "@/lib/rate-limit";
import { KONTAKT_GLOBAL_KEY, kontaktGlobalLimiter, kontaktLimiter, submitContactRequest } from "@/server/kontakt";
import { KONTAKT_FAIL, KONTAKT_FIELDS, KONTAKT_LIMIT, KONTAKT_OK, KONTAKT_TIMING } from "./texte";

export type KontaktState =
  | {
      ok?: string;
      /** Meldung über dem Formular */
      error?: string;
      /** Meldung je Feld */
      errors?: FeldFehler;
      /** eingegebene Werte (für die erneute Anzeige, auch ohne JavaScript) */
      values?: Record<AnfrageFeld, string>;
      /** neuer Zeitstempel, wenn der alte abgelaufen oder ungültig war */
      token?: string;
    }
  | undefined;

/**
 * Kontaktformular der Website (ohne Anmeldung). Reihenfolge: Honeypot → Drosselung → Felder (zod) → Ausfüllzeit →
 * Speichern als Lead (src/server/kontakt.ts). Automaten im Honeypot bekommen dieselbe Erfolgsmeldung, es wird nichts
 * gespeichert. Fehlermeldungen nennen nie, ob eine Adresse schon bekannt ist oder auf der Sperrliste steht.
 */
export async function kontaktAction(_prev: KontaktState, fd: FormData): Promise<KontaktState> {
  const honeypot = fd.get("website");
  if (typeof honeypot === "string" && honeypot.trim()) return { ok: KONTAKT_OK };
  const values = rawValues(fd);
  const key = clientKey(await requestMeta());
  if (kontaktLimiter.exceeded(key) || kontaktGlobalLimiter.exceeded(KONTAKT_GLOBAL_KEY)) return { error: KONTAKT_LIMIT, values };
  const parsed = parseAnfrage(values);
  if (!parsed.ok) return { error: KONTAKT_FIELDS, errors: parsed.errors, values };
  const timing = checkFormToken(fd.get("t"));
  if (timing !== "ok") return { error: KONTAKT_TIMING, values, ...(timing === "zu-schnell" ? {} : { token: formToken() }) };
  // erst jetzt zählen: nur Absendungen, die gespeichert würden
  if (kontaktLimiter.limited(key) || kontaktGlobalLimiter.limited(KONTAKT_GLOBAL_KEY)) return { error: KONTAKT_LIMIT, values };
  try {
    const r = await submitContactRequest(parsed.data);
    // Sperrliste und keine Benachrichtigung möglich: Die Anfrage liegt nirgends vor – nicht als Erfolg melden
    if (r.outcome === "blocked" && !r.notified) return { error: KONTAKT_FAIL, values };
  } catch (e) {
    log.error("kontakt.anfrage_fehlgeschlagen", { error: e });
    return { error: KONTAKT_FAIL, values };
  }
  return { ok: KONTAKT_OK };
}
