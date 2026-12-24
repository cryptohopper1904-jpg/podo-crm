import type { AuthContext } from "@/lib/auth/session";
import type { RiskFlags } from "@/db/schema";

/** Zusatzangabe aus dem Doctolib-Import („wichtige Information“), dort meist medizinisch */
const MEDICAL_EXTRA = "crucialInfo";

/**
 * Gesundheitsangaben einer Patient:in (Risiken, Allergien) nur mit medizinischem Leserecht. Jede Abfrage, die
 * `riskFlags` lädt, gibt ihr Ergebnis hier hindurch – so verlassen die Angaben den Server für den Empfang nie
 * (Listen, Akte, Kalender, „Heute“, Pflegeheim). Zusage auf der Website: „Empfang (ohne medizinische Inhalte)“.
 */
export function medicalView<T extends { riskFlags: RiskFlags; extra?: Record<string, unknown> }>(auth: Pick<AuthContext, "can">, p: T): T {
  if (auth.can("medical.read")) return p;
  if (!p.extra || !(MEDICAL_EXTRA in p.extra)) return { ...p, riskFlags: {} };
  const extra = { ...p.extra };
  delete extra[MEDICAL_EXTRA];
  return { ...p, riskFlags: {}, extra };
}
