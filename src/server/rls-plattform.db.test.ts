/**
 * Migration 0080: billing_events und promo_redemptions mit RLS (App-Rolle, erfundene Daten).
 * Fehlt der Kontext, gibt es nichts – weder lesen noch schreiben.
 */
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fixtures, TEST_DB, withMigratedDatabase } from "./__tests__/db-fixtures";

const ownerUrl = process.env.TEST_OWNER_DATABASE_URL ?? TEST_DB?.replace(/\/\/[^:@/]+(:[^@/]*)?@/, "//podo_owner:podo_owner@");

(TEST_DB ? describe : describe.skip)("RLS für Stripe-Protokoll und Einlösungen (DB)", () => {
  const f = fixtures(TEST_DB!);
  const owner = new Pool({ connectionString: ownerUrl, max: 1 });
  // Verbindung wie die App: ohne app.billing_write (die Fixture-Verbindung hat diese Freigabe)
  const app = new Pool({ connectionString: TEST_DB, max: 1 });
  const inOrg = async (org: string, fn: (x: PoolClient) => Promise<unknown>) => {
    const x = await app.connect();
    try {
      await x.query("begin");
      await x.query("select set_config('app.org_id', $1, true)", [org]);
      return await fn(x);
    } finally {
      await x.query("rollback");
      x.release();
    }
  };
  const code = `RLS${randomUUID().slice(0, 8).toUpperCase()}`;
  let dbm: typeof import("@/db");
  let promo: typeof import("./promo-codes");
  let a: string, b: string, c: string, codeId: string;
  const n = async (q: { query: Pool["query"] }, table: string) => Number((await q.query(`select count(*)::int as n from ${table}`)).rows[0].n);

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    dbm = await import("@/db");
    promo = await import("./promo-codes");
    [a, b, c] = [await f.org(), await f.org(), await f.org()];
    codeId = (await owner.query("insert into promo_codes (code, label, trial_days, max_redemptions) values ($1, 'RLS', 60, 2) returning id", [code])).rows[0].id;
    await owner.query("update organizations set plan = 'trial', subscription_status = 'trialing' where id = any($1)", [[a, b, c]]);
  });
  afterAll(async () => {
    await owner.query("delete from promo_redemptions where code_id = $1", [codeId]);
    await owner.query("delete from promo_codes where id = $1", [codeId]);
    await owner.query("delete from billing_events where external_id like 'evt_rls_%'");
    await owner.end();
    await app.end();
    await f.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  it("Einlösung: jede Praxis sieht nur die eigene; ohne Kontext niemand; Plattform nur mit Freigabe und nur lesend", async () => {
    await promo.redeemPromoCodeForOrganization(a, await f.user(a, "owner"), code);
    await promo.redeemPromoCodeForOrganization(b, await f.user(b, "owner"), code);
    expect(await n(f.pool, "promo_redemptions")).toBe(0);
    expect(await f.asOrg(a, async (x) => (await x.query("select organization_id from promo_redemptions")).rows)).toEqual([{ organization_id: a }]);
    expect(await promo.redemptionForOrganization(a)).toMatchObject({ code });
    expect(await promo.redemptionForOrganization(c)).toBeNull();
    expect((await promo.listRedemptions([codeId])).map((r) => r.organizationId).sort()).toEqual([a, b].sort());
    // für eine fremde Praxis anlegen: abgelehnt, mit fremdem und ohne Kontext, auch mit der Lesefreigabe
    const insert = "insert into promo_redemptions (code_id, organization_id, via, trial_ends_after) values ($1, $2, 'abo', now())";
    const free = (await owner.query("insert into promo_codes (code, label, trial_days) values ($1, 'RLS', 60) returning id", [`${code}X`])).rows[0].id;
    await expect(f.asOrg(a, (x) => x.query(insert, [free, c]))).rejects.toThrow(/row-level security|Kontext/);
    await expect(f.pool.query(insert, [free, c])).rejects.toThrow(/row-level security|Kontext/);
    await expect(dbm.withPlatformRead((tx) => tx.insert(dbm.schema.promoRedemptions).values({ codeId: free, organizationId: c, via: "abo", trialEndsAfter: new Date() }))).rejects.toThrow();
    await owner.query("delete from promo_codes where id = $1", [free]);
  });

  it("die Obergrenze eines Codes gilt weiter über alle Praxen – in der App und im Trigger", async () => {
    expect(await promo.lookupPromoCode(code)).toBeNull();
    await expect(promo.redeemPromoCodeForOrganization(c, await f.user(c, "owner"), code)).rejects.toThrow();
    await expect(f.asOrg(c, (x) => x.query("insert into promo_redemptions (code_id, organization_id, via, trial_ends_after) values ($1, $2, 'abo', now())", [codeId, c]))).rejects.toThrow(/promo_code_unavailable/);
  });

  it("die Zählfunktion ist nicht öffentlich, hat festen search_path und lässt keine Freigabe zurück", async () => {
    const r = (await owner.query("select prosecdef, proconfig, exists (select 1 from aclexplode(proacl) x where x.grantee = 0) as pub from pg_proc where proname = 'podo_promo_redemption_count'")).rows[0];
    expect(r).toMatchObject({ prosecdef: true, pub: false });
    expect(r.proconfig).toEqual(expect.arrayContaining(["search_path=pg_catalog, public, pg_temp"]));
    const left = await f.asOrg(c, async (x) => {
      await x.query("select podo_promo_redemption_count($1)", [codeId]);
      return n(x as never, "promo_redemptions");
    });
    expect(left).toBe(0);
  });

  it("die Zählung funktioniert auch, wenn der Eigentümer kein Superuser ist (wie auf dem Server möglich)", async () => {
    // eigene Datenbank: Eigentümerwechsel sperrt die Tabelle
    await withMigratedDatabase(async (x) => {
      const role = `rls_probe_${randomUUID().slice(0, 8)}`;
      await x.query("begin");
      try {
        const o = (await x.query("insert into organizations (name, slug) values ('Beispiel', 'beispiel') returning id")).rows[0].id;
        const id = (await x.query("insert into promo_codes (code, label, trial_days, max_redemptions) values ('BEISPIEL', 'RLS', 60, 5) returning id")).rows[0].id;
        await x.query("insert into promo_redemptions (code_id, organization_id, via, trial_ends_after) values ($1, $2, 'abo', now())", [id, o]);
        await x.query(`create role ${role} nosuperuser nobypassrls`);
        await x.query(`grant usage, create on schema public to ${role}`);
        await x.query(`alter table promo_redemptions owner to ${role}`);
        await x.query(`alter function podo_promo_redemption_count(uuid) owner to ${role}`);
        expect((await x.query("select podo_promo_redemption_count($1) as n", [id])).rows[0].n).toBe(1);
        await x.query(`set local role ${role}`);
        expect(await n(x as never, "promo_redemptions")).toBe(0);
      } finally {
        await x.query("rollback");
      }
    });
  }, 120_000);

  it("Stripe-Protokoll: ohne Freigabe weder lesen noch schreiben, auch nicht mit Praxis-Kontext; Verarbeitung läuft", async () => {
    const { processBillingEvent } = await import("./billing");
    const ev = { id: `evt_rls_${randomUUID()}`, type: "customer.created", created: 1_766_000_000, data: { object: { id: "cus_erfunden", object: "customer" } } };
    expect(await processBillingEvent(ev as never)).toBe("ignored");
    expect(await processBillingEvent(ev as never)).toBe("duplicate");
    expect(await n(app, "billing_events")).toBe(0);
    expect(await inOrg(a, (x) => n(x as never, "billing_events"))).toBe(0);
    const insert = "insert into billing_events (provider, external_id, type, payload) values ('stripe', $1, 'x', '{}')";
    await expect(app.query(insert, [`evt_rls_${randomUUID()}`])).rejects.toThrow(/row-level security/);
    await expect(inOrg(a, (x) => x.query(insert, [`evt_rls_${randomUUID()}`]))).rejects.toThrow(/row-level security/);
    expect((await dbm.withBillingWrite(dbm.db, (tx) => tx.select().from(dbm.schema.billingEvents))).some((r) => r.externalId === ev.id)).toBe(true);
  });
});
