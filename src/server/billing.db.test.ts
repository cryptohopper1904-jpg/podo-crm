/** Stripe-Webhooks → Abo: idempotent (Wiederholung, parallele Zustellung), sichere Zuordnung, Plätze. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { StripeEvent } from "@/integrations/stripe/types";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Abo-Abrechnung (DB)", () => {
  const f = fixtures(TEST_DB!);
  let billing: typeof import("./billing");
  const prices = { starter: "price_s", praxis: "price_p", plus: "price_x", seat: "price_seat" };
  const sfx = () => Math.random().toString(36).slice(2, 10);

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    billing = await import("./billing");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const orgRow = async (id: string) =>
    (await f.pool.query("select plan, subscription_status, seats, stripe_customer_id, stripe_subscription_id, current_period_end from organizations where id = $1", [id])).rows[0];

  it("checkout.session.completed genau einmal – auch parallel und wiederholt", async () => {
    const org = await f.org();
    const ev: StripeEvent = {
      id: `evt_${sfx()}`,
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { mode: "subscription", client_reference_id: org, customer: `cus_${sfx()}`, subscription: "sub_1", metadata: { plan: "praxis", seats: "3" } } },
    };
    const results = await Promise.all([1, 2, 3].map(() => billing.processBillingEvent(ev, { prices })));
    expect(results.filter((r) => r === "processed")).toHaveLength(1);
    expect(results.filter((r) => r === "duplicate")).toHaveLength(2);
    expect(await billing.processBillingEvent(ev, { prices })).toBe("duplicate");
    const o = await orgRow(org);
    expect(o).toMatchObject({ plan: "praxis", subscription_status: "active", seats: 3, stripe_subscription_id: "sub_1" });
    const rows = (await f.pool.query("select organization_id, processed_at from billing_events where external_id = $1", [ev.id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].organization_id).toBe(org);
    expect(rows[0].processed_at).not.toBeNull();
  });

  it("Folge-Events über die Kunden-ID; veraltete Events und fremde Kunden ändern nichts", async () => {
    const org = await f.org();
    const cus = `cus_${sfx()}`;
    const created = Math.floor(Date.now() / 1000);
    await billing.processBillingEvent(
      { id: `evt_${sfx()}`, type: "checkout.session.completed", created, data: { object: { client_reference_id: org, customer: cus, metadata: { plan: "starter", seats: "1" } } } },
      { prices },
    );
    const end = created + 30 * 86400;
    expect(
      await billing.processBillingEvent(
        { id: `evt_${sfx()}`, type: "customer.subscription.updated", created: created + 10, data: { object: { id: "sub_9", customer: cus, status: "active", current_period_end: end, items: { data: [{ price: { id: "price_x" }, quantity: 1 }] } } } },
        { prices },
      ),
    ).toBe("processed");
    expect(await orgRow(org)).toMatchObject({ plan: "plus", seats: 3, stripe_subscription_id: "sub_9" });
    // älteres Event (Reihenfolge vertauscht) → ignoriert
    expect(
      await billing.processBillingEvent(
        { id: `evt_${sfx()}`, type: "customer.subscription.updated", created: created + 5, data: { object: { id: "sub_9", customer: cus, status: "past_due" } } },
        { prices },
      ),
    ).toBe("ignored");
    expect((await orgRow(org)).subscription_status).toBe("active");
    // Metadaten zeigen auf diese Praxis, aber anderer Stripe-Kunde → nicht übernommen
    expect(
      await billing.processBillingEvent(
        { id: `evt_${sfx()}`, type: "customer.subscription.deleted", created: created + 20, data: { object: { id: "sub_x", customer: "cus_fremd", metadata: { organizationId: org } } } },
        { prices },
      ),
    ).toBe("unassigned");
    expect((await orgRow(org)).subscription_status).toBe("active");
    // Zahlung fehlgeschlagen
    expect(await billing.processBillingEvent({ id: `evt_${sfx()}`, type: "invoice.payment_failed", created: created + 30, data: { object: { customer: cus } } }, { prices })).toBe("processed");
    expect((await orgRow(org)).subscription_status).toBe("past_due");
    // unbekannter Kunde
    expect(await billing.processBillingEvent({ id: `evt_${sfx()}`, type: "invoice.payment_failed", created, data: { object: { customer: "cus_unbekannt" } } }, { prices })).toBe("unassigned");
  });

  it("Zahlungsverzug: Beginn wird beim ersten past_due gespeichert, nicht mit der neuen Periode verschoben (L-6)", async () => {
    const org = await f.org();
    const cus = `cus_${sfx()}`;
    const t0 = Math.floor(Date.now() / 1000) - 40 * 86400;
    const since = async () => (await f.pool.query("select past_due_since, current_period_end, subscription_status from organizations where id = $1", [org])).rows[0];
    const send = (type: string, created: number, object: Record<string, unknown>, previous?: Record<string, unknown>) =>
      billing.processBillingEvent({ id: `evt_${sfx()}`, type, created, data: { object, ...(previous ? { previous_attributes: previous } : {}) } }, { prices });
    await send("checkout.session.completed", t0, { client_reference_id: org, customer: cus, subscription: "sub_v", metadata: { plan: "starter", seats: "1" } });
    const item = { items: { data: [{ price: { id: "price_s" }, quantity: 1 }] } };
    // Verlängerung: Stripe setzt die neue Periode schon vor dem Zahlungsversuch (Status noch „active“)
    const renewal = t0 + 30 * 86400;
    const newEnd = renewal + 30 * 86400;
    await send("customer.subscription.updated", renewal, { id: "sub_v", customer: cus, status: "active", current_period_end: newEnd, ...item });
    expect((await since()).past_due_since).toBeNull();
    // Zahlung scheitert eine Stunde später
    const failed = renewal + 3600;
    await send("invoice.payment_failed", failed, { customer: cus });
    let o = await since();
    expect(o.subscription_status).toBe("past_due");
    expect(Math.floor(o.past_due_since.getTime() / 1000)).toBe(failed);
    expect(Math.floor(o.current_period_end.getTime() / 1000)).toBe(newEnd);
    // weitere past_due-Events (Wiederholungsversuche) verschieben den Beginn nicht
    await send("customer.subscription.updated", failed + 3 * 86400, { id: "sub_v", customer: cus, status: "past_due", current_period_end: newEnd, ...item });
    await send("invoice.payment_failed", failed + 5 * 86400, { customer: cus });
    expect(Math.floor((await since()).past_due_since.getTime() / 1000)).toBe(failed);
    // Zugriff: 14 Tage ab Verzugsbeginn – nicht ab dem (neuen) Periodenende
    const { accessMode } = await import("@/lib/plans");
    const row = await since();
    const billingState = { plan: "starter", subscriptionStatus: row.subscription_status, trialEndsAt: null, currentPeriodEnd: row.current_period_end, pastDueSince: row.past_due_since, seats: 1 };
    expect(accessMode(billingState, new Date((failed + 13 * 86400) * 1000)).mode).toBe("full");
    expect(accessMode(billingState, new Date((failed + 15 * 86400) * 1000))).toEqual({ mode: "readonly", reason: "payment_overdue" });
    // bezahlt → Verzug beendet; ein späterer Verzug beginnt neu
    await send("customer.subscription.updated", failed + 6 * 86400, { id: "sub_v", customer: cus, status: "active", current_period_end: newEnd, ...item }, { status: "past_due" });
    expect((await since()).past_due_since).toBeNull();
    await send("invoice.payment_failed", failed + 40 * 86400, { customer: cus });
    o = await since();
    expect(Math.floor(o.past_due_since.getTime() / 1000)).toBe(failed + 40 * 86400);
  });

  it("Zahlungsverzug bleibt beim Ende des Abos stehen: keine zweite Kulanz nach der Kündigung durch Stripe", async () => {
    const org = await f.org();
    const cus = `cus_${sfx()}`;
    const t0 = Math.floor(Date.now() / 1000) - 60 * 86400;
    const row = async () => (await f.pool.query("select past_due_since, current_period_end, subscription_status from organizations where id = $1", [org])).rows[0];
    const send = (type: string, created: number, object: Record<string, unknown>) => billing.processBillingEvent({ id: `evt_${sfx()}`, type, created, data: { object } }, { prices });
    const item = { items: { data: [{ price: { id: "price_s" }, quantity: 1 }] } };
    await send("checkout.session.completed", t0, { client_reference_id: org, customer: cus, subscription: "sub_k", metadata: { plan: "starter", seats: "1" } });
    const failed = t0 + 30 * 86400;
    await send("invoice.payment_failed", failed, { customer: cus, subscription: "sub_k" });
    // Stripe gibt nach den Wiederholungsversuchen auf (22 Tage später) und beendet das Abo
    const ended = failed + 22 * 86400;
    await send("customer.subscription.deleted", ended, { id: "sub_k", customer: cus, status: "canceled", current_period_end: ended, ...item });
    const o = await row();
    expect(o.subscription_status).toBe("canceled");
    expect(Math.floor(o.past_due_since.getTime() / 1000)).toBe(failed);
    const { accessMode } = await import("@/lib/plans");
    expect(accessMode({ plan: "starter", subscriptionStatus: "canceled", trialEndsAt: null, currentPeriodEnd: o.current_period_end, pastDueSince: o.past_due_since, seats: 1 }, new Date((ended + 86400) * 1000))).toEqual({ mode: "readonly", reason: "canceled" });
  });

  describe("neues Abo per Lastschrift (Zahlung noch offen): die Kulanz beginnt nicht von vorn", () => {
    const now = Math.floor(Date.now() / 1000);
    const D = 86400;
    const item = { items: { data: [{ price: { id: "price_s" }, quantity: 1 }] } };
    /** Praxis mit beendetem Abo (`state`), danach neues Abo „sub_neu“ mit noch nicht bezahlter Lastschrift */
    const setup = async (state: string) => {
      const org = await f.org();
      const cus = `cus_${sfx()}`;
      await f.pool.query(`update organizations set stripe_customer_id = $2, ${state} where id = $1`, [org, cus]);
      const send = (type: string, created: number, object: Record<string, unknown>, previous?: Record<string, unknown>) =>
        billing.processBillingEvent({ id: `evt_${sfx()}`, type, created, data: { object: { customer: cus, ...object }, ...(previous ? { previous_attributes: previous } : {}) } }, { prices });
      const row = async () => (await f.pool.query("select plan, past_due_since, current_period_end, subscription_status, trial_ends_at, stripe_subscription_id from organizations where id = $1", [org])).rows[0];
      const mode = async (at: number) => {
        const { accessMode } = await import("@/lib/plans");
        const o = await row();
        return accessMode({ plan: o.plan, subscriptionStatus: o.subscription_status, trialEndsAt: o.trial_ends_at, currentPeriodEnd: o.current_period_end, pastDueSince: o.past_due_since, seats: 1 }, new Date(at * 1000)).mode;
      };
      const checkout = (payment_status: string) => send("checkout.session.completed", now, { client_reference_id: org, subscription: "sub_neu", payment_status, metadata: { plan: "starter", seats: "1" } });
      const sub = (created: number, status: string, previous?: string, start = now) =>
        send("customer.subscription.updated", created, { id: "sub_neu", status, start_date: now, current_period_start: start, current_period_end: start + 30 * D, ...item }, previous ? { status: previous } : undefined);
      const invoice = (type: string, created: number, extra: Record<string, unknown> = {}) => send(type, created, { subscription: "sub_neu", total: 4900, billing_reason: "subscription_cycle", ...extra });
      return { org, send, row, mode, checkout, sub, invoice };
    };
    const VERZUG = "plan = 'starter', subscription_status = 'canceled', stripe_subscription_id = 'sub_alt', current_period_end = now() - interval '5 days', past_due_since = now() - interval '40 days'";
    const GEKUENDIGT = "plan = 'starter', subscription_status = 'canceled', stripe_subscription_id = 'sub_alt', current_period_end = now() - interval '40 days', past_due_since = null";
    const TEST_ABGELAUFEN = "plan = 'trial', subscription_status = 'trialing', trial_ends_at = now() - interval '40 days', past_due_since = null";

    for (const [name, state] of [["nach Verzug beendet", VERZUG], ["regulär beendet", GEKUENDIGT], ["Testphase abgelaufen", TEST_ABGELAUFEN]] as const) {
      it(`${name}: Lastschrift läuft (aktiv) und scheitert → sofort wieder nur lesbar`, async () => {
        const t = await setup(state);
        expect(await t.mode(now)).toBe("readonly");
        await t.checkout("unpaid");
        await t.sub(now + 1, "active", "incomplete");
        expect(await t.mode(now + 60)).toBe("full");
        await t.invoice("invoice.payment_failed", now + 5 * D, { billing_reason: "subscription_create" });
        expect((await t.row()).subscription_status).toBe("past_due");
        expect(await t.mode(now + 5 * D + 60)).toBe("readonly");
      });
      it(`${name}: neues Abo zunächst „incomplete“ → keine neue Kulanz`, async () => {
        const t = await setup(state);
        await t.checkout("unpaid");
        await t.sub(now + 1, "incomplete");
        expect(await t.mode(now + 60)).toBe("readonly");
      });
    }

    for (const [name, state, failed] of [["nach Verzug beendet", VERZUG, "readonly"], ["ohne Schulden gekündigt", GEKUENDIGT, "full"], ["Testphase abgelaufen", TEST_ABGELAUFEN, "full"]] as const) {
      it(`${name}, dann Kostenlos-Tarif: scheitert die neue Lastschrift → ${failed === "full" ? "14 Tage Kulanz" : "sofort nur lesbar"}; bezahlt → frei`, async () => {
        for (const paid of [false, true]) {
          const t = await setup(state);
          const owner = await f.user(t.org);
          expect(await billing.switchToFreePlan(t.org, owner)).toMatchObject({ ok: true });
          expect(await t.mode(now)).toBe("full");
          await t.checkout("unpaid");
          await t.sub(now + D, "active");
          expect(await t.mode(now + D)).toBe("full");
          if (paid) await t.invoice("invoice.paid", now + 5 * D, { billing_reason: "subscription_create" });
          else await t.invoice("invoice.payment_failed", now + 5 * D, { billing_reason: "subscription_create" });
          expect(await t.mode(now + 5 * D + 60)).toBe(paid ? "full" : failed);
          if (!paid) expect(await t.mode(now + 20 * D)).toBe("readonly");
          expect((await t.row()).past_due_since === null).toBe(paid);
        }
      });
    }

    it("erst die bezahlte Rechnung beendet den Verzug; ein späterer Verzug hat wieder volle 14 Tage", async () => {
      const t = await setup(VERZUG);
      await t.checkout("unpaid");
      await t.sub(now + 1, "active");
      expect((await t.row()).past_due_since).not.toBeNull();
      // Rechnung über 0 €, Rechnung eines anderen Abos, Zahlung aus der Zeit vor dem Verzug: ändern nichts
      expect(await t.invoice("invoice.paid", now + 2, { total: 0 })).toBe("ignored");
      expect(await t.invoice("invoice.paid", now + 2, { subscription: "sub_alt" })).toBe("ignored");
      expect(await t.invoice("invoice.paid", now - 50 * D)).toBe("ignored");
      expect((await t.row()).past_due_since).not.toBeNull();
      expect(await t.invoice("invoice.paid", now + 6 * D, { billing_reason: "subscription_create" })).toBe("processed");
      expect((await t.row()).past_due_since).toBeNull();
      // invoice.paid verschiebt den Event-Stand nicht: ein etwas älteres Abo-Event wird noch verarbeitet
      await t.sub(now + 6 * D - 5, "active");
      const failed = now + 31 * D;
      await t.sub(failed - 3600, "active", undefined, failed - 3600); // Verlängerung vor dem Zahlungsversuch
      await t.invoice("invoice.payment_failed", failed);
      expect(await t.mode(failed + 13 * D)).toBe("full");
      expect(await t.mode(failed + 15 * D)).toBe("readonly");
    });

    it("im Verzug bezahlte ältere Rechnung beendet ihn nicht, die erste Rechnung des Abos schon", async () => {
      const t = await setup(VERZUG);
      await t.checkout("unpaid");
      await t.sub(now + 1, "incomplete");
      expect(await t.invoice("invoice.paid", now + 10)).toBe("ignored");
      expect((await t.row()).past_due_since).not.toBeNull();
      expect(await t.invoice("invoice.paid", now + 20, { billing_reason: "subscription_create" })).toBe("processed");
      expect((await t.row()).past_due_since).toBeNull();
    });

    it("sofort bezahlt (Karte) und Rückfallweg ohne invoice.paid: erste Verlängerung beendet den Verzug", async () => {
      const a = await setup(VERZUG);
      await a.checkout("paid");
      expect((await a.row()).past_due_since).toBeNull();
      const b = await setup(GEKUENDIGT);
      await b.checkout("unpaid");
      await b.sub(now + 1, "active");
      expect((await b.row()).past_due_since).not.toBeNull();
      await b.sub(now + 30 * D, "active", undefined, now + 30 * D);
      expect((await b.row()).past_due_since).toBeNull();
    });

    it("laufende Testphase: scheitert die erste Lastschrift, gelten 14 Tage ab dem Fehlschlag", async () => {
      const t = await setup("plan = 'trial', subscription_status = 'trialing', trial_ends_at = now() + interval '10 days'");
      await t.checkout("unpaid");
      await t.sub(now + 1, "active");
      expect((await t.row()).past_due_since).toBeNull();
      await t.invoice("invoice.payment_failed", now + 5 * D);
      expect(await t.mode(now + 18 * D)).toBe("full");
      expect(await t.mode(now + 20 * D)).toBe("readonly");
    });
  });

  it("Tarif von Hand und Verlängerung der Testphase beenden den Zahlungsverzug, der Kostenlos-Wechsel behält ihn vorgemerkt", async () => {
    const platform = await import("./platform");
    const admin = await f.user();
    const overdue = async () => {
      const org = await f.org();
      await f.pool.query("update organizations set plan = 'starter', subscription_status = 'past_due', past_due_since = now() - interval '20 days', trial_ends_at = null where id = $1", [org]);
      return org;
    };
    const since = async (org: string) => (await f.pool.query("select past_due_since from organizations where id = $1", [org])).rows[0].past_due_since;
    const a = await overdue();
    await platform.setPracticePlan(admin, a, "praxis", 1);
    expect(await since(a)).toBeNull();
    const b = await overdue();
    await platform.extendTrial(admin, b, 14);
    expect(await since(b)).toBeNull();
    const c = await overdue();
    const owner = await f.user(c);
    await f.pool.query("update organizations set subscription_status = 'canceled' where id = $1", [c]);
    expect(await billing.switchToFreePlan(c, owner)).toMatchObject({ ok: true });
    expect(await since(c)).not.toBeNull();
    // im Kostenlos-Tarif ohne Wirkung
    const { accessMode } = await import("@/lib/plans");
    expect(accessMode({ plan: "free", subscriptionStatus: "none", trialEndsAt: null, currentPeriodEnd: null, pastDueSince: await since(c), seats: 1 }).mode).toBe("full");
  });

  it("belegte Plätze: nur aktive Mitglieder ohne Empfang und Steuerberatung (Azubis zählen)", async () => {
    const org = await f.org();
    await f.pool.query("update organizations set plan = 'praxis' where id = $1", [org]);
    for (const [role, active] of [["owner", true], ["therapist", true], ["therapist", false], ["accountant", true], ["reception", true], ["trainee", true], ["reception", false]] as const) {
      const u = await f.user();
      await f.pool.query("insert into memberships (organization_id, user_id, role, active) values ($1,$2,$3,$4)", [org, u, role, active]);
    }
    expect(await billing.usedSeats(org)).toBe(3);
    expect(await billing.activeTeamMembers(org)).toBe(4);
    // Kostenlos-Tarif („1 Person“): dort zählt auch der Empfang, die Steuerberatung weiterhin nicht
    await f.pool.query("update organizations set plan = 'free' where id = $1", [org]);
    expect(await billing.usedSeats(org)).toBe(4);
  });

  it("Kostenlos: Wechsel nur bis 20 Patient:innen (archivierte zählen mit), Team wird deaktiviert, altes Abo überschreibt nicht", async () => {
    const org = await f.org();
    const u = await f.user();
    const u2 = await f.user();
    const acc = await f.user();
    const rec = await f.user();
    await f.pool.query("insert into memberships (organization_id, user_id, role, active) values ($1,$2,'owner',true),($1,$3,'therapist',true),($1,$4,'accountant',true),($1,$5,'reception',true)", [org, u, u2, acc, rec]);
    await f.pool.query("update organizations set stripe_customer_id = $2, stripe_subscription_id = 'sub_old', subscription_status = 'canceled', plan = 'praxis' where id = $1", [org, `cus_${sfx()}`]);
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) ids.push(await f.patient(org, { lastName: `P${i}` }));
    // Archivieren hilft nicht – archivierte zählen mit
    await f.asOrg(org, (c) => c.query("update patients set archived_at = now() where id = $1", [ids[0]]));
    expect(await billing.switchToFreePlan(org, u)).toMatchObject({ error: expect.stringMatching(/höchstens 20/) });
    // gelöscht (Kontaktdaten gelöscht) zählt nicht
    await f.asOrg(org, (c) => c.query("update patients set contact_erased_at = now() where id = $1", [ids[0]]));
    // Kostenlos = 1 Person: auch der Empfang (in bezahlten Tarifen platzfrei) wird deaktiviert, die Steuerberatung bleibt
    const sw = await billing.switchToFreePlan(org, u);
    expect(sw).toMatchObject({ ok: true });
    expect("deactivated" in sw && [...sw.deactivated].sort()).toEqual([u2, rec].sort());
    expect(await orgRow(org)).toMatchObject({ plan: "free", subscription_status: "none", seats: 1, stripe_subscription_id: null });
    expect(await billing.usedSeats(org)).toBe(1);

    const { withOrg } = await import("@/db");
    const { assertPatientCapacity, PatientLimitError, patientQuota } = await import("./patient-limit");
    expect(await withOrg(org, (tx) => patientQuota(tx, org))).toEqual({ used: 20, limit: 20 });
    await expect(withOrg(org, (tx) => assertPatientCapacity(tx, org))).rejects.toBeInstanceOf(PatientLimitError);
    await f.asOrg(org, (c) => c.query("update patients set contact_erased_at = now() where id = any($1)", [ids.slice(1, 4)]));
    await expect(withOrg(org, (tx) => assertPatientCapacity(tx, org, 3))).resolves.toBeUndefined();
    await expect(withOrg(org, (tx) => assertPatientCapacity(tx, org, 4))).rejects.toThrow(/frei: 3/);

    // verspätetes Event des alten Abos ändert den Tarif nicht
    const cust = (await orgRow(org)).stripe_customer_id;
    const late = { id: `evt_${sfx()}`, type: "customer.subscription.updated", created: Math.floor(Date.now() / 1000) + 5, data: { object: { id: "sub_old", customer: cust, status: "past_due", items: { data: [] } } } } as unknown as StripeEvent;
    await billing.processBillingEvent(late, { prices });
    expect(await orgRow(org)).toMatchObject({ plan: "free", subscription_status: "none" });
  });
});
