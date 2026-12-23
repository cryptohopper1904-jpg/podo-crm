import { safeEqual } from "./safe-equal";

/**
 * Ersteinrichtung nur mit dem Einmal-Code aus der Server-Konfiguration (SETUP_TOKEN): true = ablehnen.
 * - Code gesetzt: zeitkonstanter Vergleich (kein Rückschluss über die Antwortzeit), leere Eingabe passt nie.
 * - Code nicht gesetzt: in Produktion immer ablehnen (fail closed), in der Entwicklung erlaubt.
 */
export function setupTokenRejected(given: string | null | undefined, expected: string | undefined, nodeEnv: string | undefined): boolean {
  if (expected) return !safeEqual(given, expected);
  return nodeEnv === "production";
}
