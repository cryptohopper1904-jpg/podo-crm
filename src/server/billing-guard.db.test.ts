/**
 * Abo-/Tariffelder der Praxis sind geschützt (Trigger podo_org_billing_guard, Migration 0074 – AppSec „Punkt B“):
 * Die App-Rolle kann sie weder im Praxis-Kontext noch ohne ändern, außer über withBillingWrite. Erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Schutz der Abo-/Tariffelder (DB)", () => {
  const fx = fixtures(TEST_DB ?? "");
  /** Verbindung wie die App: App-Rolle OHNE app.billing_write (die Fixture-Verbindung hat die Freigabe) */
  let app: Pool;
  let dbm: typeof import("@/db");

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    app = new Pool({ connectionString: TEST_DB, max: 2 });
    dbm = await import("@/db");
  });
  afterAll(async () => {
    await app.end();
    await fx.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  async function asPractice<T>(org: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await app.connect();
    try {
      await c.query("begin");
      if (org) await c.query("select set_config('app.org_id', $1, true)", [org]);
      const r = await fn(c);
      await c.query("commit");
      return r;
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  }
  const row = async (org: string) => (await fx.pool.query("select plan, subscription_status, seats, trial_ends_at, current_period_end, past_due_since, stripe_customer_id, stripe_subscription_id, settings, name from organizations where id = $1", [org])).rows[0];

  it("Praxis kann den eigenen Tarif, Status, Fristen, Plätze und die Stripe-Zuordnung nicht ändern", async () => {
    const org = await fx.org();
    const before = await row(org);
    const attempts = [
      "plan = 'plus'",
      "subscription_status = 'active'",
      "trial_ends_at = now() + interval '10 years'",
      "current_period_end = now() + interval '10 years'",
      "past_due_since = now() + interval '10 years'",
      "seats = 99",
      "stripe_customer_id = 'cus_fremd'",
      "stripe_subscription_id = 'sub_fremd'",
      // zusammen mit einem erlaubten Feld (ein Feld zu viel im Formular-UPDATE)
      "name = 'Neu', plan = 'internal'",
    ];
    for (const set of attempts) {
      await expect(asPractice(org, (c) => c.query(`update organizations set ${set} where id = $1`, [org])), set).rejects.toThrow(/podo_billing_guard/);
      // auch ohne Praxis-Kontext (Sonderwege der App-Rolle)
      await expect(asPractice(null, (c) => c.query(`update organizations set ${set} where id = $1`, [org])), set).rejects.toThrow(/podo_billing_guard/);
    }
    // über INSERT … ON CONFLICT DO UPDATE ebenfalls nicht
    await expect(
      asPractice(org, (c) => c.query("insert into organizations (id, name, slug) values ($1, 'x', 'x') on conflict (id) do update set plan = 'plus'", [org])),
    ).rejects.toThrow(/podo_billing_guard/);
    expect(await row(org)).toEqual(before);
  });

  it("reservierte Einstellungen (Zusatzmodule, Kündigungs-/Löschzustand, Demo) sind geschützt, übrige Einstellungen und Stammdaten nicht", async () => {
    const org = await fx.org({ settings: { voiceAddon: false, billingLastEventAt: 5, website: { enabled: false } } });
    const merge = (patch: object) => asPractice(org, (c) => c.query("update organizations set settings = coalesce(settings, '{}'::jsonb) || $2::jsonb where id = $1", [org, JSON.stringify(patch)]));
    for (const patch of [
      { voiceAddon: true },
      { websiteAddon: true },
      { readonlyExpiry: {} },
      { deletionReason: "x" },
      { promoReturnFree: true },
      { purgeStartedAt: "2026-01-01" },
      { billingCancelAtPeriodEnd: false },
      { billingCancelReason: "x" },
      { billingCancelMarks: [] },
      { billingCancelError: {} },
      { billingLastEventAt: 0 },
      { demo: true },
    ]) {
      await expect(merge(patch), JSON.stringify(patch)).rejects.toThrow(/podo_billing_guard/);
    }
    // reservierten Schlüssel entfernen bzw. settings ganz ersetzen
    await expect(asPractice(org, (c) => c.query("update organizations set settings = settings - 'billingLastEventAt' where id = $1", [org]))).rejects.toThrow(/podo_billing_guard/);
    await expect(asPractice(org, (c) => c.query("update organizations set settings = '{}'::jsonb where id = $1", [org]))).rejects.toThrow(/podo_billing_guard/);
    // erlaubt: andere Einstellungen und Stammdaten; unveränderte reservierte Werte dürfen mitgeschrieben werden
    await merge({ website: { enabled: true }, billingMode: "private" });
    await merge({ voiceAddon: false });
    await asPractice(org, (c) => c.query("update organizations set name = 'Praxis Neu', phone = '030 1' where id = $1", [org]));
    const after = await row(org);
    expect(after.name).toBe("Praxis Neu");
    expect(after.settings).toMatchObject({ voiceAddon: false, billingLastEventAt: 5, website: { enabled: true }, billingMode: "private" });
  });

  it("withBillingWrite: eigene Transaktion und innerhalb von withOrg – danach greift der Schutz wieder", async () => {
    const { db, withBillingWrite, withOrg } = dbm;
    const { organizations } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const org = await fx.org();
    await withBillingWrite(db, (tx) => tx.update(organizations).set({ plan: "praxis", seats: 3 }).where(eq(organizations.id, org)));
    expect(await row(org)).toMatchObject({ plan: "praxis", seats: 3 });

    // ohne Helfer: abgelehnt (App-Pool)
    await expect(db.update(organizations).set({ plan: "plus" }).where(eq(organizations.id, org))).rejects.toThrow();
    await expect(withOrg(org, (tx) => tx.update(organizations).set({ seats: 50 }).where(eq(organizations.id, org)))).rejects.toThrow();

    // in einer Praxis-Transaktion: Freigabe gilt nur während fn
    await expect(
      withOrg(org, async (tx) => {
        await withBillingWrite(tx, (bw) => bw.update(organizations).set({ plan: "starter" }).where(eq(organizations.id, org)));
        await tx.update(organizations).set({ plan: "plus" }).where(eq(organizations.id, org));
      }),
    ).rejects.toThrow();
    expect((await row(org)).plan).toBe("praxis");
    await withOrg(org, (tx) => withBillingWrite(tx, (bw) => bw.update(organizations).set({ plan: "starter" }).where(eq(organizations.id, org))));
    expect((await row(org)).plan).toBe("starter");

    // verschachtelt: der innere Aufruf entzieht dem äußeren die Freigabe nicht
    await withBillingWrite(db, async (tx) => {
      await withBillingWrite(tx, (bw) => bw.update(organizations).set({ seats: 4 }).where(eq(organizations.id, org)));
      await tx.update(organizations).set({ seats: 5 }).where(eq(organizations.id, org));
    });
    expect((await row(org)).seats).toBe(5);
    // die Freigabe hängt nicht an der Pool-Verbindung
    await expect(db.update(organizations).set({ seats: 6 }).where(eq(organizations.id, org))).rejects.toThrow();
  });

  it("Beginn des Zahlungsverzugs (past_due_since): ohne withBillingWrite abgelehnt, mit Helfer erlaubt", async () => {
    const { db, withBillingWrite, withOrg } = dbm;
    const { organizations } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const org = await fx.org();
    const since = new Date("2026-12-01T10:00:00Z");
    await withBillingWrite(db, (bw) => bw.update(organizations).set({ pastDueSince: since }).where(eq(organizations.id, org)));
    expect((await row(org)).past_due_since).toEqual(since);
    for (const v of [null, new Date()]) {
      await expect(db.update(organizations).set({ pastDueSince: v }).where(eq(organizations.id, org))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/podo_billing_guard/) } });
      await expect(withOrg(org, (tx) => tx.update(organizations).set({ pastDueSince: v }).where(eq(organizations.id, org)))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/podo_billing_guard/) } });
    }
    expect((await row(org)).past_due_since).toEqual(since);
    await withOrg(org, (tx) => withBillingWrite(tx, (bw) => bw.update(organizations).set({ pastDueSince: null }).where(eq(organizations.id, org))));
    expect((await row(org)).past_due_since).toBeNull();
  });

  it("legitime Wege funktionieren: Plattform-Konsole (Tarif, Testphase, Zusatzmodul) und Wechsel in den Kostenlos-Tarif", async () => {
    const platform = await import("./platform");
    const billing = await import("./billing");
    const org = await fx.org();
    const owner = await fx.user(org);
    const admin = await fx.platformAdmin();
    await platform.setPracticePlan(admin, org, "praxis", 2);
    expect(await row(org)).toMatchObject({ plan: "praxis", seats: 2, subscription_status: "active" });
    await platform.setVoiceAddon(admin, org, true);
    await platform.setWebsiteAddon(admin, org, true);
    expect((await row(org)).settings).toMatchObject({ voiceAddon: true, websiteAddon: true });
    await platform.extendTrial(admin, org, 7);
    expect(await row(org)).toMatchObject({ plan: "trial", subscription_status: "trialing" });
    const r = await billing.switchToFreePlan(org, owner);
    expect(r).toMatchObject({ ok: true });
    expect(await row(org)).toMatchObject({ plan: "free", seats: 1, subscription_status: "none" });
  });
});
