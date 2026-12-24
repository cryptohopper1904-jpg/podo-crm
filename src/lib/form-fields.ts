import { z } from "zod";
import { isValidIsoDate } from "./iso-date";

/**
 * Datumsfeld JJJJ-MM-TT für Formular-Schemas: nur echte Kalendertage (kein 31.02.) – sonst lehnt erst die Datenbank ab
 * und die Person sieht eine Fehlerseite statt einer Meldung.
 */
export const isoDateField = (message = "Datum ungültig", opts: { minYear?: number; maxYear?: number } = {}) =>
  z.string({ error: message }).refine((v) => isValidIsoDate(v, { minYear: opts.minYear ?? 1900, maxYear: opts.maxYear ?? 9999 }), message);

/** Uhrzeit HH:MM, die es gibt (kein 25:70) */
export const timeField = (message = "Uhrzeit ungültig") => z.string({ error: message }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, message);

const orNull = (v: unknown) => (typeof v === "string" ? v.trim() || null : (v ?? null));
/** Länderkennung vor der Postleitzahl weglassen („D-10115“, „DE 10115“ → „10115“) – steht so in älteren Praxisdaten */
const plainZip = (v: unknown) => (typeof v === "string" ? orNull(v.replace(/^\s*DE?[-\s]*(?=\d{5}\s*$)/i, "")) : orNull(v));
/** freiwillige deutsche Postleitzahl; leer → null */
export const optZip = z.preprocess(plainZip, z.string().regex(/^\d{5}$/, "Die Postleitzahl hat 5 Ziffern.").nullable());
/** freiwillige E-Mail-Adresse; leer → null */
export const optEmail = z.preprocess(orNull, z.email("Bitte eine gültige E-Mail-Adresse eingeben.").max(300).nullable());

/** Erste Meldung je Feld – für die Anzeige direkt am Feld */
export function fieldErrorsOf(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of error.issues) {
    const k = typeof i.path[0] === "string" ? i.path[0] : null;
    if (k && !(k in out)) out[k] = i.message;
  }
  return out;
}
