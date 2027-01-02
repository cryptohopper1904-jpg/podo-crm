/** Plattform-Admins verwalten: nur der Hauptadmin, Hauptadmin nicht entfernbar, Sitzungen enden, Einladung per Link. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }));
import { MockMailAdapter } from "@/integrations/mail/mail";
import { Pool } from "pg";
import { fixtures, TEST_DB, testOwnerUrl } from "./__tests__/db-fixtures";

/** erfundener Testwert */
const NEUES_PW = "Birnbaum tanzt im Regen 42";

(TEST_DB ? describe : describe.skip)("Plattform-Admins (DB)", () => {
  const f = fixtures(TEST_DB!);
  let pa: typeof import("./platform-admins");
  let pr: typeof import("./password-reset");
  const added: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    pa = await import("./platform-admins");
    pr = await import("./password-reset");
  });
  afterAll(async () => {
    await f.pool.query("update users set is_platform_admin = false where id = any($1::uuid[])", [added]);
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const row = async (id: string) => (await f.pool.query("select * from users where id = $1", [id])).rows[0];
  const byEmail = async (email: string) => (await f.pool.query("select * from users where email = $1", [email])).rows[0];
  const owner = async (totp = true) => {
    const id = await f.platformAdmin(totp);
    await f.pool.query("update users set is_platform_owner = true where id = $1", [id]);
    return id;
  };
  const account = async () => {
    const id = await f.user(await f.org());
    added.push(id);
    return row(id);
  };
  const newEmail = () => `neu-${Math.random().toString(36).slice(2, 10)}@example.org`;

  it("vorhandenes Konto wird Admin: Praxis bleibt, aber altes Passwort, 2FA und Sitzungen gelten nicht mehr", async () => {
    const actor = await owner();
    const u = await account();
    const port = new MockMailAdapter();
    await f.pool.query("update users set totp_enabled = true, totp_secret_enc = 'fremd', unlock_pin_hash = 'x', must_change_password = true where id = $1", [u.id]);
    await f.pool.query("insert into sessions (id, user_id, verified, expires_at) values ($1, $2, true, now() + interval '1 hour')", [`s-${u.id}`, u.id]);
    expect(await pa.addPlatformAdmin(actor, { email: ` ${u.email.toUpperCase()} `, name: "Anderer Name" }, { port })).toEqual({ status: "promoted", mailSent: true });
    const after = await row(u.id);
    expect(after).toMatchObject({ is_platform_admin: true, is_platform_owner: false, name: u.name, totp_enabled: false, totp_secret_enc: null, unlock_pin_hash: null, email_verified_at: null, must_change_password: false });
    expect(after.password_hash).not.toBe(u.password_hash);
    expect((await f.pool.query("select 1 from sessions where user_id = $1", [u.id])).rowCount).toBe(0);
    expect(port.sent.at(-1)).toMatchObject({ to: u.email, subject: "Dein Admin-Zugang für PodoHero" });
    expect((await f.pool.query("select active from memberships where user_id = $1", [u.id])).rows).toEqual([{ active: true }]);
    // Einträge ohne Praxis sind für die App-Rolle nicht lesbar (RLS) → mit der Owner-Verbindung prüfen
    const admin = new Pool({ connectionString: testOwnerUrl(), max: 1 });
    const log = await admin.query("select user_id, entity_id from audit_log where action = 'platform.admin_added' and entity_id = $1", [u.id]).finally(() => admin.end());
    expect(log.rows).toEqual([{ user_id: actor, entity_id: u.id }]);
    await expect(pa.addPlatformAdmin(actor, { email: u.email, name: "X Y" })).rejects.toThrow("bereits Admin");
    expect((await pa.listPlatformAdmins()).find((a) => a.id === u.id)).toMatchObject({ owner: false, totpEnabled: false });
  });

  it("neue Person: Konto ohne bestätigte Adresse, Link setzt das Passwort und bestätigt die Adresse", async () => {
    const port = new MockMailAdapter();
    const email = newEmail();
    expect(await pa.addPlatformAdmin(await owner(), { email, name: "Neue Person" }, { port })).toEqual({ status: "created", mailSent: true });
    const u = await byEmail(email);
    added.push(u.id);
    expect(u).toMatchObject({ is_platform_admin: true, is_platform_owner: false, totp_enabled: false, email_verified_at: null });
    const mail = port.sent.at(-1)!;
    expect(mail.to).toBe(email);
    expect(mail.subject).toBe("Dein Admin-Zugang für PodoHero");
    const token = new URL(/https?:\/\/\S+/.exec(mail.text)![0]).searchParams.get("token")!;
    expect(await pr.resetPassword(token, NEUES_PW)).toEqual({ ok: true });
    expect((await row(u.id)).email_verified_at).not.toBeNull();
  });

  it("weitere Admins und der Hauptadmin ohne 2FA dürfen weder hinzufügen noch entfernen", async () => {
    const victim = await f.platformAdmin();
    for (const actor of [await f.platformAdmin(), await f.user(), await owner(false)]) {
      const email = newEmail();
      await expect(pa.addPlatformAdmin(actor, { email, name: "Neue Person" })).rejects.toThrow("Nur der Hauptadmin");
      expect(await byEmail(email)).toBeUndefined();
      await expect(pa.removePlatformAdmin(actor, victim)).rejects.toThrow("Nur der Hauptadmin");
    }
    expect((await row(victim)).is_platform_admin).toBe(true);
  });

  it("Anmeldung mit vor der Ernennung geprüftem Passwort bekommt danach keine Sitzung", async () => {
    const actor = await owner();
    const u = await account();
    const checked = { passwordHash: u.password_hash as string, totpEnabled: false };
    await pa.addPlatformAdmin(actor, { email: u.email, name: "X Y" }, { port: new MockMailAdapter() });
    const { createSession } = await import("@/lib/auth/session");
    expect(await createSession(u.id, null, true, checked)).toBe(false);
    expect((await f.pool.query("select 1 from sessions where user_id = $1", [u.id])).rowCount).toBe(0);
  });

  it("nach dem Entziehen befördert ein Bootstrap-Lauf das Konto nicht wieder", async () => {
    const actor = await owner();
    const u = await account();
    await pa.addPlatformAdmin(actor, { email: u.email, name: "X Y" }, { port: new MockMailAdapter() });
    await pa.removePlatformAdmin(actor, u.id);
    const { runBootstrap } = await import("@/lib/bootstrap");
    const { db } = await import("@/db");
    const r = await runBootstrap(db as unknown as Parameters<typeof runBootstrap>[0], { BOOTSTRAP_ADMIN_EMAIL: u.email, BOOTSTRAP_ADMIN_NAME: "X Y", BOOTSTRAP_ADMIN_DEMO: "false" });
    expect(r.admin).toBe("skipped");
    expect((await row(u.id)).is_platform_admin).toBe(false);
  });

  it("Passwort-Link an einen Admin verschickt nur der Hauptadmin", async () => {
    const target = await f.platformAdmin();
    const port = new MockMailAdapter();
    const who = async (id: string, isPlatformOwner: boolean) => pr.platformSendPasswordReset({ id, isPlatformAdmin: true, totpEnabled: true, isPlatformOwner }, target, { port });
    await expect(who(await f.platformAdmin(), false)).rejects.toThrow("nur der Hauptadmin");
    expect(await who(await owner(), true)).toEqual({ sent: true });
  });

  it("Entziehen beendet alle Sitzungen; der Hauptadmin bleibt", async () => {
    const actor = await owner();
    const other = await f.platformAdmin();
    await f.pool.query("insert into sessions (id, user_id, verified, expires_at) values ($1, $2, true, now() + interval '1 hour')", [`s-${other}`, other]);
    await pa.removePlatformAdmin(actor, other);
    expect((await row(other)).is_platform_admin).toBe(false);
    expect((await f.pool.query("select 1 from sessions where user_id = $1", [other])).rowCount).toBe(0);
    await expect(pa.removePlatformAdmin(actor, actor)).rejects.toThrow("Hauptadmin");
    await expect(pa.removePlatformAdmin(actor, await owner())).rejects.toThrow("Hauptadmin");
    expect((await row(actor)).is_platform_admin).toBe(true);
  });

  it("Datenbank: Hauptadmin ohne Admin-Rolle ist nicht möglich", async () => {
    const id = await f.user();
    await expect(f.pool.query("update users set is_platform_owner = true where id = $1", [id])).rejects.toThrow("users_platform_owner_is_admin");
  });
});
