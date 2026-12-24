/** Abo der Praxis: nie zwei laufende Abos, kein Bezahlvorgang ohne Umsatzsteuer. Stripe ist eine Attrappe. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { BillingNotConfiguredError, type BillingPort, type CheckoutInput } from "@/integrations/stripe/types";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

describe.skipIf(!TEST_DB)("Bezahlvorgang (DB, Attrappe)", () => {
  const f = fixtures(TEST_DB!);
  let checkout: typeof import("./checkout"), billing: typeof import("./billing");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    [checkout, billing] = await Promise.all([import("./checkout"), import("./billing")]);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  const fake = () => {
    const s = { subs: [] as { status: string }[], open: 0, customers: 0, sessions: [] as CheckoutInput[], expired: 0, taxError: null as Error | null, delay: 0 };
    const port = {
      isMock: false,
      listSubscriptions: async () => s.subs,
      createCustomer: async (i: { organizationId: string }) => (s.customers++, { id: `cus_${i.organizationId.replace(/-/g, "")}` }),
      expireOpenCheckouts: async () => { s.expired += s.open; s.open = 0; },
      createCheckoutSession: async (i: CheckoutInput) => {
        await new Promise((r) => setTimeout(r, s.delay));
        if (s.taxError) throw s.taxError;
        s.sessions.push(i);
        s.open++;
        return { id: "cs", url: "https://checkout.example/x" };
      },
      ensureSubscriptionTax: async () => { if (s.taxError) throw s.taxError; return []; },
      createPortalSession: async () => ({ url: "https://portal.example/x" }),
    };
    return { s, port: port as unknown as BillingPort };
  };
  const input = (org: string) => ({ organizationId: org, email: "inhaber@example.invalid", plan: "praxis" as const, seats: 2, successUrl: "https://x/ok", cancelUrl: "https://x/no" });
  const row = async (org: string) => (await f.pool.query("select plan, seats, stripe_customer_id, stripe_subscription_id from organizations where id=$1", [org])).rows[0];

  it("fester Kunde vor der ersten Zahlung; bezahltes Abo ohne Webhook sperrt den zweiten Bezahlvorgang", async () => {
    const org = await f.org();
    const { s, port } = fake();
    expect(await checkout.startCheckout(port, input(org))).toEqual({ url: "https://checkout.example/x" });
    expect(s.sessions[0].customerId).toBe((await row(org)).stripe_customer_id);
    // zweites Fenster, noch nicht bezahlt: alter Vorgang wird beendet, nur einer bleibt offen
    expect(await checkout.startCheckout(port, input(org))).toHaveProperty("url");
    expect([s.customers, s.expired, s.open]).toEqual([1, 1, 1]);
    for (const status of ["active", "incomplete", "past_due", "unpaid", "paused", "trialing"]) {
      s.subs = [{ status }];
      expect(await checkout.startCheckout(port, input(org))).toEqual({ error: checkout.ALREADY_SUBSCRIBED });
    }
    s.subs = [{ status: "canceled" }];
    expect(await checkout.startCheckout(port, input(org))).toHaveProperty("url");
  });

  it("zwei gleichzeitige Klicks öffnen einen Bezahlvorgang", async () => {
    const org = await f.org();
    const { s, port } = fake();
    s.delay = 300;
    const r = await Promise.all([checkout.startCheckout(port, input(org)), checkout.startCheckout(port, input(org))]);
    expect(r.filter((x) => "url" in x)).toHaveLength(1);
    expect(s.sessions).toHaveLength(1);
  });

  it("ohne USt-Einstellung klare Meldung, Kunde bleibt gemerkt; das Kundenportal öffnet trotzdem", async () => {
    const org = await f.org();
    const { s, port } = fake();
    s.taxError = new BillingNotConfiguredError("Umsatzsteuer fehlt");
    expect(await checkout.startCheckout(port, input(org))).toEqual({ error: expect.stringMatching(/noch nicht vollständig eingerichtet.*nichts gebucht/) });
    expect((await row(org)).stripe_customer_id).toMatch(/^cus_/);
    expect(await checkout.openPortal(port, { organizationId: org, customerId: "cus_x", returnUrl: "https://x" })).toEqual({ url: "https://portal.example/x" });
  });

  it("Webhook: zweites bezahltes Abo überschreibt das laufende nicht und wird vermerkt", async () => {
    const org = await f.org();
    const prices = { starter: "price_s", praxis: "price_p", plus: "price_x", seat: "price_seat" };
    const cus = `cus_${org.replace(/-/g, "")}`;
    const ev = (sub: string, plan: string, seats: string) =>
      ({ id: `evt_${sub}_${org}`, type: "checkout.session.completed", created: Math.floor(Date.now() / 1000), data: { object: { mode: "subscription", client_reference_id: org, customer: cus, subscription: sub, payment_status: "paid", metadata: { plan, seats } } } }) as never;
    expect(await billing.processBillingEvent(ev("sub_eins", "praxis", "3"), { prices })).toBe("processed");
    expect(await billing.processBillingEvent(ev("sub_zwei", "starter", "1"), { prices })).toBe("ignored");
    expect(await row(org)).toMatchObject({ plan: "praxis", seats: 3, stripe_subscription_id: "sub_eins" });
    expect((await f.pool.query("select error from billing_events where external_id=$1", [`evt_sub_zwei_${org}`])).rows[0].error).toMatch(/Zweites Abo/);
  });
});
