import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, type Db, type Tx } from "@/db";
import { memberships, organizations, users } from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import type { Role } from "@/lib/auth/permissions";
import { seatProblem } from "@/lib/plans";
import { usedSeats } from "./billing";

/**
 * Einladungen ins Team (Sicherheitsprüfung AppSec, Punkt 8).
 *
 * Früher wurde ein bestehendes Konto sofort und ohne Zustimmung der Person Mitglied der einladenden Praxis – und die
 * Antwort verriet, ob es zu einer E-Mail-Adresse schon ein Konto gibt (Konto-Enumeration durch jede registrierte Praxis).
 *
 * Jetzt ist JEDE neue Mitgliedschaft zunächst „ausstehend“ (invite_pending, nicht aktiv, belegt aber schon einen Platz):
 *  - Für die Einladung neu angelegtes Konto (invite_auto): wird mit der ersten Anmeldung der Person aktiv
 *    (acceptAutoInvites im Login) – sie hat das Startpasswort von der Praxis bekommen.
 *  - Bestehendes Konto: Die Person bestätigt oder lehnt nach ihrer nächsten Anmeldung ab (/login/einladungen).
 * Für die einladende Praxis sehen beide Fälle gleich aus: gleiche Antwort, gleiche Laufzeit (das Startpasswort wird
 * immer geprüft und gehasht), in der Teamliste nur E-Mail-Adresse und „Einladung ausstehend“ – kein Name, kein
 * 2FA-Status, keine letzte Anmeldung des fremden Kontos.
 */
export const INVITE_OK =
  "Einladung angelegt. Neues Konto: Anmeldung mit dem Startpasswort (bitte sicher übergeben und beim ersten Login ändern lassen). " +
  "Gibt es zu dieser E-Mail-Adresse schon ein PodoHero-Konto, gilt weiter dessen Passwort – die Person bestätigt die Einladung nach ihrer nächsten Anmeldung.";

export type InviteResult = { ok: true; userId: string } | { error: string };

async function currentSeatBilling(tx: Tx, org: string) {
  const [o] = await tx.select({ plan: organizations.plan, seats: organizations.seats }).from(organizations).where(eq(organizations.id, org));
  return o ?? { plan: "starter", seats: 1 };
}

/**
 * Passwort ist bereits geprüft (passwordProblem). Legt bei Bedarf das Konto an und immer eine ausstehende Mitgliedschaft –
 * alles in EINER Transaktion: scheitert die Einladung (kein Platz frei), bleibt kein verwaistes Konto zurück.
 */
export async function inviteMember(org: string, input: { name: string; email: string; role: Role; password: string }): Promise<InviteResult> {
  // immer hashen – gleiche Laufzeit, ob es das Konto schon gibt oder nicht
  const passwordHash = await hashPassword(input.password);
  class Abort extends Error {}
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seats:${org}`}))`);
      let [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, input.email));
      let created = false;
      if (!user) {
        [user] = await tx.insert(users).values({ email: input.email, name: input.name, passwordHash }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
        if (user) created = true;
        // gleichzeitig von anderer Seite angelegt: als bestehendes Konto behandeln
        else [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, input.email));
      }
      const [exists] = await tx
        .select({ pending: memberships.invitePending })
        .from(memberships)
        .where(and(eq(memberships.organizationId, org), eq(memberships.userId, user.id)));
      // betrifft nur die eigene Teamliste (dort ohnehin sichtbar) – kein Hinweis auf Konten außerhalb der Praxis
      if (exists) throw new Abort(exists.pending ? "Für diese E-Mail-Adresse gibt es bereits eine offene Einladung." : "Diese Person ist bereits im Team.");
      // Tarif frisch unter der Sperre lesen; ausstehende Einladungen zählen als belegt (usedSeats)
      const problem = seatProblem(await currentSeatBilling(tx, org), await usedSeats(org, tx), input.role);
      if (problem) throw new Abort(problem);
      await tx.insert(memberships).values({ organizationId: org, userId: user.id, role: input.role, active: false, invitePending: true, inviteAuto: created });
      return { ok: true as const, userId: user.id };
    });
  } catch (e) {
    // Abbruch rollt die Transaktion zurück (auch ein eben angelegtes Konto)
    if (e instanceof Abort) return { error: e.message };
    throw e;
  }
}

/**
 * Anmeldung: Einladungen an ein dafür neu angelegtes Konto werden mit der (ersten) erfolgreichen Anmeldung aktiv.
 * Liefert die Praxen, in denen die Person damit Mitglied wurde.
 */
export async function acceptAutoInvites(userId: string, exec: Db | Tx = db): Promise<string[]> {
  const rows = await exec
    .update(memberships)
    .set({ active: true, invitePending: false, inviteAuto: false })
    .where(and(eq(memberships.userId, userId), eq(memberships.invitePending, true), eq(memberships.inviteAuto, true)))
    .returning({ organizationId: memberships.organizationId });
  return rows.map((r) => r.organizationId);
}

/** Offene Einladungen einer Person, die sie ausdrücklich bestätigen muss (bestehendes Konto) */
export async function pendingInvites(userId: string) {
  return db
    .select({ id: memberships.id, organizationId: memberships.organizationId, practice: organizations.name, role: memberships.role, createdAt: memberships.createdAt })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), eq(memberships.invitePending, true)))
    .orderBy(memberships.createdAt);
}

/** Einladung annehmen oder ablehnen – nur die eigene, nur solange sie aussteht. Liefert die Praxis oder null. */
export async function respondToInvite(userId: string, membershipId: string, accept: boolean): Promise<{ organizationId: string; role: string } | null> {
  const where = and(eq(memberships.id, membershipId), eq(memberships.userId, userId), eq(memberships.invitePending, true));
  const rows = accept
    ? await db.update(memberships).set({ active: true, invitePending: false, inviteAuto: false }).where(where).returning({ organizationId: memberships.organizationId, role: memberships.role })
    : await db.delete(memberships).where(where).returning({ organizationId: memberships.organizationId, role: memberships.role });
  return rows[0] ?? null;
}

/** Einladung zurückziehen (Praxis): löscht nur eine noch ausstehende Mitgliedschaft der eigenen Praxis. */
export async function revokeInvite(org: string, membershipId: string): Promise<{ userId: string } | null> {
  const [row] = await db
    .delete(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.organizationId, org), eq(memberships.invitePending, true)))
    .returning({ userId: memberships.userId });
  return row ?? null;
}
