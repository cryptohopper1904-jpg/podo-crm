import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { verifyPassword } from "./password";

/** Fehlversuche je Person innerhalb des Zeitfensters, bevor die Abfrage gesperrt ist */
export const PASSWORD_CHECK_MAX = 5;
export const PASSWORD_CHECK_MINUTES = 15;

/**
 * Passwort einer schon angemeldeten Person bestätigen (Passwort ändern, PIN setzen). Höchstens fünf Fehlversuche in
 * 15 Minuten, je Person über alle Geräte und Neustarts hinweg gezählt (Spalten an users); jeder wird protokolliert.
 * Der Versuch wird VOR der Prüfung atomar reserviert – parallele Anfragen kommen nicht an der Grenze vorbei.
 * Rückgabe: Meldung oder null, wenn das Passwort stimmt.
 */
export async function passwordCheckProblem(who: { userId: string; organizationId: string | null; via: string }, password: string, wrong: string): Promise<string | null> {
  const expired = sql`(${users.passwordCheckUntil} is null or ${users.passwordCheckUntil} <= now())`;
  const [u] = await db
    .update(users)
    .set({
      passwordCheckFailures: sql`case when ${expired} then 1 else ${users.passwordCheckFailures} + 1 end`,
      passwordCheckUntil: sql`case when ${expired} then now() + make_interval(mins => ${PASSWORD_CHECK_MINUTES}) else ${users.passwordCheckUntil} end`,
    })
    .where(and(eq(users.id, who.userId), sql`(${expired} or ${users.passwordCheckFailures} < ${PASSWORD_CHECK_MAX})`))
    .returning({ hash: users.passwordHash, n: users.passwordCheckFailures });
  const log = (action: string) => audit({ organizationId: who.organizationId, userId: who.userId, action, meta: { via: who.via } });
  const locked = `Zu viele Fehlversuche. Bitte in ${PASSWORD_CHECK_MINUTES} Minuten erneut versuchen.`;
  if (!u) return locked;
  if (await verifyPassword(u.hash, password.slice(0, 1000))) {
    await db.update(users).set({ passwordCheckFailures: 0, passwordCheckUntil: null }).where(eq(users.id, who.userId));
    return null;
  }
  await log("password.check_failed");
  if (u.n < PASSWORD_CHECK_MAX) return wrong;
  await log("password.check_locked");
  return locked;
}
