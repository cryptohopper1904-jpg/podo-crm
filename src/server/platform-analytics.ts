import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { memberships, organizations, users } from "@/db/schema";
import { isDemoPractice } from "@/lib/demo-practice";
import { berlinDateIso } from "@/lib/format";
import { legalPending } from "@/lib/legal";
import type { OnboardingProgress } from "@/lib/onboarding";
import { analyze, type Analytics, type PracticeFacts } from "@/lib/platform-analytics";
import { cancelStateFromSettings } from "@/lib/subscription-cancel";
import { lastMonths } from "./platform-stats";

export const ANALYTICS_MONTHS = 12;

/**
 * Abo- und Wachstumszahlen aller Praxen. Aus mandantengeschützten Tabellen kommen nur exists() und Monate (je Praxis in
 * withOrg/RLS), nie Inhalte oder Patientendaten. Endgültig gelöschte Praxen fehlen auch rückwirkend.
 */
export async function platformAnalytics(now = new Date()): Promise<Analytics> {
  const orgs = await db.select().from(organizations).orderBy(asc(organizations.createdAt));
  const logins = new Map(
    (
      await db
        .select({ org: memberships.organizationId, last: sql<string | null>`max(${users.lastLoginAt})` })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.active, true))
        .groupBy(memberships.organizationId)
    ).map((r) => [r.org, r.last ? new Date(r.last) : null]),
  );
  const facts: PracticeFacts[] = [];
  for (const o of orgs) facts.push(await practiceFacts(o, logins.get(o.id) ?? null));
  return analyze(facts, lastMonths(ANALYTICS_MONTHS, berlinDateIso(now)), now, (d) => berlinDateIso(d).slice(0, 7));
}

/** Grunddaten einer Praxis für die Auswertung */
export async function practiceFacts(o: typeof organizations.$inferSelect, lastLoginAt: Date | null): Promise<PracticeFacts> {
  const settings = o.settings as Record<string, unknown> | null;
  const onboarding = (o.onboarding ?? {}) as OnboardingProgress;
  const excluded = o.plan === "internal" || isDemoPractice(settings);
  const use = excluded ? null : await usage(o.id);
  return {
    organizationId: o.id,
    practiceName: o.name,
    plan: o.plan,
    subscriptionStatus: o.subscriptionStatus,
    stripeSubscriptionId: o.stripeSubscriptionId,
    seats: o.seats,
    trialEndsAt: o.trialEndsAt,
    createdAt: o.createdAt,
    cancelAtPeriodEnd: cancelStateFromSettings(settings).cancelAtPeriodEnd,
    excluded,
    contractsOpen: legalPending(settings),
    setupOpen: (onboarding.guided === true || onboarding.paused === true) && !onboarding.done,
    hasAppointment: use?.appointment === true,
    hasInvoice: use?.invoice === true,
    lastLoginAt,
    startedMonths: use?.started ?? [],
    endedMonths: use?.ended ?? [],
  };
}

/** Beginn und Ende von Abos stehen als „billing.event“ im Protokoll der Praxis (src/server/billing.ts) */
async function usage(org: string) {
  return withOrg(org, async (tx) => {
    const months = (type: string) => sql`array(
      select distinct to_char(at at time zone 'Europe/Berlin', 'YYYY-MM') from audit_log
      where organization_id = ${org} and action = 'billing.event' and meta ->> 'type' = ${type})`;
    const r = await tx.execute<{ appointment: boolean; invoice: boolean; started: string[]; ended: string[] }>(sql`
      select
        exists(select 1 from appointments where organization_id = ${org}) as appointment,
        exists(select 1 from invoices where organization_id = ${org} and status <> 'draft') as invoice,
        ${months("checkout.session.completed")} as started,
        ${months("customer.subscription.deleted")} as ended`);
    return r.rows[0];
  });
}
