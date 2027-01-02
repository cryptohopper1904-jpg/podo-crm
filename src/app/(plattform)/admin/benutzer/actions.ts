"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { passwordCheckProblem } from "@/lib/auth/password-check";
import { requirePlatformAdmin } from "@/server/platform";
import { addPlatformAdmin, PlatformAdminError, removePlatformAdmin } from "@/server/platform-admins";

/** `round` zählt die Erfolge: Nur danach wird das Formular geleert (samt Passwort), nach einem Fehler bleiben die Eingaben */
export type AdminState = { error?: string; ok?: string; round?: number } | undefined;

const OWNER_ONLY = "Nur der Hauptadmin darf Admins verwalten.";
const WRONG_PASSWORD = "Dein Passwort ist falsch.";

/** Versuch ohne Hauptadmin-Recht (nur per direktem Aufruf möglich) protokollieren */
async function denied(userId: string, via: string): Promise<AdminState> {
  await audit({ userId, action: "platform.admin_change_denied", meta: { via } });
  return { error: OWNER_ONLY };
}

/** Änderungen an Admin-Rechten verlangen zusätzlich das eigene Passwort (offen gelassener Rechner, gestohlene Sitzung). */
const confirmPassword = (userId: string, form: FormData) =>
  passwordCheckProblem({ userId, organizationId: null, via: "platform_admins" }, String(form.get("password") ?? ""), WRONG_PASSWORD);

export async function addAdminAction(prev: AdminState, form: FormData): Promise<AdminState> {
  const row = await requirePlatformAdmin();
  const r = await addAdmin(row, form);
  const round = prev?.round ?? 0;
  return { ...r, round: r?.ok ? round + 1 : round };
}

async function addAdmin(row: Awaited<ReturnType<typeof requirePlatformAdmin>>, form: FormData): Promise<AdminState> {
  if (!row.user.isPlatformOwner) return denied(row.user.id, "add");
  const d = z
    .object({ name: z.string().trim().min(2).max(120), email: z.string().trim().toLowerCase().max(254).pipe(z.email()), checked: z.literal("on") })
    .safeParse({ name: form.get("name"), email: form.get("email"), checked: form.get("checked") });
  if (!d.success) return { error: "Bitte Name und gültige E-Mail-Adresse angeben und die Angaben bestätigen." };
  const problem = await confirmPassword(row.user.id, form);
  if (problem) return { error: problem };
  try {
    const r = await addPlatformAdmin(row.user.id, d.data);
    revalidatePath("/admin/benutzer");
    if (r.status === "promoted" && r.mailSent) return { ok: "Das vorhandene Konto ist jetzt Admin. Die Person muss über den Link in ihrer E-Mail (30 Minuten gültig) ein neues Passwort festlegen und die Zwei-Faktor-Anmeldung neu einrichten." };
    if (r.mailSent) return { ok: "Admin angelegt. Der Link zum Festlegen des Passworts ist per E-Mail unterwegs (30 Minuten gültig)." };
    return { error: "Das Konto ist Admin, aber die E-Mail ging nicht raus. Schick den Passwort-Link unten in der Liste noch einmal." };
  } catch (e) {
    if (e instanceof PlatformAdminError) return { error: e.message };
    throw e;
  }
}

export async function removeAdminAction(_: AdminState, form: FormData): Promise<AdminState> {
  const row = await requirePlatformAdmin();
  if (!row.user.isPlatformOwner) return denied(row.user.id, "remove");
  const id = z.uuid().safeParse(form.get("userId"));
  if (!id.success) return { error: "Konto nicht gefunden." };
  const problem = await confirmPassword(row.user.id, form);
  if (problem) return { error: problem };
  try {
    await removePlatformAdmin(row.user.id, id.data);
  } catch (e) {
    if (e instanceof PlatformAdminError) return { error: e.message };
    throw e;
  }
  revalidatePath("/admin/benutzer");
  return { ok: "Admin-Rechte entzogen." };
}
