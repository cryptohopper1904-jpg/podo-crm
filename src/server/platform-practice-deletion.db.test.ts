/** Praxis aus der Plattform-Konsole löschen: Testpraxis ohne Wartezeit, echte Praxis mit Karenzzeit, Rücknahme, Löschlauf. */
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }));
import type { MailPort } from "@/integrations/mail/mail";
import { findDueOrganizations, loggedPurges, purgeOrganization } from "./purge-organization";
import { fixtures, TEST_DB, testOwnerUrl } from "./__tests__/db-fixtures";

const NAME = "Testpraxis Fuß";
const DAY = 86_400_000;
const later = (h: number) => new Date(Date.now() + h * 3_600_000);

(TEST_DB ? describe : describe.skip)("Praxis löschen (DB)", { timeout: 30_000 }, () => {
  const f = fixtures(TEST_DB!);
  let owner: Pool;
  let pd: typeof import("./platform-practice-deletion");
  const sent: { to: string; subject: string; text: string }[] = [];
  const mail = () => ({ isMock: false, send: async (m: { to: string; subject: string; text: string }) => void sent.push(m) }) as unknown as MailPort;
  const broken = () => ({ isMock: false, send: async () => { throw new Error("kaputt"); } }) as unknown as MailPort;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    pd = await import("./platform-practice-deletion");
    owner = new Pool({ connectionString: testOwnerUrl(), max: 1 });
  });
  afterAll(async () => {
    await owner.end();
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  async function practice(plan = "trial", settings: Record<string, unknown> = {}) {
    const org = await f.org({ settings });
    await f.pool.query("update organizations set plan = $2, subscription_status = $3 where id = $1", [org, plan, plan === "trial" ? "trialing" : "active"]);
    const user = await f.user(org);
    return { org, user, admin: await f.platformAdmin() };
  }
  const row = async (id: string) => (await f.pool.query("select deletion_requested_at as at, settings, name from organizations where id = $1", [id])).rows[0];
  const due = async (org: string, now?: Date) => {
    const c = await owner.connect();
    try { return (await findDueOrganizations(c, now)).find((o) => o.id === org); } finally { c.release(); }
  };
  const purge = async (org: string, now?: Date) => {
    const c = await owner.connect();
    try { return await purgeOrganization(c, org, { execute: true, now }); } finally { c.release(); }
  };

  it("Testpraxis: nach 6 Stunden fällig, wird mit Zugang und Patient:innen gelöscht", async () => {
    const { org, user, admin } = await practice();
    await f.patient(org);
    const r = await pd.requestPracticeDeletion(admin, org, { kind: "test", confirmName: " testpraxis fuß " }, { mail });
    expect(r.mail).toBe("sent");
    expect(await due(org, later(5))).toBeUndefined();
    await expect(purge(org)).rejects.toMatchObject({ kind: "test_deletion_not_due" });
    expect(await due(org, later(7))).toMatchObject({ platform: "test", hasStripe: false });
    expect(await due(org, later(4 * 24))).toBeUndefined();
    expect(await due(org, later(40 * 24))).toBeUndefined();
    expect(await purge(org, later(7))).toMatchObject({ executed: true, users: 1 });
    expect(await row(org)).toBeUndefined();
    expect((await f.pool.query("select 1 from users where id = $1", [user])).rowCount).toBe(0);
    const c = await owner.connect();
    let log: { rows: unknown[] };
    try {
      expect(await loggedPurges(c, [org, admin])).toEqual([org]);
      // Zeilen ohne Praxisbezug sind durch RLS verdeckt: nur in dieser Transaktion aussetzen
      await c.query("begin");
      await c.query("alter table audit_log no force row level security");
      log = await c.query("select action, user_id, meta->>'reason' as reason from audit_log where organization_id is null and entity_id = $1 and action in ('platform.practice_deletion_requested', 'platform.org_purged') order by at, action", [org]);
    } finally {
      await c.query("rollback");
      c.release();
    }
    expect(log.rows).toEqual(expect.arrayContaining([
      { action: "platform.practice_deletion_requested", user_id: admin, reason: null },
      { action: "platform.org_purged", user_id: null, reason: "platform_test" },
    ]));
  });

  it("Testpraxis: auch ohne erreichbare Inhaber:in; Rücknahme stellt den alten Stand her", async () => {
    const { org, admin } = await practice("trial", { billingMode: "private_only" });
    expect((await pd.requestPracticeDeletion(admin, org, { kind: "test", confirmName: NAME }, { mail: broken })).mail).toBe("failed");
    await pd.withdrawPracticeDeletion(admin, org, { mail });
    expect(await row(org)).toMatchObject({ at: null, settings: { billingMode: "private_only" } });
    expect(await due(org)).toBeUndefined();
    await expect(purge(org)).rejects.toThrow("keine Löschung beantragt");
  });

  it("Test ohne Wartezeit nur in der Testphase und ohne Stripe; ein späterer Tarif stoppt den Löschlauf", async () => {
    const paid = await practice("praxis");
    await expect(pd.requestPracticeDeletion(paid.admin, paid.org, { kind: "test", confirmName: NAME }, { mail })).rejects.toThrow("nur in der Testphase");
    const stripe = await practice();
    await f.pool.query("update organizations set stripe_customer_id = $2 where id = $1", [stripe.org, `cus_${stripe.org.slice(0, 8)}`]);
    await expect(pd.requestPracticeDeletion(stripe.admin, stripe.org, { kind: "test", confirmName: NAME }, { mail })).rejects.toThrow("nur in der Testphase");
    const t = await practice();
    await pd.requestPracticeDeletion(t.admin, t.org, { kind: "test", confirmName: NAME }, { mail });
    await f.pool.query("update organizations set plan = 'praxis', subscription_status = 'active' where id = $1", [t.org]);
    await expect(purge(t.org, later(7))).rejects.toMatchObject({ kind: "test_deletion_obsolete" });
    expect(await due(t.org, later(7))).toBeUndefined();
    expect(await row(t.org)).toBeDefined();
  });

  it("echte Praxis: 30 Tage Karenzzeit, Inhaber:in informiert, Protokoll", async () => {
    const { org, admin } = await practice("free");
    sent.length = 0;
    const r = await pd.requestPracticeDeletion(admin, org, { kind: "request", confirmName: NAME }, { mail });
    expect(r.dueAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("vollständigen Export");
    expect(await due(org)).toBeUndefined();
    await expect(purge(org)).rejects.toMatchObject({ kind: "grace_period" });
    expect(await due(org, new Date(Date.now() + 31 * DAY))).toMatchObject({ platform: "request" });
    const log = await f.asOrg(org, (c) => c.query("select user_id from audit_log where organization_id = $1 and action = 'platform.practice_deletion_requested'", [org]));
    expect(log.rows).toEqual([{ user_id: admin }]);
    await expect(pd.requestPracticeDeletion(admin, org, { kind: "request", confirmName: NAME }, { mail })).rejects.toThrow("läuft schon ein Löschantrag");
  });

  it("echte Praxis ohne erreichbare Inhaber:in: nichts vorgemerkt", async () => {
    const { org, admin } = await practice("free");
    await expect(pd.requestPracticeDeletion(admin, org, { kind: "request", confirmName: NAME }, { mail: broken })).rejects.toThrow("nicht erreichbar");
    const r = await row(org);
    expect(r.at).toBeNull();
    expect(r.settings.deletionReason).toBeUndefined();
  });

  it("Praxis ersetzt den Antrag während des Versands: ihr eigener bleibt stehen, das Abo unberührt", async () => {
    for (const fails of [true, false]) {
      const { org, admin } = await practice("free");
      const own = new Date(Date.now() + 1000);
      const swap = () => ({ isMock: false, send: async () => {
        await f.pool.query("update organizations set deletion_requested_at = $2 where id = $1", [org, own]);
        if (fails) throw new Error("kaputt");
      } }) as unknown as MailPort;
      await expect(pd.requestPracticeDeletion(admin, org, { kind: "request", confirmName: NAME }, { mail: swap })).rejects.toBeInstanceOf(pd.PracticeDeletionError);
      expect((await row(org)).at).toEqual(own);
    }
  });

  it("nicht zugestellt (Abbruch nach dem Eintragen): wird nie fällig, lässt sich zurücknehmen", async () => {
    const { org, admin } = await practice("free");
    const at = new Date(Date.now() - 40 * DAY);
    await f.pool.query("update organizations set deletion_requested_at = $2, settings = settings || jsonb_build_object('deletionReason', $3::text) where id = $1", [org, at, `platform_pending:${at.toISOString()}`]);
    expect(await due(org)).toBeUndefined();
    await expect(purge(org)).rejects.toMatchObject({ kind: "platform_deletion_not_announced" });
    await pd.withdrawPracticeDeletion(admin, org, { mail });
    expect((await row(org)).at).toBeNull();
  });

  it("falscher Name und Demo-Praxis werden abgelehnt", async () => {
    const { org, admin } = await practice();
    await expect(pd.requestPracticeDeletion(admin, org, { kind: "test", confirmName: "Andere Praxis" }, { mail })).rejects.toThrow("stimmt nicht überein");
    const demo = await practice("trial", { demo: true });
    await expect(pd.requestPracticeDeletion(demo.admin, demo.org, { kind: "test", confirmName: NAME }, { mail })).rejects.toThrow("Demo-Praxis");
    expect((await row(demo.org)).at).toBeNull();
  });

  it("Antrag der Praxis: nicht aus dem Backend zurücknehmbar; ein alter Test-Vermerk hebt die Karenzzeit nicht auf", async () => {
    const { org, admin } = await practice();
    await pd.requestPracticeDeletion(admin, org, { kind: "test", confirmName: NAME }, { mail });
    // Praxis nimmt zurück und stellt später selbst einen Antrag (wie in einstellungen/daten: nur deletion_requested_at)
    await f.pool.query("update organizations set deletion_requested_at = now() + interval '1 second' where id = $1", [org]);
    expect(await due(org)).toBeUndefined();
    await expect(purge(org)).rejects.toMatchObject({ kind: "grace_period" });
    await expect(pd.withdrawPracticeDeletion(admin, org, { mail })).rejects.toThrow("keinen Löschantrag aus dem Backend");
    expect((await row(org)).at).not.toBeNull();
  });
});
