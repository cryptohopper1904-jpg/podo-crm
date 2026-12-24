/**
 * Standardmeldungen von zod auf Deutsch und ohne Technik („Invalid input: expected string, received undefined“).
 * Gilt für jedes Schema ohne eigenen Text; Meldungen am Feld („Nachname fehlt“) haben Vorrang.
 * Geladen beim Serverstart (src/instrumentation.ts) und in den Tests (vitest.setup.ts); die Einstellung liegt bei zod
 * prozessweit (globalThis), gilt also in allen Seiten, Aktionen und Routen.
 */
import { z } from "zod";

type RawIssue = Parameters<NonNullable<NonNullable<Parameters<typeof z.config>[0]>["localeError"]>>[0];

const REQUIRED = "Bitte alle Pflichtangaben ausfüllen.";
const num = (n: unknown) => (typeof n === "number" || typeof n === "bigint" ? n.toLocaleString("de-DE") : String(n));

export function germanIssue(iss: RawIssue): string {
  const missing = iss.input === undefined || iss.input === null || iss.input === "";
  switch (iss.code) {
    case "invalid_type":
      if (missing) return REQUIRED;
      if (iss.expected === "number" || iss.expected === "int") return "Bitte eine Zahl eingeben.";
      if (iss.expected === "date") return "Bitte ein gültiges Datum eingeben.";
      return "Eingabe ungültig.";
    case "too_small":
      if (iss.origin === "string") return missing ? REQUIRED : `Eingabe zu kurz (mindestens ${num(iss.minimum)} Zeichen).`;
      if (iss.origin === "array" || iss.origin === "set") return "Bitte mindestens einen Eintrag auswählen.";
      if (iss.origin === "number" || iss.origin === "int") return iss.inclusive === false ? `Bitte einen Wert über ${num(iss.minimum)} eingeben.` : `Bitte einen Wert ab ${num(iss.minimum)} eingeben.`;
      return "Eingabe ungültig.";
    case "too_big":
      if (iss.origin === "string") return `Eingabe zu lang (höchstens ${num(iss.maximum)} Zeichen).`;
      if (iss.origin === "array" || iss.origin === "set") return `Zu viele Einträge (höchstens ${num(iss.maximum)}).`;
      if (iss.origin === "number" || iss.origin === "int") return iss.inclusive === false ? `Bitte einen Wert unter ${num(iss.maximum)} eingeben.` : `Bitte einen Wert bis höchstens ${num(iss.maximum)} eingeben.`;
      return "Eingabe ungültig.";
    case "invalid_value":
      return "Bitte eine gültige Auswahl treffen.";
    case "invalid_format":
      if (iss.format === "email") return "Bitte eine gültige E-Mail-Adresse eingeben.";
      if (iss.format === "url") return "Bitte eine gültige Internetadresse eingeben.";
      if (iss.format === "uuid" || iss.format === "guid") return "Ungültige Anfrage – bitte die Seite neu laden.";
      if (iss.format === "date" || iss.format === "datetime") return "Bitte ein gültiges Datum eingeben.";
      return missing ? REQUIRED : "Eingabe hat nicht das erwartete Format.";
    default:
      return "Eingabe ungültig.";
  }
}

z.config({ localeError: germanIssue });
