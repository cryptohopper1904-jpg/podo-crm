/** Praxis durch Plattform-Admin anlegen: Startwerte, Inhaber:in, Einladung, keine Zustimmung zum AVV im Namen der Praxis. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }));
import { MockMailAdapter } from "@/integrations/mail/mail";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

/** erfundener Testwert */
const NEUES_PW = "Birnbaum tanzt im Regen 42";

(TEST_DB ? describe : describe.skip)("Praxis anlegen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let pp: typeof import("./platform-practices");
  let pr: typeof import("./password-reset");

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    pp = await import("./platform-practices");
    pr = await import("./password-reset");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const input = (o: Partial<import("./platform-practices").NewPractice> = {}) => ({
    name: "Podologie Müller & Söhne",
    state: "BE",
    billingMode: "private_only" as const,
    ownerName: "Mia Müller",
    ownerEmail: `inh-${Math.random().toString(36).slice(2, 10)}@example.org`,
    ...o,
  });
  const org = async (id: string) => (await f.pool.query("select * from organizations where id = $1", [id])).rows[0];
  const user = async (email: string) => (await f.pool.query("select * from users where email = $1", [email])).rows[0];

  it("neue Inhaber:in: Testphase, Startkatalog, Passwort per Link; AVV bleibt offen, Admin ist kein Mitglied", async () => {
    const admin = await f.platformAdmin();
    const port = new MockMailAdapter();
    const d = input();
    const r = await pp.createPractice(admin, d, { port });
    expect(r).toMatchObject({ ownerExisted: false, mailSent: true });
    const o = await org(r.organizationId);
    expect(o).toMatchObject({ name: d.name, state: "BE", plan: "trial", subscription_status: "trialing" });
    expect(o.slug).toMatch(/^podologie-mueller-soehne-[0-9a-f]{6}$/);
    expect(o.settings.billingMode).toBe("private_only");
    expect(o.settings.legalAcceptance).toBeUndefined();
    expect(o.settings.legalPending).toBe(true);
    expect(o.onboarding).toEqual({ guided: true });
    const u = await user(d.ownerEmail);
    expect(u).toMatchObject({ name: "Mia Müller", is_platform_admin: false, email_verified_at: null });
    const members = await f.pool.query("select user_id, role, active from memberships where organization_id = $1", [r.organizationId]);
    expect(members.rows).toEqual([{ user_id: u.id, role: "owner", active: true }]);
    const services = await f.asOrg(r.organizationId, async (c) => (await c.query("select count(*)::int n from services where organization_id = $1", [r.organizationId])).rows[0].n);
    expect(services).toBeGreaterThan(0);
    const log = await f.asOrg(r.organizationId, (c) => c.query("select user_id from audit_log where organization_id = $1 and action = 'platform.practice_created'", [r.organizationId]));
    expect(log.rows).toEqual([{ user_id: admin }]);
    expect(port.sent.at(-1)).toMatchObject({ to: d.ownerEmail, subject: "Deine Praxis in PodoHero" });
    const token = new URL(/https?:\/\/\S+/.exec(port.sent.at(-1)!.text)![0]).searchParams.get("token")!;
    expect(await pr.resetPassword(token, NEUES_PW)).toEqual({ ok: true });
  });

  it("Verträge: nur die Inhaber:in hebt die Sperre auf, einmalig und mit Version und Person", async () => {
    const { acceptContracts } = await import("./practice-contracts");
    const d = input();
    const { organizationId } = await pp.createPractice(await f.platformAdmin(), d, { port: new MockMailAdapter() });
    const u = await user(d.ownerEmail);
    expect(await acceptContracts(await f.user(organizationId, "therapist"), organizationId)).toBe(false);
    expect(await acceptContracts(await f.user(), organizationId)).toBe(false);
    expect((await org(organizationId)).settings.legalPending).toBe(true);
    expect(await acceptContracts(u.id, organizationId)).toBe(true);
    const s = (await org(organizationId)).settings;
    expect(s.legalPending).toBeUndefined();
    expect(s.legalAcceptance).toMatchObject({ by: u.id });
    expect(s.billingMode).toBe("private_only");
    expect(await acceptContracts(u.id, organizationId)).toBe(false);
  });

  it("vorhandenes Konto: Praxis kommt dazu, kein Passwort-Link; dieselbe Praxis nicht doppelt", async () => {
    const admin = await f.platformAdmin();
    const id = await f.user(await f.org());
    const email = (await f.pool.query("select email from users where id = $1", [id])).rows[0].email as string;
    const port = new MockMailAdapter();
    const r = await pp.createPractice(admin, input({ ownerEmail: email }), { port });
    expect(r).toMatchObject({ ownerExisted: true, mailSent: true });
    expect(port.sent.at(-1)!.text).not.toContain("token=");
    expect((await f.pool.query("select 1 from memberships where user_id = $1", [id])).rowCount).toBe(2);
    await expect(pp.createPractice(admin, input({ ownerEmail: email }), { port })).rejects.toThrow("schon eine Praxis mit diesem Namen");
  });

  it("gleichzeitig doppelt abgeschickt: nur eine Praxis", async () => {
    const admin = await f.platformAdmin();
    const port = new MockMailAdapter();
    const d = input();
    const res = await Promise.allSettled([pp.createPractice(admin, d, { port }), pp.createPractice(admin, d, { port })]);
    expect(res.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    const u = await user(d.ownerEmail);
    expect((await f.pool.query("select 1 from memberships where user_id = $1", [u.id])).rowCount).toBe(1);
  });

  it("unbestätigtes Konto wird abgelehnt, es entsteht keine Praxis", async () => {
    const admin = await f.platformAdmin();
    const id = await f.user();
    await f.pool.query("update users set email_verified_at = null where id = $1", [id]);
    const email = (await f.pool.query("select email from users where id = $1", [id])).rows[0].email as string;
    await expect(pp.createPractice(admin, input({ ownerEmail: email }), { port: new MockMailAdapter() })).rejects.toThrow("noch nicht bestätigt");
    expect((await f.pool.query("select 1 from memberships where user_id = $1", [id])).rowCount).toBe(0);
  });
});
