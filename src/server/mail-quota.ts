import "server-only";
import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { mailRelayCounters, memberships, users } from "@/db/schema";
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinDateIso } from "@/lib/format";

/**
 * Tageskontingent einer Praxis auf dem Plattform-Mailserver (mail_relay_counters, Migration 0075): übersteht Neustarts und
 * gilt über mehrere App-Instanzen. Gezählt wird je Berliner Kalendertag; ältere Zeilen entfallen nach einer Woche.
 */
export async function takeDailyQuota(org: string, quota: string, max: number): Promise<boolean> {
  const day = berlinDateIso();
  return withOrg(org, async (tx) => {
    // atomar: parallele Mails warten auf die Zeile und sehen den neuen Stand; an der Grenze keine Zeile zurück, nichts gezählt
    const [row] = await tx
      .insert(mailRelayCounters)
      .values({ organizationId: org, day, quota, sent: 1 })
      .onConflictDoUpdate({
        target: [mailRelayCounters.organizationId, mailRelayCounters.day, mailRelayCounters.quota],
        set: { sent: sql`${mailRelayCounters.sent} + 1` },
        setWhere: lt(mailRelayCounters.sent, max),
      })
      .returning({ sent: mailRelayCounters.sent });
    if (row?.sent === 1) await tx.delete(mailRelayCounters).where(and(eq(mailRelayCounters.organizationId, org), lt(mailRelayCounters.day, addDaysIso(day, -7))));
    return !!row;
  });
}

/** Hat mindestens eine aktive Inhaber:in der Praxis ihre E-Mail-Adresse bestätigt (email-verification.ts)? */
export async function ownerAddressVerified(org: string): Promise<boolean> {
  const [m] = await db
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, org), eq(memberships.role, "owner"), eq(memberships.active, true), isNotNull(users.emailVerifiedAt)))
    .limit(1);
  return !!m;
}
