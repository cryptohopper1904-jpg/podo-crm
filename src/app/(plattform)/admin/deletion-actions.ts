"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { passwordCheckProblem } from "@/lib/auth/password-check";
import { requirePlatformAdmin } from "@/server/platform";
import { PracticeDeletionError, requestPracticeDeletion, withdrawPracticeDeletion } from "@/server/platform-practice-deletion";

export type DeletionState = { error?: string } | undefined;

const OWNER_ONLY = "Nur der Hauptadmin darf Praxen löschen.";

async function denied(userId: string, via: string): Promise<DeletionState> {
  await audit({ userId, action: "platform.practice_deletion_denied", meta: { via } });
  return { error: OWNER_ONLY };
}

export async function requestPracticeDeletionAction(_: DeletionState, form: FormData): Promise<DeletionState> {
  const row = await requirePlatformAdmin();
  if (!row.user.isPlatformOwner) return denied(row.user.id, "request");
  const d = z
    .object({ organizationId: z.uuid(), kind: z.enum(["request", "test"]), confirmName: z.string().max(300), confirm: z.literal("on") })
    .safeParse({ organizationId: form.get("organizationId"), kind: form.get("kind"), confirmName: form.get("confirmName"), confirm: form.get("confirm") });
  if (!d.success) return { error: "Bitte alle Angaben ausfüllen und bestätigen." };
  const problem = await passwordCheckProblem({ userId: row.user.id, organizationId: null, via: "practice_deletion" }, String(form.get("password") ?? ""), "Dein Passwort ist falsch.");
  if (problem) return { error: problem };
  let hint: string;
  try {
    const r = await requestPracticeDeletion(row.user.id, d.data.organizationId, d.data);
    hint = r.subscription === "failed" ? "loeschung-abo" : r.mail === "sent" ? "loeschung" : "loeschung-ohne-mail";
  } catch (e) {
    if (e instanceof PracticeDeletionError) return { error: e.message };
    throw e;
  }
  revalidatePath("/admin");
  redirect(`/admin?hinweis=${hint}`);
}

export async function withdrawPracticeDeletionAction(_: DeletionState, form: FormData): Promise<DeletionState> {
  const row = await requirePlatformAdmin();
  if (!row.user.isPlatformOwner) return denied(row.user.id, "withdraw");
  const id = z.uuid().safeParse(form.get("organizationId"));
  if (!id.success) return { error: "Praxis nicht gefunden." };
  let hint: string;
  try {
    const r = await withdrawPracticeDeletion(row.user.id, id.data);
    hint = r.subscription === "failed" ? "ruecknahme-abo" : "ruecknahme";
  } catch (e) {
    if (e instanceof PracticeDeletionError) return { error: e.message };
    throw e;
  }
  revalidatePath("/admin");
  redirect(`/admin?hinweis=${hint}`);
}
