import "server-only";
import { notFound } from "next/navigation";
import { and, count, desc, eq, gt, gte, inArray, isNull, sql } from "drizzle-orm";
import { db, withBillingWrite, withOrg } from "@/db";
import { appointments, auditLog, invoices, memberships, organizations, patients, supportGrants, users } from "@/db/schema";
import { getSession, requestMeta } from "@/lib/auth/session";
import { BillingNotConfiguredError, getBillingPort, type BillingPort } from "@/integrations/stripe";
import { log } from "@/lib/log";
import { isPlanId, PLANS, seatCounts, voiceAddonActive, type PlanId } from "@/lib/plans";
import { websiteAddonActive } from "@/lib/website";
import { isDemoPractice } from "@/lib/demo-practice";
import { deletionBillingProblem, resumeBillingProblem } from "@/lib/subscription-cancel";
import { purgeStartedProblem } from "@/lib/org-deletion";
import { isAutoDeletion, needsManualNotice, readonlyExpiry, readonlyExpiryState, plannedDeletionDate, type MailOutcome, type ManualNoticeVia } from "@/lib/readonly-expiry";
import { platformDeletion, type PlatformDeletionKind } from "@/lib/org-deletion";
import { stopAutoDeletion } from "./readonly-expiry";

/**
 * Plattform-Konsole (SaaS-Betreiber). Zugang NUR für users.is_platform_admin MIT aktiver 2FA – sonst 404.
 * Kein Zugriff auf Patientendaten: nur Praxis-Stammdaten, Abo-Felder und anonyme Zählwerte.
 */
export async function requirePlatformAdmin() {
  const row = await getSession();
  if (!row || !row.session.verified || !row.user.isPlatformAdmin || !row.user.totpEnabled) notFound();
  return row;
}

export type PracticeOverview = {
  id: string;
  name: string;
  plan: string;
  subscriptionStatus: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  seats: number;
  usedSeats: number;
  createdAt: Date;
  patients: number;
  appointments30d: number;
  activeGrantForMe: boolean;
  /** KI-Telefon als Zusatzmodul gebucht (organizations.settings.voiceAddon) */
  voiceAddon: boolean;
  /** Praxis-Website als Zusatzmodul gebucht (organizations.settings.websiteAddon) */
  websiteAddon: boolean;
  /** Demo-Praxis mit erfundenen Daten (organizations.settings.demo, Bootstrap) */
  demo: boolean;
  /**
   * Löschantrag gestellt, Stripe-Abo aber nicht gekündigt (automatische Kündigung fehlgeschlagen), Rücknahme fehlgeschlagen
   * oder Löschlauf begonnen und abgebrochen (settings.purgeStartedAt) – Betreiber muss handeln
   */
  billingProblem: string | null;
  deletionRequestedAt: Date | null;
  /** Löschantrag aus dieser Konsole (sonst von der Praxis bzw. automatisch) */
  platformDeletion: PlatformDeletionKind | null;
  /** Testphase ohne Stripe-Konto: Löschen ohne Wartezeit möglich */
  canDeleteTest: boolean;
  invoices: number;
  /** Ende des Nur-Lesen-Modus angekündigt bzw. automatischer Löschantrag (AGB § 9 Nr. 2) */
  readonlyExpiry: {
    deletionAt: Date;
    auto: boolean;
    noticeSentAt: Date | null;
    noticeMail: MailOutcome | null;
    reminderMail: MailOutcome | null;
    manualNoticeAt: Date | null;
    manualNoticeVia: ManualNoticeVia | null;
    /** Pflichtaktion: Ankündigung nicht zugestellt, kein Vermerk – ohne ihn wird nicht automatisch gelöscht */
    needsManualNotice: boolean;
  } | null;
  /** Praxis-Inhaber:innen (Konto, kein Patientendatum) – für „Passwort-Reset senden“ */
  owners: { id: string; name: string; email: string }[];
};

/**
 * Übersicht aller Praxen. Zählwerte aus RLS-Tabellen werden je Praxis in withOrg() ermittelt
 * (die App-Rolle sieht nie mandantenübergreifend) – es werden nur Anzahlen gelesen, keine Inhalte.
 */
