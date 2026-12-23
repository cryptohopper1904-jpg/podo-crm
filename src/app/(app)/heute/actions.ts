"use server";

import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth/session";
import { canManageTasks, createTask, setTaskDone } from "@/server/tasks";

export type TaskFormState = { error?: string; ok?: string } | undefined;

/**
 * Aufgabe anlegen (Karte „Aufgaben“ auf „Heute“). Ohne festes Recht in requireAuth: zuständig sind alle Rollen, die
 * Termine oder Doku schreiben (canManageTasks) – im Nur-Lesen- und Support-Lesemodus sind das keine mehr
 * (effektive Rechte), die Aktion lehnt dann ab.
 */
export async function createTaskAction(_: TaskFormState, form: FormData): Promise<TaskFormState> {
  const auth = await requireAuth();
  if (!canManageTasks(auth)) return { error: "Dafür fehlt dir die Berechtigung." };
  const res = await createTask(auth, { title: form.get("title"), dueAt: form.get("dueAt"), patientId: form.get("patientId") });
  if ("error" in res) return { error: res.error };
  revalidatePath("/heute");
  return { ok: "Aufgabe angelegt." };
}

/** Abhaken (`done=1`) bzw. wieder öffnen (`done=0`) */
export async function setTaskDoneAction(form: FormData): Promise<void> {
  const auth = await requireAuth();
  if (!canManageTasks(auth)) return;
  await setTaskDone(auth, String(form.get("id") ?? ""), form.get("done") === "1");
  revalidatePath("/heute");
}
