import type { AuthContext } from "@/lib/auth/session";
import type { CopaymentExemptionRow, RiskFlags } from "@/db/schema";
import { withoutMedicalNotes } from "@/lib/appointment-medical";

/** Zusatzangabe aus dem Doctolib-Import („wichtige Information“), dort meist medizinisch */
const MEDICAL_EXTRA = "crucialInfo";

/**
 * Gesundheitsangaben einer Patient:in (Risiken, Allergien) nur mit medizinischem Leserecht. Jede Abfrage, die
 * `riskFlags` lädt, gibt ihr Ergebnis hier hindurch – so verlassen die Angaben den Server für den Empfang nie
 * (Listen, Akte, Kalender, „Heute“, Pflegeheim). Zusage auf der Website: „Empfang (ohne medizinische Inhalte)“.
 */
export function medicalView<T extends { riskFlags: RiskFlags; extra?: Record<string, unknown>; copaymentExemptions?: CopaymentExemptionRow[] }>(auth: Pick<AuthContext, "can">, p: T): T {
  if (auth.can("medical.read")) return p;
  const out = { ...p, riskFlags: {} };
  if (p.extra && MEDICAL_EXTRA in p.extra) {
    out.extra = { ...p.extra };
    delete out.extra[MEDICAL_EXTRA];
  }
  // Befreiungen: Zeitraum ja, die freie Notiz dazu kann die Erkrankung nennen
  if (p.copaymentExemptions) out.copaymentExemptions = p.copaymentExemptions.map((e) => ({ ...e, note: null }));
  return out;
}

/**
 * Termin für die Anzeige: ohne medical.read ohne Heilmittel und Dokumentation in der Notiz (Übernahme aus Tinana, auch
 * Bestand). Nur für die Ausgabe – beim Speichern nie die gekürzte Notiz zurückschreiben.
 */
export function appointmentView<T extends { notes: string | null }>(auth: Pick<AuthContext, "can">, a: T): T {
  return auth.can("medical.read") ? a : { ...a, notes: withoutMedicalNotes(a.notes) };
}