export async function listPractices(adminUserId: string): Promise<PracticeOverview[]> {
  const orgs = await db.select().from(organizations).orderBy(desc(organizations.createdAt)).limit(500);
  const seatRows = await db
    .select({ org: memberships.organizationId, role: memberships.role, n: count() })
    .from(memberships)
    .where(eq(memberships.active, true))
    .groupBy(memberships.organizationId, memberships.role);
  const ownerRows = await db
    .select({ org: memberships.organizationId, id: users.id, name: users.name, email: users.email })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.active, true), eq(memberships.role, "owner")));
  const since = new Date(Date.now() - 30 * 86_400_000);
  const now = new Date();
  const out: PracticeOverview[] = [];
  for (const o of orgs) {
    const c = await withOrg(o.id, async (tx) => {
      const [p] = await tx.select({ n: count() }).from(patients).where(eq(patients.organizationId, o.id));
      const [a] = await tx.select({ n: count() }).from(appointments).where(and(eq(appointments.organizationId, o.id), gte(appointments.startsAt, since)));
      const [i] = await tx.select({ n: count() }).from(invoices).where(eq(invoices.organizationId, o.id));
      const grants = await tx
        .select({ grantee: supportGrants.granteeUserId })
        .from(supportGrants)
        .where(and(eq(supportGrants.organizationId, o.id), isNull(supportGrants.revokedAt), gt(supportGrants.expiresAt, now)));
      return { patients: Number(p?.n ?? 0), invoices: Number(i?.n ?? 0), appointments30d: Number(a?.n ?? 0), grant: grants.some((g) => g.grantee === null || g.grantee === adminUserId) };
    });
    out.push({
      id: o.id,
      name: o.name,
      plan: o.plan,
      subscriptionStatus: o.subscriptionStatus,
      trialEndsAt: o.trialEndsAt,
      currentPeriodEnd: o.currentPeriodEnd,
      seats: o.seats,
      usedSeats: seatRows.filter((r) => r.org === o.id && seatCounts(r.role, o.plan)).reduce((s, r) => s + Number(r.n), 0),
      createdAt: o.createdAt,
      patients: c.patients,
      appointments30d: c.appointments30d,
      activeGrantForMe: c.grant,
      voiceAddon: voiceAddonActive(o.settings),
      websiteAddon: websiteAddonActive(o.settings),
      demo: isDemoPractice(o.settings),
      billingProblem: purgeStartedProblem(o.settings) ?? deletionBillingProblem(o) ?? resumeBillingProblem(o),
      deletionRequestedAt: o.deletionRequestedAt,
      platformDeletion: platformDeletion(o.settings, o.deletionRequestedAt),
      invoices: c.invoices,
      canDeleteTest: o.plan === "trial" && !o.stripeCustomerId && !o.stripeSubscriptionId,
      readonlyExpiry: expiryOverview(o, now),
      owners: ownerRows.filter((r) => r.org === o.id).map(({ id, name, email }) => ({ id, name, email })),
    });
  }
  return out;
}

async function platformAudit(organizationId: string, userId: string, action: string, meta: Record<string, unknown>) {
  const { ip } = await requestMeta().catch(() => ({ ip: null }));
  await db.insert(auditLog).values({ organizationId, userId, action, entity: "organization", entityId: organizationId, meta, ip });
}

function expiryOverview(o: typeof organizations.$inferSelect, now: Date): PracticeOverview["readonlyExpiry"] {
  const st = readonlyExpiryState(o.settings);
  const auto = isAutoDeletion(o.settings);
  const info = readonlyExpiry(o, now);
  if (!info || !(st.noticeSentAt || auto)) return null;
  return {
    deletionAt: plannedDeletionDate(info, st, auto ? o.deletionRequestedAt : null, now),
    auto,
    noticeSentAt: st.noticeSentAt ? new Date(st.noticeSentAt) : null,
    noticeMail: st.noticeMail,
    reminderMail: st.reminderMail,
    manualNoticeAt: st.manualNoticeAt ? new Date(st.manualNoticeAt) : null,
    manualNoticeVia: st.manualNoticeVia,
    needsManualNotice: needsManualNotice(st) && !o.deletionRequestedAt,
  };
}

export async function setPracticePlan(adminUserId: string, organizationId: string, plan: PlanId, seats: number) {
  if (!isPlanId(plan)) throw new Error("Tarif ungültig");
  const info = PLANS[plan];
  const s = Math.max(1, Math.min(seats, info.maxSeats ?? 999));
  const [before] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  if (!before) throw new Error("Praxis nicht gefunden");
  // Kostenlos: kein Abo (sonst blockiert „aktiv“ später den Checkout für ein Upgrade)
  const status = plan === "trial" ? "trialing" : plan === "free" ? "none" : "active";
  await withBillingWrite(db, (bw) => bw.update(organizations).set({ plan, seats: s, subscriptionStatus: status, pastDueSince: null }).where(eq(organizations.id, organizationId)));
  await platformAudit(organizationId, adminUserId, "platform.plan_changed", {
    from: { plan: before.plan, seats: before.seats, status: before.subscriptionStatus },
    to: { plan, seats: s, status },
  });
  await stopAutoDeletion(db, organizationId, { trigger: "platform.plan_changed", userId: adminUserId });
}

