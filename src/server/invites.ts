import "server-only";
import { and, eq, isNull, exists, isNotNull, ne, or, sql } from "drizzle-orm";
import { db, type Db, type Tx } from "@/db";
import { memberships, organizations, passwordResets, sessions, users } from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import type { Role } from "@/lib/auth/permissions";
import { seatProblem } from "@/lib/plans";
import { createRateLimiter } from "@/lib/rate-limit";
import { usedSeats } from "./billing";
import { removeUnusedInviteAccount } from "./invite-accounts";

/**
 * Einladungen ins Team (Sicherheitsprüfung AppSec, Punkt 8).
 *
 * Früher wurde ein bestehendes Konto sofort und ohne Zustimmung der Person Mitglied der einladenden Praxis – und die
 * Antwort verriet, ob es zu einer E-Mail-Adresse schon ein Konto gibt (Konto-Enumeration durch jede registrierte Praxis).
 *
 * Jetzt ist JEDE neue Mitgliedschaft zunächst „ausstehend“ (invite_pending, nicht aktiv, belegt aber schon einen Platz):
 *  - Für die Einladung neu angelegtes Konto (invite_auto): Die Person meldet sich mit dem Startpasswort an und legt
 *    zuerst ein eigenes Passwort fest (users.must_change_password, setOwnPassword) – erst damit wird die Mitgliedschaft
 *    aktiv. Solange die Praxis das Passwort kennt, gibt es weder Praxiszugriff noch lässt sich eine Einladung annehmen.
 *  - Bestehendes Konto: Die Person bestätigt oder lehnt nach ihrer nächsten Anmeldung ab (/login/einladungen). Annehmen
 *    geht nur mit bestätigter E-Mail-Adresse (email-verification.ts).
 * Für die einladende Praxis sehen beide Fälle gleich aus: gleiche Antwort, gleiche Laufzeit (das Startpasswort wird
 * immer geprüft und gehasht), in der Teamliste nur E-Mail-Adresse und „Einladung ausstehend“ – kein Name, kein
 * 2FA-Status, keine letzte Anmeldung des fremden Kontos.
 * Zurückgezogen oder abgelehnt: ein nur dafür angelegtes, nie genutztes Konto wird mitgelöscht (invite-accounts.ts).
 */
export const INVITE_OK =
  "Einladung angelegt. Neues Konto: Anmeldung mit dem Startpasswort (bitte sicher übergeben) – danach legt die Person zuerst ein eigenes Passwort fest. " +
  "Gibt es zu dieser E-Mail-Adresse schon ein PodoHero-Konto, gilt weiter dessen Passwort – die Person bestätigt die Einladung nach ihrer nächsten Anmeldung.";

/**
 * Einladungen je Praxis drosseln: Jede kann ein Konto zu einer beliebigen Adresse anlegen (sonst ließen sich massenhaft
 * Konten auf fremde E-Mail-Adressen erzeugen). Zählt jeden zugelassenen Versuch, auch wieder zurückgezogene Einladungen.
 */
export const INVITES_PER_HOUR = 20;
const inviteLimiter = createRateLimiter({ windowMs: 3600_000, max: INVITES_PER_HOUR });
const INVITE_LIMIT = `Zu viele Einladungen in kurzer Zeit (höchstens ${INVITES_PER_HOUR} je Stunde). Bitte später erneut versuchen.`;

export type InviteResult = { ok: true; userId: string; membershipId: string } | { error: string };

async function currentSeatBilling(tx: Tx, org: string) {
  const [o] = await tx.select({ plan: organizations.plan, seats: organizations.seats }).from(organizations).where(eq(organizations.id, org));
  return o ?? { plan: "starter", seats: 1 };
}

/**
 * Passwort ist bereits geprüft (passwordProblem). Legt bei Bedarf das Konto an und immer eine ausstehende Mitgliedschaft –
 * alles in EINER Transaktion: scheitert die Einladung (kein Platz frei), bleibt kein verwaistes Konto zurück.
 */
export async function inviteMember(org: string, input: { name: string; email: string; role: Role; password: string }): Promise<InviteResult> {
  if (!inviteLimiter.take(org)) return { error: INVITE_LIMIT };
  // immer hashen – gleiche Laufzeit, ob es das Konto schon gibt oder nicht
  const passwordHash = await hashPassword(input.password);
  class Abort extends Error {}
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seats:${org}`}))`);
      // FOR KEY SHARE: das Konto darf bis zum Anlegen der Mitgliedschaft nicht verschwinden (removeUnusedInviteAccount)
      let [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, input.email)).for("key share");
      let created = false;
      if (!user) {
        [user] = await tx.insert(users).values({ email: input.email, name: input.name, passwordHash, mustChangePassword: true }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
        if (user) created = true;
        // gleichzeitig von anderer Seite angelegt: als bestehendes Konto behandeln
        else [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, input.email)).for("key share");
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
      const [m] = await tx
        .insert(memberships)
        .values({ organizationId: org, userId: user.id, role: input.role, active: false, invitePending: true, inviteAuto: created })
        .returning({ id: memberships.id });
      return { ok: true as const, userId: user.id, membershipId: m.id };
    });
  } catch (e) {
    // Abbruch rollt die Transaktion zurück (auch ein eben angelegtes Konto)
    if (e instanceof Abort) return { error: e.message };
    throw e;
  }
}

