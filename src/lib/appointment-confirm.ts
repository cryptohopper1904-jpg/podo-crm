/**
 * Unbestätigte Termine: Online-Buchung und KI-Telefon merken Termine nur vor. Die Praxis ordnet die Person zu und
 * bestätigt den Termin. Rein (ohne DB), auch im Browser nutzbar.
 */
import { isSpecialOrForeignNumber, telHref } from "./website";

export const UNCONFIRMED_SOURCES: readonly string[] = ["online", "voice_agent"];

/** Muss dieser Termin noch bestätigt werden? (geplant und aus Online-Buchung bzw. KI-Telefon) */
export function needsConfirmation(a: { status: string; source: string }): boolean {
  return a.status === "planned" && UNCONFIRMED_SOURCES.includes(a.source);
}

/** Kontakt aus der Akte – PodoHero verschickt beim Bestätigen nichts, die Praxis meldet sich selbst */
export type ConfirmContact = { phone: string | null; email: string | null };
export const CONFIRM_TELL_MSG = "PodoHero schickt keine Nachricht – bitte selbst Bescheid geben";

/** Zusatz zur Meldung „Termin … bestätigt.“: selbst Bescheid geben, mit Telefon bzw. E-Mail als direktem Verweis */
export function confirmTellText(c: ConfirmContact | null): { text: string; link?: { label: string; href: string } } {
  // Sonder-/Auslandsnummern (auch aus einer Online-Anfrage übernommen) nie als Direktlink
  const tel = c?.phone && !isSpecialOrForeignNumber(c.phone) ? telHref(c.phone) : null;
  if (c?.phone && tel) return { text: `${CONFIRM_TELL_MSG}:`, link: { label: `Anrufen: ${c.phone}`, href: tel } };
  if (c?.email) return { text: `${CONFIRM_TELL_MSG}:`, link: { label: `E-Mail: ${c.email}`, href: `mailto:${encodeURIComponent(c.email).replace("%40", "@")}` } };
  return { text: `${CONFIRM_TELL_MSG}${c?.phone ? ` (Telefon ${c.phone})` : ""}.` };
}

/** Notizzeile, die /buchen bzw. das KI-Telefon beim Vormerken anlegen (KI-Telefon nennt darin die Leistung) */
const AUTO_NOTE = /^Unbestätigt (?:–|\(KI-Telefon\) · (.*?)\.) ?Patient im Posteingang zuordnen und Termin bestätigen\.$/m;

/**
 * Notiz, wie sie angezeigt wird: Der automatische Hinweis „Unbestätigt …“ gilt nur, solange der Termin wirklich
 * unbestätigt ist – danach bleibt nur, was sonst in der Notiz steht (beim KI-Telefon die Leistung).
 */
export function appointmentNotes(a: { status: string; source: string; notes: string | null }, hasPatient: boolean): string | null {
  if (!a.notes) return null;
  const text = a.notes.replace(AUTO_NOTE, (_all, service: string | undefined) => {
    const hint = !needsConfirmation(a) ? null : hasPatient ? "Unbestätigt – bitte den Termin bestätigen." : "Unbestätigt – bitte Patient:in zuordnen und den Termin bestätigen.";
    return [service, hint].filter(Boolean).join(" · ");
  });
  return text.trim() || null;
}
