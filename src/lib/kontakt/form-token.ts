/**
 * Zeitstempel des Kontaktformulars gegen Automaten: Die Seite liefert beim Aufruf „<ms>.<HMAC>“ in einem versteckten
 * Feld; beim Absenden muss das Formular mindestens MIN_FILL_MS und höchstens MAX_AGE_MS alt sein. Der Schlüssel wird
 * aus APP_ENCRYPTION_KEY abgeleitet (eigener Zweck) – der Zeitstempel lässt sich also nicht frei wählen.
 * Kein Fremddienst, kein Cookie, keine personenbezogenen Daten.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { loadKey } from "../crypto";

export const MIN_FILL_MS = 3_000;
export const MAX_AGE_MS = 12 * 3600_000;

const mac = (ts: string, key: Buffer) =>
  createHmac("sha256", createHmac("sha256", key).update("podo:kontakt:form:v1").digest()).update(ts).digest().subarray(0, 16);

export function formToken(now = Date.now(), key: Buffer = loadKey()): string {
  const ts = String(Math.floor(now));
  return `${ts}.${mac(ts, key).toString("base64url")}`;
}

export type TokenCheck = "ok" | "ungueltig" | "zu-schnell" | "abgelaufen";

export function checkFormToken(token: unknown, now = Date.now(), key: Buffer = loadKey()): TokenCheck {
  const m = typeof token === "string" ? /^(\d{10,16})\.([A-Za-z0-9_-]{22})$/.exec(token) : null;
  if (!m) return "ungueltig";
  const given = Buffer.from(m[2], "base64url");
  if (given.length !== 16 || !timingSafeEqual(given, mac(m[1], key))) return "ungueltig";
  const age = now - Number(m[1]);
  if (age < MIN_FILL_MS) return "zu-schnell";
  if (age > MAX_AGE_MS) return "abgelaufen";
  return "ok";
}
