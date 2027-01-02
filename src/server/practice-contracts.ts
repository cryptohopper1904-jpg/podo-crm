import "server-only";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { memberships, organizations } from "@/db/schema";
import { audit } from "@/lib/audit";
import { legalAcceptance } from "@/lib/legal";

/** Aktive Mitgliedschaft samt Praxisname (für /login/vertraege, wo es noch keinen AuthContext gibt) */
export async function practiceMembership(userId: string, organizationId: string) {
  const [m] = await db
    .select({ role: memberships.role, practice: organizations.name })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), eq(memberships.organizationId, organizationId), eq(memberships.active, true)))
    .limit(1);
  return m ?? null;
}

/** Weitere aktive Praxen der Person: Offene Verträge der einen Praxis dürfen den Weg in die andere nicht versperren */
export async function otherPractices(userId: string, organizationId: string) {
  return db
    .select({ id: organizations.id, name: organizations.name })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), eq(memberships.active, true), ne(memberships.organizationId, organizationId)))
    .orderBy(asc(memberships.createdAt));
}

/**
 * AGB und AVV für eine vom Betreiber angelegte Praxis annehmen: speichert Version, Zeitpunkt und Person wie bei der
 * Selbstregistrierung und hebt die Sperre (`legalPending`) auf. false = keine Inhaber:in oder nichts (mehr) offen.
 */
export async function acceptContracts(userId: string, organizationId: string): Promise<boolean> {
  if ((await practiceMembership(userId, organizationId))?.role !== "owner") return false;
  const acceptance = legalAcceptance(userId);
  return withOrg(organizationId, async (tx) => {
    const [o] = await tx
      .update(organizations)
      .set({ settings: sql`(${organizations.settings} - 'legalPending') || ${JSON.stringify({ legalAcceptance: acceptance })}::jsonb` })
      .where(and(eq(organizations.id, organizationId), sql`${organizations.settings} ->> 'legalPending' = 'true'`))
      .returning({ id: organizations.id });
    if (!o) return false;
    await audit({ organizationId, userId, action: "legal.contracts_accepted", meta: { legal: acceptance } }, tx);
    return true;
  });
}
