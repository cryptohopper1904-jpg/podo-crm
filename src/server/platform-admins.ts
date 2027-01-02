import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { sessions, users } from "@/db/schema";
import { MailNotConfiguredError, type MailPort } from "@/integrations/mail/mail";
import { audit } from "@/lib/audit";
import { hashPassword } from "@/lib/auth/password";
import { platformMailPort } from "./mail";
import { sendPlatformAdminInvite } from "./password-reset";

/**
 * Benutzer der Plattform-Konsole (/admin/benutzer). Alle Plattform-Admins sehen die Liste; ernennen und entfernen darf
 * nur der Hauptadmin (users.is_platform_owner) – so kann ein weiterer Admin den Betreiber nicht aussperren.
 * Der Hauptadmin selbst lässt sich hier nicht entfernen. Patientendaten sieht auch ein Plattform-Admin nur mit
 * Support-Freigabe der Praxis; ohne aktive 2FA bleibt die Konsole zu (requirePlatformAdmin).
 */
export class PlatformAdminError extends Error {}

export type PlatformAdminRow = { id: string; name: string; email: string; owner: boolean; totpEnabled: boolean; lastLoginAt: Date | null };

export async function listPlatformAdmins(): Promise<PlatformAdminRow[]> {
  return db
    .select({ id: users.id, name: users.name, email: users.email, owner: users.isPlatformOwner, totpEnabled: users.totpEnabled, lastLoginAt: users.lastLoginAt })
    .from(users)
    .where(eq(users.isPlatformAdmin, true))
    .orderBy(desc(users.isPlatformOwner), asc(users.name), asc(users.id));
}

/** Rechte in der Transaktion frisch lesen, nicht aus der Sitzung (Zeilensperre bis zum Ende der Änderung). */
async function assertOwner(tx: Tx, actorId: string) {
  const [actor] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, actorId), eq(users.isPlatformAdmin, true), eq(users.isPlatformOwner, true), eq(users.totpEnabled, true)))
    .for("update");
  if (!actor) throw new PlatformAdminError("Nur der Hauptadmin mit aktiver Zwei-Faktor-Anmeldung darf Admins verwalten.");
}

export type AddResult = { status: "promoted" | "created"; mailSent: boolean };

/**
 * Admin ernennen. Neue wie vorhandene Konten kommen nur über den Link an ihre E-Mail-Adresse hinein: Bei einem vorhandenen
 * Konto werden Passwort, 2FA, PIN und Sitzungen zurückgesetzt (Praxis-Mitgliedschaften bleiben). Sonst könnte jemand vorab
 * ein Konto auf die fremde Adresse anlegen und mit eigenem Passwort und eigener 2FA Admin werden (AppSec).
 */
export async function addPlatformAdmin(actorId: string, input: { email: string; name: string }, deps: { port?: MailPort } = {}): Promise<AddResult> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const mailReady = () => {
    try {
      return !!(deps.port ?? platformMailPort());
    } catch (e) {
      if (e instanceof MailNotConfiguredError) return false;
      throw e;
    }
  };
  const unusable = await hashPassword(randomBytes(48).toString("base64url"));
  const r = await db.transaction(async (tx) => {
    await assertOwner(tx, actorId);
    const [created] = await tx
      .insert(users)
      .values({ email, name, passwordHash: unusable, isPlatformAdmin: true })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (created) {
      await audit({ userId: actorId, action: "platform.admin_added", entity: "user", entityId: created.id, meta: { created: true } }, tx);
      return { id: created.id, created: true };
    }
    const [u] = await tx
      .select({ id: users.id, admin: users.isPlatformAdmin })
      .from(users)
      .where(eq(users.email, email))
      .for("update");
    if (!u) throw new PlatformAdminError("Das Konto wurde gerade geändert. Bitte noch einmal versuchen.");
    if (u.admin) throw new PlatformAdminError("Dieses Konto ist bereits Admin.");
    // ohne Mailversand käme die Person nach dem Zurücksetzen nicht mehr in ihr Konto
    if (!mailReady()) throw new PlatformAdminError("Auf diesem Server ist kein E-Mail-Versand eingerichtet. Ohne ihn kann ein vorhandenes Konto nicht Admin werden.");
    await tx
      .update(users)
      .set({
        isPlatformAdmin: true,
        passwordHash: unusable,
        mustChangePassword: false,
        emailVerifiedAt: null,
        totpEnabled: false,
        totpSecretEnc: null,
        totpLastStep: null,
        unlockPinHash: null,
        calendarFeedNonce: null,
      })
      .where(eq(users.id, u.id));
    await tx.delete(sessions).where(eq(sessions.userId, u.id));
    await audit({ userId: actorId, action: "platform.admin_added", entity: "user", entityId: u.id, meta: { created: false } }, tx);
    return { id: u.id, created: false };
  });
  return { status: r.created ? "created" : "promoted", mailSent: await sendPlatformAdminInvite(r.id, email, deps) };
}

/** Admin-Rolle entziehen: Konto und Praxis-Mitgliedschaften bleiben, alle Sitzungen enden sofort. */
export async function removePlatformAdmin(actorId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await assertOwner(tx, actorId);
    const [u] = await tx
      .update(users)
      .set({ isPlatformAdmin: false })
      .where(and(eq(users.id, userId), eq(users.isPlatformAdmin, true), sql`not ${users.isPlatformOwner}`))
      .returning({ id: users.id });
    if (!u) throw new PlatformAdminError("Dieses Konto ist kein Admin oder ist der Hauptadmin. Den Hauptadmin kann man hier nicht entfernen.");
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    await audit({ userId: actorId, action: "platform.admin_removed", entity: "user", entityId: userId }, tx);
  });
}
