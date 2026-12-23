"use server";

import { after } from "next/server";
import { requestMeta } from "@/lib/auth/session";
import { parseAnfrage, rawValues, type AnfrageFeld, type FeldFehler } from "@/lib/kontakt/anfrage";
import { checkFormToken, formToken } from "@/lib/kontakt/form-token";
import { log } from "@/lib/log";
import { clientKey, ipv6Net48 } from "@/lib/rate-limit";
import { KONTAKT_GLOBAL_KEY, kontaktGlobalLimiter, kontaktLimiter, kontaktNetLimiter, submitContactRequest, warnLimitOnce } from "@/server/kontakt";
import { KONTAKT_FAIL, KONTAKT_FIELDS, KONTAKT_LIMIT, KONTAKT_LIMIT_GESAMT, KONTAKT_OK, KONTAKT_TIMING } from "./texte";

export type KontaktState =
  | {
      ok?: string;
      /** Meldung über dem Formular */
      error?: string;
      /** Meldung je Feld */
      errors?: FeldFehler;
      /** eingegebene Werte (für die erneute Anzeige, auch ohne JavaScript) */
      values?: Record<AnfrageFeld, string>;
      /** Zeitstempel für die nächste Absendung: der mitgeschickte, bei abgelaufenem oder ungültigem ein neuer */
      token?: string;
    }
  | undefined;

/** Grenze erreicht? Meldung für das Formular, sonst null. `count` = diese Anfrage mitzählen. */
function drosselung(meta: Awaited<ReturnType<typeof requestMeta>>, count: boolean): string | null {
  const hit = (l: typeof kontaktLimiter, key: string) => (count ? l.limited(key) : l.exceeded(key));
  const net = ipv6Net48(meta.ip);
  if (hit(kontaktLimiter, clientKey(meta)) || (net && hit(kontaktNetLimiter, net))) return KONTAKT_LIMIT;
  if (hit(kontaktGlobalLimiter, KONTAKT_GLOBAL_KEY)) {
    warnLimitOnce("kontakt.gesamtlimit");
    return KONTAKT_LIMIT_GESAMT;
  }
  return null;
}

/**
 * Kontaktformular der Website (ohne Anmeldung). Reihenfolge: Honeypot → Drosselung → Felder (zod) → Ausfüllzeit →
 * Speichern als Lead (src/server/kontakt.ts) → Antwort → Benachrichtigung des Betreibers (after). Automaten im Honeypot
 * bekommen dieselbe Erfolgsmeldung, es wird nichts gespeichert. Neue, bekannte und gesperrte Adressen bekommen dieselbe
 * Antwort – auch ohne eingerichteten Mailversand.
 */
export async function kontaktAction(_prev: KontaktState, fd: FormData): Promise<KontaktState> {
  const honeypot = fd.get("website");
  if (typeof honeypot === "string" && honeypot.trim()) return { ok: KONTAKT_OK };
  const values = rawValues(fd);
  // Der gültige Zeitstempel geht in jeder Fehlerantwort zurück; sonst fiele das Formular nach einem Feldfehler auf den
  // (womöglich abgelaufenen) Zeitstempel der Seite zurück und ließe sich nie absenden
  const given = fd.get("t");
  const timing = checkFormToken(given);
  const token = typeof given === "string" && (timing === "ok" || timing === "zu-schnell") ? given : formToken();
  const fail = (error: string, errors?: FeldFehler): KontaktState => ({ error, ...(errors ? { errors } : {}), values, token });

  const meta = await requestMeta();
  const gesperrt = drosselung(meta, false);
  if (gesperrt) return fail(gesperrt);
  const parsed = parseAnfrage(values);
  if (!parsed.ok) return fail(KONTAKT_FIELDS, parsed.errors);
  if (timing !== "ok") return fail(KONTAKT_TIMING);
  // erst jetzt zählen: nur Absendungen, die gespeichert würden
  const voll = drosselung(meta, true);
  if (voll) return fail(voll);
  try {
    const { notify } = await submitContactRequest(parsed.data);
    after(notify);
  } catch (e) {
    log.error("kontakt.anfrage_fehlgeschlagen", { error: e });
    return fail(KONTAKT_FAIL);
  }
  return { ok: KONTAKT_OK };
}
