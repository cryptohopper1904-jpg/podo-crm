/** Aufgaben auf „Heute“: Grenzen und Fälligkeit. Keine Server-Importe. */
export const TASK_TITLE_MAX = 140;
/** Obergrenze offener, selbst angelegter Aufgaben je Praxis (Schutz vor Vollschreiben) */
export const TASK_OPEN_LIMIT = 500;
/** so viele offene Aufgaben zeigt die Karte */
export const TASKS_SHOWN = 20;
export const TASK_PRIVACY_HINT = "Keine Gesundheitsangaben in den Titel schreiben.";

export type TaskDue = "overdue" | "today" | "later" | "none";

/** Fälligkeit relativ zum Berliner Kalendertag `today` (ISO-Daten lassen sich als Text vergleichen) */
export function taskDue(dueAt: string | null | undefined, today: string): TaskDue {
  if (!dueAt) return "none";
  return dueAt < today ? "overdue" : dueAt === today ? "today" : "later";
}

/** Gültiges Kalenderdatum JJJJ-MM-TT (kein 31.02.) */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
