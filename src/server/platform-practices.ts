import "server-only";
import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { locations, memberships, organizations, users } from "@/db/schema";
import type { MailPort } from "@/integrations/mail/mail";
import { audit } from "@/lib/audit";
import { hashPassword } from "@/lib/auth/password";
import { slugify } from "@/lib/bootstrap";
import type { BillingMode } from "@/lib/features";
import { seedOrganizationDefaults } from "@/lib/org-defaults";
import { PLANS, TRIAL_DAYS } from "@/lib/plans";
import { NEW_PRACTICE_ONLINE_BOOKING } from "@/lib/portal-booking";
import { NEW_PRACTICE_VIEW_LEVEL } from "@/lib/view-level";
import { sendPracticeOwnerInvite } from "./password-reset";

/**
 * Praxis durch einen Plattform-Admin anlegen (Aufrufer prüft requirePlatformAdmin()). Startwerte wie bei der
 * Selbstregistrierung: Testphase, Startkatalog, Hauptpraxis. Die Zustimmung zu AGB und AVV kann nur die
 * Inhaber:in selbst geben: `legalPending` sperrt die Praxis bis dahin (getAuthState, /login/vertraege). Der Admin wird kein Mitglied der Praxis.
 */
export class CreatePracticeError extends Error {}

export type NewPractice = { name: string; state: string; billingMode: BillingMode; ownerName: string; ownerEmail: string };
export type CreatedPractice = { organizationId: string; ownerExisted: boolean; mailSent: boolean };

export async function createPractice(adminId: string, input: NewPractice, deps: { port?: MailPort } = {}): Promise<CreatedPractice> {
  const email = input.ownerEmail.trim().toLowerCase();
  const name = input.name.trim();
  const unusable = await hashPassword(randomBytes(48).toString("base64url"));
  const r = await db.transaction(async (tx) => {
    // doppelt abgeschickte Formulare nacheinander abarbeiten: das zweite findet Konto und Praxis schon vor
    await tx.execute(sql`select pg_advisory_xact_lock(4711003)`);
    const [created] = await tx
      .insert(users)
      .values({ email, name: input.ownerName.trim(), passwordHash: unusable, prefs: { view: NEW_PRACTICE_VIEW_LEVEL } })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    let ownerId = created?.id;
    if (!ownerId) {
      const [u] = await tx.select({ id: users.id, verifiedAt: users.emailVerifiedAt, startPassword: users.mustChangePassword }).from(users).where(eq(users.email, email)).for("update");
      if (!u) throw new CreatePracticeError("Das Konto wurde gerade geändert. Bitte noch einmal versuchen.");
      if (u.startPassword || !u.verifiedAt) {
        throw new CreatePracticeError("Zu dieser E-Mail-Adresse gibt es schon ein Konto, das noch nicht bestätigt ist. Die Person soll auf der Anmeldeseite „Passwort vergessen“ nutzen; damit ist die Adresse bestätigt. Danach noch einmal anlegen.");
      }
      const [same] = await tx
        .select({ id: organizations.id })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
        .where(and(eq(memberships.userId, u.id), sql`lower(${organizations.name}) = lower(${name})`))
        .limit(1);
      if (same) throw new CreatePracticeError("Diese Person hat schon eine Praxis mit diesem Namen.");
      ownerId = u.id;
    }
    const [org] = await tx
      .insert(organizations)
      .values({
        name,
        slug: `${slugify(name).slice(0, 40).replace(/-$/, "") || "praxis"}-${randomBytes(3).toString("hex")}`,
        state: input.state,
        plan: "trial",
        subscriptionStatus: "trialing",
        trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000),
        seats: PLANS.trial.includedSeats,
        settings: { ...NEW_PRACTICE_ONLINE_BOOKING, billingMode: input.billingMode, legalPending: true },
        onboarding: { guided: true },
      })
      .returning({ id: organizations.id });
    await tx.insert(memberships).values({ organizationId: org.id, userId: ownerId, role: "owner" });
    await tx.execute(sql`select set_config('app.org_id', ${org.id}, true)`);
    await tx.insert(locations).values({ organizationId: org.id, name: "Hauptpraxis" });
    await seedOrganizationDefaults(tx, org.id);
    await audit({ organizationId: org.id, userId: adminId, action: "platform.practice_created", entity: "organization", entityId: org.id, meta: { ownerUserId: ownerId, ownerExisted: !created } }, tx);
    return { organizationId: org.id, ownerId, ownerExisted: !created };
  });
  const mailSent = await sendPracticeOwnerInvite(r.ownerId, email, { practice: name, existing: r.ownerExisted }, deps);
  return { organizationId: r.organizationId, ownerExisted: r.ownerExisted, mailSent };
}
