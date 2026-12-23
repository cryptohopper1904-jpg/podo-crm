/**
 * Token für den persönlichen iCal-Feed (ausgehend): `<userId>.<HMAC-SHA256(userId|nonce)>` (base64url).
 * - `nonce`: Zufallswert je Person in der Datenbank (users.calendar_feed_nonce). „Link neu erzeugen“ ersetzt ihn – der
 *   alte Link ist sofort ungültig; ohne Wert gibt es keinen Feed. Beim Sperren der Person, Passwortwechsel und
 *   Passwort-Zurücksetzen wird er verworfen.
 * - Schlüssel: aus APP_ENCRYPTION_KEY je Zweck abgeleitet (nicht der Rohschlüssel, der auch für AES-GCM dient).
 * - Ein Datenbank-Abzug allein genügt nicht, um einen Link zu bilden (dafür braucht es zusätzlich den Schlüssel).
 * Kein Login nötig (Kalender-Apps senden keine Cookies), deshalb enthält der Feed keine Patientennamen.
 * Links aus der Zeit vor Migration 0074 (HMAC nur über die Benutzer-ID) gelten nicht mehr.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { loadKey, purposeKey } from "./crypto";

const sign = (userId: string, nonce: string, key: Buffer) => createHmac("sha256", purposeKey("podo:calendar-feed:v2", key)).update(`${userId.toLowerCase()}|${nonce}`).digest("base64url");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NONCE_RE = /^[A-Za-z0-9_-]{32}$/;

/** Neue Zufallskomponente (192 Bit) – in users.calendar_feed_nonce speichern */
export const newCalendarNonce = () => randomBytes(24).toString("base64url");

export function calendarToken(userId: string, nonce: string, key: Buffer = loadKey()): string {
  if (!UUID_RE.test(userId) || !NONCE_RE.test(nonce)) throw new Error("Kalender-Link: ungültige Eingabe");
  return `${userId.toLowerCase()}.${sign(userId, nonce, key)}`;
}

/** Nur die Form prüfen und zerlegen: `<uuid>.<43 Zeichen>` (optional `.ics`). Sagt nichts über die Gültigkeit. */
export function parseCalendarToken(token: string): { userId: string; mac: string } | null {
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})(?:\.ics)?$/i.exec(token ?? "");
  return m ? { userId: m[1].toLowerCase(), mac: m[2] } : null;
}

/** true, wenn `mac` zum aktuellen `nonce` der Person passt (zeitkonstant). Ohne nonce nie. */
export function verifyCalendarMac(parsed: { userId: string; mac: string }, nonce: string | null | undefined, key: Buffer = loadKey()): boolean {
  if (!nonce || !NONCE_RE.test(nonce)) return false;
  const given = Buffer.from(parsed.mac);
  const expected = Buffer.from(sign(parsed.userId, nonce, key));
  return given.length === expected.length && timingSafeEqual(given, expected);
}