export async function extendTrial(adminUserId: string, organizationId: string, days: number) {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("1 bis 90 Tage");
  const [o] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  if (!o) throw new Error("Praxis nicht gefunden");
  const base = Math.max(Date.now(), o.trialEndsAt?.getTime() ?? 0);
  const trialEndsAt = new Date(base + days * 86_400_000);
  await withBillingWrite(db, (bw) => bw.update(organizations).set({ trialEndsAt, plan: "trial", subscriptionStatus: "trialing", pastDueSince: null }).where(eq(organizations.id, organizationId)));
  await platformAudit(organizationId, adminUserId, "platform.trial_extended", { days, from: o.trialEndsAt?.toISOString() ?? null, to: trialEndsAt.toISOString() });
  await stopAutoDeletion(db, organizationId, { trigger: "platform.trial_extended", userId: adminUserId });
}

/** Zusatzmodul KI-Telefon an-/abschalten (bis zur Stripe-Anbindung manuell durch den Betreiber). */
export async function setVoiceAddon(adminUserId: string, organizationId: string, on: boolean) {
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, organizationId));
  if (!o) throw new Error("Praxis nicht gefunden");
  await withBillingWrite(db, (bw) => bw
    .update(organizations)
    .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || jsonb_build_object('voiceAddon', ${on}::boolean)` })
    .where(eq(organizations.id, organizationId)));
  await platformAudit(organizationId, adminUserId, "platform.voice_addon", { from: voiceAddonActive(o.settings), to: on });
}

/** Zusatzmodul Praxis-Website an-/abschalten (Starter; bis zur Stripe-Anbindung manuell durch den Betreiber). */
export async function setWebsiteAddon(adminUserId: string, organizationId: string, on: boolean) {
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, organizationId));
  if (!o) throw new Error("Praxis nicht gefunden");
  await withBillingWrite(db, (bw) => bw
    .update(organizations)
    .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || jsonb_build_object('websiteAddon', ${on}::boolean)` })
    .where(eq(organizations.id, organizationId)));
  await platformAudit(organizationId, adminUserId, "platform.website_addon", { from: websiteAddonActive(o.settings), to: on });
}

/** Praxen, deren laufendes Abo ohne Umsatzsteuer abgerechnet wird; null ohne Stripe. Nur lesen. */
export async function subscriptionsWithoutTax(port: BillingPort = getBillingPort()) {
  if (port.isMock) return null;
  const none = { practices: [] as { id: string; name: string }[], unknown: 0, truncated: false };
  try {
    const { subscriptions, truncated } = await port.subscriptionsWithoutTax();
    const customers = [...new Set(subscriptions.map((s) => s.customerId).filter((c): c is string => !!c))];
    const rows = customers.length
      ? await db.select({ id: organizations.id, name: organizations.name, customer: organizations.stripeCustomerId }).from(organizations).where(inArray(organizations.stripeCustomerId, customers)).orderBy(organizations.name)
      : [];
    const known = new Set(rows.map((r) => r.customer));
    return { practices: rows.map(({ id, name }) => ({ id, name })), unknown: subscriptions.filter((s) => !known.has(s.customerId)).length, truncated, error: false };
  } catch (e) {
    log.error("billing.tax_check_failed", { error: e instanceof Error ? e.message : String(e) });
    return { ...none, error: true };
  }
}

/** Umsatzsteuer im laufenden Abo einer Praxis ergänzen – ab der nächsten Rechnung, bewusst durch den Betreiber. */
export async function addSubscriptionTax(adminUserId: string, organizationId: string, port: BillingPort = getBillingPort()): Promise<{ ok: string } | { error: string }> {
  const [o] = await db.select({ customer: organizations.stripeCustomerId }).from(organizations).where(eq(organizations.id, organizationId));
  if (!o?.customer || port.isMock) return { error: "Zu dieser Praxis gibt es kein Abo bei Stripe." };
  try {
    const subscriptions = await port.ensureSubscriptionTax(o.customer);
    if (!subscriptions.length) return { ok: "Alle laufenden Abos dieser Praxis werden schon mit Umsatzsteuer berechnet." };
    await platformAudit(organizationId, adminUserId, "platform.subscription_tax_added", { subscriptions });
    return { ok: "Umgestellt. Ab der nächsten Rechnung kommen 19 % USt dazu." };
  } catch (e) {
    const reason = e instanceof BillingNotConfiguredError ? e.message : null;
    log.error("billing.tax_missing", { organizationId, error: e instanceof Error ? e.message : String(e) });
    // Bei mehreren Abos kann ein Teil schon umgestellt sein – deshalb auch den Fehlversuch festhalten
    await platformAudit(organizationId, adminUserId, "platform.subscription_tax_failed", { error: e instanceof Error ? e.name : "unbekannt" });
    return { error: reason ?? "Stripe hat die Umstellung nicht bestätigt. Bitte die Seite neu laden und nachsehen, ob die Praxis noch in der Liste steht." };
  }
}
