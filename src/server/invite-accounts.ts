import "server-only";
import { eq } from "drizzle-orm";
import type { Tx } from "@/db";
import { memberships, users } from "@/db/schema";

/**
 * Konto mitlöschen, das nur für eine (jetzt zurückgezogene oder abgelehnte) Einladung angelegt wurde. Sonst bliebe zu
 * einer fremden E-Mail-Adresse ein Konto übrig, dessen Passwort die einladende Praxis kennt.
 *
 * Nur wenn alles zutrifft: für eine Einladung angelegt (`auto` der gelöschten Mitgliedschaft bzw. noch das Startpasswort
 * einer Praxis), nie genutzt (last_login_at leer), keine weitere Mitgliedschaft und kein Plattform-Admin.
 * In derselben Transaktion NACH dem Löschen der Mitgliedschaft aufrufen. Die Zeilensperre (FOR UPDATE) hält eine
 * gleichzeitige Einladung einer anderen Praxis (Fremdschlüssel, FOR KEY SHARE) auf, bis hier entschieden ist.
 */
export async function removeUnusedInviteAccount(tx: Tx, userId: string, auto: boolean): Promise<boolean> {
  const [u] = await tx
    .select({ lastLoginAt: users.lastLoginAt, mustChangePassword: users.mustChangePassword, isPlatformAdmin: users.isPlatformAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  if (!u || u.lastLoginAt || u.isPlatformAdmin || !(auto || u.mustChangePassword)) return false;
  const [other] = await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.userId, userId)).limit(1);
  if (other) return false;
  try {
    // Sicherungspunkt: Sollte das Konto wider Erwarten irgendwo referenziert sein, bleibt es stehen (wie beim Löschlauf)
    await tx.transaction((sp) => sp.delete(users).where(eq(users.id, userId)));
    return true;
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
    if (code === "23503") return false;
    throw e;
  }
}
