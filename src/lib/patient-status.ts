export type PatientStatus = "new" | "active" | "overdue" | "inactive";

export const STATUS_LABEL: Record<PatientStatus, string> = {
  new: "Neu",
  active: "Aktiv",
  overdue: "Überfällig",
  inactive: "Inaktiv",
};

/**
 * Status wie im Excel-Rechnungsmanager, aber mit individuellem Intervall:
 * Neu = noch keine Behandlung, Überfällig = Intervall (Standard 6 Wochen) + 2 Wochen überschritten,
 * Inaktiv = länger als 12 Monate nicht da – bei langen Intervallen frühestens INACTIVE_AFTER_OVERDUE_DAYS nach der
 * Fälligkeit: Sonst wäre eine Person mit Intervall ab 50 Wochen schon „inaktiv“, bevor sie „überfällig“ werden kann,
 * und die Rückholung (nur bei „überfällig“, src/lib/reminders.ts) käme nie (Logik-Review L-11).
 */
export const INACTIVE_AFTER_DAYS = 365;
export const INACTIVE_AFTER_OVERDUE_DAYS = 56;

export function patientStatus(lastVisit: Date | null, intervalWeeks: number | null, now = new Date()): PatientStatus {
  if (!lastVisit) return "new";
  const days = (now.getTime() - lastVisit.getTime()) / 86400_000;
  const limit = ((intervalWeeks ?? 6) + 2) * 7;
  if (days > Math.max(INACTIVE_AFTER_DAYS, limit + INACTIVE_AFTER_OVERDUE_DAYS)) return "inactive";
  return days > limit ? "overdue" : "active";
}