/** Bedingung für jedes Aktivieren: Die Person hat ein eigenes Passwort (nicht mehr das Startpasswort einer Praxis). */
const hasOwnPassword = (exec: Db | Tx, userId: string) => exists(exec.select({ one: sql`1` }).from(users).where(and(eq(users.id, userId), eq(users.mustChangePassword, false))));

/**
 * Zusätzlich beim ausdrücklichen Annehmen: Die Adresse gehört nachweislich der Person (email_verified_at) – sonst ließen
 * sich mit einem auf eine fremde Adresse angelegten Konto deren Einladungen übernehmen. Ausnahme: die Einladung, für die
 * die Praxis das Konto selbst angelegt hat (invite_auto) – sie hat das Startpasswort persönlich übergeben.
 */
const addressProven = (exec: Db | Tx, userId: string) =>
  or(eq(memberships.inviteAuto, true), exists(exec.select({ one: sql`1` }).from(users).where(and(eq(users.id, userId), isNotNull(users.emailVerifiedAt)))));

/**
 * Anmeldung bzw. Festlegen des eigenen Passworts: Einladungen an ein dafür neu angelegtes Konto werden aktiv – nie,
 * solange noch das Startpasswort der Praxis gilt.
 * Liefert die Praxen, in denen die Person damit Mitglied wurde.
 */
export async function acceptAutoInvites(userId: string, exec: Db | Tx = db): Promise<string[]> {
  const rows = await exec
    .update(memberships)
    .set({ active: true, invitePending: false, inviteAuto: false })
    .where(and(eq(memberships.userId, userId), eq(memberships.invitePending, true), eq(memberships.inviteAuto, true), hasOwnPassword(exec, userId)))
    .returning({ organizationId: memberships.organizationId });
  return rows.map((r) => r.organizationId);
}

/** Offene Einladungen einer Person, die sie ausdrücklich bestätigen muss (bestehendes Konto) */
export async function pendingInvites(userId: string) {
  return db
    .select({ id: memberships.id, organizationId: memberships.organizationId, practice: organizations.name, role: memberships.role, auto: memberships.inviteAuto, createdAt: memberships.createdAt })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), eq(memberships.invitePending, true)))
    .orderBy(memberships.createdAt);
}

/**
 * Eigenes Passwort statt des Startpassworts festlegen (Konto mit must_change_password). Beendet alle anderen Sitzungen –
 * die Praxis kennt das alte Passwort – und aktiviert die Einladung, für die das Konto angelegt wurde. `passwordHash` ist
 * der Hash des bereits geprüften neuen Passworts. null, wenn das Konto kein Startpasswort (mehr) hat.
 */
export async function setOwnPassword(userId: string, passwordHash: string, currentSessionId: string): Promise<{ joined: string[] } | null> {
  return db.transaction(async (tx) => {
    const [u] = await tx
      .update(users)
      .set({ passwordHash, mustChangePassword: false, calendarFeedNonce: null, lastLoginAt: new Date() })
      .where(and(eq(users.id, userId), eq(users.mustChangePassword, true)))
      .returning({ id: users.id });
    if (!u) return null;
    // offene Links zum Zurücksetzen könnten das neue Passwort sonst noch 30 Minuten lang überschreiben
    await tx.update(passwordResets).set({ usedAt: new Date() }).where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)));
    await tx.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)));
    return { joined: await acceptAutoInvites(userId, tx) };
  });
}

/**
 * Einladung annehmen oder ablehnen – nur die eigene, nur solange sie aussteht. Liefert die Praxis oder null. Annehmen
 * geht nur mit eigenem Passwort und bestätigter E-Mail-Adresse (sonst null). `accountDeleted`: Mit der Ablehnung ist auch das nur für die Einladung
 * angelegte, nie genutzte Konto gelöscht (samt Sitzungen).
 */
export async function respondToInvite(userId: string, membershipId: string, accept: boolean): Promise<{ organizationId: string; role: string; accountDeleted: boolean } | null> {
  const where = and(eq(memberships.id, membershipId), eq(memberships.userId, userId), eq(memberships.invitePending, true));
  if (accept) {
    const [row] = await db
      .update(memberships)
      .set({ active: true, invitePending: false, inviteAuto: false })
      .where(and(where, hasOwnPassword(db, userId), addressProven(db, userId)))
      .returning({ organizationId: memberships.organizationId, role: memberships.role });
    return row ? { ...row, accountDeleted: false } : null;
  }
  return db.transaction(async (tx) => {
    const [row] = await tx.delete(memberships).where(where).returning({ organizationId: memberships.organizationId, role: memberships.role, auto: memberships.inviteAuto });
    if (!row) return null;
    return { organizationId: row.organizationId, role: row.role, accountDeleted: await removeUnusedInviteAccount(tx, userId, row.auto) };
  });
}

/**
 * Einladung zurückziehen (Praxis): löscht nur eine noch ausstehende Mitgliedschaft der eigenen Praxis – samt dem dafür
 * angelegten, nie genutzten Konto. Ob ein Konto mitgelöscht wurde, erfährt die Praxis nicht (keine Konto-Erkennung).
 */
export async function revokeInvite(org: string, membershipId: string): Promise<{ userId: string } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(memberships)
      .where(and(eq(memberships.id, membershipId), eq(memberships.organizationId, org), eq(memberships.invitePending, true)))
      .returning({ userId: memberships.userId, auto: memberships.inviteAuto });
    if (!row) return null;
    await removeUnusedInviteAccount(tx, row.userId, row.auto);
    return { userId: row.userId };
  });
}
