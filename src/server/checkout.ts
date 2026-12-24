import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, withBillingWrite } from "@/db";
import { organizations } from "@/db/schema";
import { BillingNotConfiguredError, type BillingPort } from "@/integrations/stripe/types";
import type { PaidPlan } from "@/lib/plans";
import { hasRunningSubscription, STRIPE_LIVE_STATUSES } from "@/lib/subscription-cancel";
import { log } from "@/lib/log";

export const ALREADY_SUBSCRIBED = "Es besteht bereits ein Abo. Tarif und Plätze änderst du über „Rechnungen & Zahlungsart“, eine Kündigung nimmst du unter „Abo kündigen“ zurück.";

/**
 * Bezahlvorgang starten – je Praxis höchstens ein laufendes Abo und ein offener Bezahlvorgang.
 *
 * Der Webhook kommt erst nach der Zahlung: Bis dahin weiß PodoHero nichts vom ersten Abo. Deshalb zählt hier, was Stripe
 * selbst meldet. Dafür hat jede Praxis schon vor dem ersten Bezahlvorgang einen festen Stripe-Kunden. Die Sperre je Praxis
 * verhindert, dass zwei gleichzeitige Klicks zwei Vorgänge öffnen; ältere offene Vorgänge (anderes Fenster) werden beendet.
 */
export async function startCheckout(
  port: BillingPort,
  input: { organizationId: string; email: string | null; plan: PaidPlan; seats: number; successUrl: string; cancelUrl: string },
): Promise<{ url: string } | { error: string }> {
  const orgId = input.organizationId;
  try {
    const r = await db.transaction(async (tx): Promise<{ url: string } | { error: string } | { failure: unknown }> => {
      const lock = await tx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${`billing-checkout:${orgId}`}, 0)) as ok`);
      if (!lock.rows[0]?.ok) return { error: "Der Bezahlvorgang wird gerade vorbereitet – bitte einen Moment warten." };
      const [org] = await tx
        .select({ plan: organizations.plan, subscriptionStatus: organizations.subscriptionStatus, stripeCustomerId: organizations.stripeCustomerId, stripeSubscriptionId: organizations.stripeSubscriptionId })
        .from(organizations)
        .where(eq(organizations.id, orgId));
      if (!org) return { error: "Praxis nicht gefunden." };
      if (org.plan !== "free" && hasRunningSubscription(org)) return { error: ALREADY_SUBSCRIBED };

      let customerId = org.stripeCustomerId;
      if (customerId) {
        const subs = await port.listSubscriptions(customerId);
        if (subs.some((s) => (STRIPE_LIVE_STATUSES as readonly string[]).includes(s.status))) return { error: ALREADY_SUBSCRIBED };
        await port.expireOpenCheckouts(customerId);
      } else {
        customerId = (await port.createCustomer({ organizationId: orgId, email: input.email })).id;
        const id = customerId;
        await withBillingWrite(tx, (bw) => bw.update(organizations).set({ stripeCustomerId: id }).where(and(eq(organizations.id, orgId), isNull(organizations.stripeCustomerId))));
      }
      // Fehler als Wert zurückgeben: Der angelegte Stripe-Kunde bleibt gespeichert, der nächste Versuch nutzt ihn wieder
      return port.createCheckoutSession({ ...input, customerId }).then(({ url }) => ({ url }), (failure: unknown) => ({ failure }));
    });
    if ("failure" in r) throw r.failure;
    return r;
  } catch (e) {
    log.error("billing.checkout_failed", { organizationId: orgId, error: e instanceof Error ? e.message : String(e) });
    if (e instanceof BillingNotConfiguredError) return { error: "Die Zahlungsabwicklung ist noch nicht vollständig eingerichtet. Es wurde nichts gebucht. Bitte melde dich beim Support." };
    return { error: "Der Bezahlvorgang konnte nicht gestartet werden. Es wurde nichts gebucht. Bitte versuch es später erneut." };
  }
}

/**
 * Kundenportal öffnen (Tarif, Plätze, Zahlungsart, Rechnungen). Ältere Abos ohne Umsatzsteuer werden vorher ergänzt, damit
 * auch Platz- und Tarifänderungen mit USt berechnet werden. Das Portal öffnet auch, wenn das scheitert – die Praxis muss
 * immer an Rechnungen und Kündigung kommen.
 */
export async function openPortal(port: BillingPort, input: { organizationId: string; customerId: string; returnUrl: string }): Promise<{ url: string }> {
  try {
    const changed = await port.ensureSubscriptionTax(input.customerId);
    if (changed.length) log.info("billing.tax_added", { organizationId: input.organizationId, subscriptions: changed });
  } catch (e) {
    log.error("billing.tax_missing", { organizationId: input.organizationId, error: e instanceof Error ? e.message : String(e) });
  }
  return port.createPortalSession({ customerId: input.customerId, returnUrl: input.returnUrl });
}
