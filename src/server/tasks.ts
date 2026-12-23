import "server-only";
import { and, asc, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { withOrg } from "@/db";
import { patients, tasks } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import { isIsoDate, TASK_OPEN_LIMIT, TASK_TITLE_MAX, TASKS_SHOWN } from "@/lib/tasks";
import { ForbiddenError } from "./authz";

/**
 * Aufgaben der Praxis (Karte „Aufgaben“ auf „Heute“). Tabelle `tasks` besteht seit 0000 (RLS seit 0001); bisher nur
 * gelesen. Anlegen und Abhaken: alle Rollen, die im Praxisalltag schreiben (Termine oder Doku) – also nicht die
 * Steuerberatung. Link zur Akte nur mit patients.read; der Name der Person erscheint nur für Rollen mit diesem Recht.
 * Lesen: nur Rollen mit Einblick in Termine oder Doku (canSeeTasks) – die Steuerberatung sieht keine Aufgabentitel.
 * Trotzdem gilt: keine Gesundheitsangaben in den Titel (Hinweis im Formular).
 * Abhaken und wieder öffnen nur für selbst angelegte Aufgaben (kind „manual“); Hygiene-Aufgaben (Fristen, Checkliste)
 * führt das Hygiene-Modul selbst. Protokoll (audit) ohne Titel.
 */
type Auth = Pick<AuthContext, "can" | "organization" | "user">;

export const canManageTasks = (auth: Pick<AuthContext, "can">): boolean => auth.can("appointments.write") || auth.can("medical.write");

/** Wer Aufgaben sehen darf: Einblick in Termine oder Doku. Die Steuerberatung (nur Finanzrechte) nicht. */
export const canSeeTasks = (auth: Pick<AuthContext, "can">): boolean => auth.can("appointments.read") || auth.can("medical.read");

function assertManage(auth: Pick<AuthContext, "can">) {
  if (!canManageTasks(auth)) throw new ForbiddenError("appointments.write");
}

/** `manual`: selbst angelegt (abhakbar). Sonst vom Hygiene-Modul erzeugt und dort zu erledigen. */
export type TaskItem = { id: string; title: string; manual: boolean; dueAt: string | null; doneAt: Date | null; patient: { id: string; name: string } | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Offene Aufgaben (fällige zuerst, ohne Datum zuletzt) und die in den letzten 24 Stunden erledigten (zum Zurückholen). */
export async function listTasks(auth: Auth): Promise<{ open: TaskItem[]; openTotal: number; recentlyDone: TaskItem[] }> {
  if (!canSeeTasks(auth)) return { open: [], openTotal: 0, recentlyDone: [] };
  const org = auth.organization.id;
  const names = auth.can("patients.read");
  const cols = { id: tasks.id, title: tasks.title, kind: tasks.kind, dueAt: tasks.dueAt, doneAt: tasks.doneAt, patientId: tasks.patientId, firstName: patients.firstName, lastName: patients.lastName };
  const item = (r: { id: string; title: string; kind: string; dueAt: string | null; doneAt: Date | null; patientId: string | null; firstName: string | null; lastName: string | null }): TaskItem => ({
    id: r.id,
    title: r.title,
    manual: r.kind === "manual",
    dueAt: r.dueAt,
    doneAt: r.doneAt,
    patient: names && r.patientId && r.lastName ? { id: r.patientId, name: [r.firstName, r.lastName].filter(Boolean).join(" ") } : null,
  });
  return withOrg(org, async (tx) => {
    const open = await tx
      .select(cols)
      .from(tasks)
      .leftJoin(patients, and(eq(patients.id, tasks.patientId), eq(patients.organizationId, org)))
      .where(and(eq(tasks.organizationId, org), isNull(tasks.doneAt)))
      .orderBy(sql`${tasks.dueAt} asc nulls last`, asc(tasks.createdAt))
      .limit(TASKS_SHOWN);
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(tasks).where(and(eq(tasks.organizationId, org), isNull(tasks.doneAt)));
    const recentlyDone = await tx
      .select(cols)
      .from(tasks)
      .leftJoin(patients, and(eq(patients.id, tasks.patientId), eq(patients.organizationId, org)))
      .where(and(eq(tasks.organizationId, org), eq(tasks.kind, "manual"), isNotNull(tasks.doneAt), gte(tasks.doneAt, new Date(Date.now() - 86400_000))))
      .orderBy(desc(tasks.doneAt))
      .limit(5);
    return { open: open.map(item), openTotal: n, recentlyDone: recentlyDone.map(item) };
  });
}

const input = z.object({
  title: z.string().trim().min(1, "Bitte einen Titel angeben.").max(TASK_TITLE_MAX, `Der Titel darf höchstens ${TASK_TITLE_MAX} Zeichen haben.`),
  dueAt: z.preprocess((v) => (v === "" || v === undefined || v === null ? null : v), z.string().refine(isIsoDate, "Bitte ein gültiges Datum angeben.").nullable()),
  patientId: z.preprocess((v) => (v === "" || v === undefined || v === null ? null : v), z.string().regex(UUID, "Akte nicht gefunden.").nullable()),
});

export async function createTask(auth: Auth, raw: { title: unknown; dueAt?: unknown; patientId?: unknown }): Promise<{ id: string } | { error: string }> {
  assertManage(auth);
  const org = auth.organization.id;
  const parsed = input.safeParse({ title: raw.title, dueAt: raw.dueAt, patientId: raw.patientId });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const d = parsed.data;
  if (d.patientId && !auth.can("patients.read")) return { error: "Für den Link zur Akte fehlt dir die Berechtigung." };
  const res = await withOrg(org, async (tx): Promise<{ id: string } | { error: string }> => {
    if (d.patientId) {
      const [p] = await tx.select({ id: patients.id }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, d.patientId)));
      if (!p) return { error: "Akte nicht gefunden." };
    }
    // Obergrenze offener Aufgaben je Praxis (ohne Hygiene-Aufgaben, die lassen sich hier nicht abhaken); pro Mandant serialisiert, damit parallele Anfragen sie nicht überschreiten
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tasks-limit:${org}`}))`);
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(tasks).where(and(eq(tasks.organizationId, org), eq(tasks.kind, "manual"), isNull(tasks.doneAt)));
    if (n >= TASK_OPEN_LIMIT) return { error: `Es sind höchstens ${TASK_OPEN_LIMIT} offene Aufgaben möglich. Bitte hake zuerst erledigte Aufgaben ab.` };
    const [r] = await tx.insert(tasks).values({ organizationId: org, title: d.title, kind: "manual", dueAt: d.dueAt, patientId: d.patientId }).returning({ id: tasks.id });
    return { id: r.id };
  });
  // Protokoll ohne Titel (der Titel ist Freitext)
  if ("id" in res) await audit({ organizationId: org, userId: auth.user.id, action: "task.create", entity: "task", entityId: res.id });
  return res;
}

/** Abhaken bzw. wieder öffnen – nur selbst angelegte Aufgaben (kind „manual“). `false`: keine solche Aufgabe in dieser Praxis. */
export async function setTaskDone(auth: Auth, id: string, done: boolean): Promise<boolean> {
  assertManage(auth);
  if (!UUID.test(id)) return false;
  const org = auth.organization.id;
  const rows = await withOrg(org, (tx) =>
    tx.update(tasks).set({ doneAt: done ? new Date() : null }).where(and(eq(tasks.organizationId, org), eq(tasks.id, id), eq(tasks.kind, "manual"), done ? isNull(tasks.doneAt) : isNotNull(tasks.doneAt))).returning({ id: tasks.id }),
  );
  if (rows.length) await audit({ organizationId: org, userId: auth.user.id, action: done ? "task.done" : "task.reopen", entity: "task", entityId: id });
  return rows.length > 0;
}
