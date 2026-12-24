/**
 * E-Mail-Adresse bestätigen gegen PostgreSQL: ohne Bestätigung keine Einladung einer fremden Praxis; Einmal-Link nur mit
 * eigener Sitzung, nur Hash gespeichert, kurze Gültigkeit, Mengengrenze; Weg ohne Mailversand. Erfundene Daten.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", async (orig) => ({ audit: vi.fn((await orig<typeof import("@/lib/audit")>()).audit) }));
import { MailNotConfiguredError, MockMailAdapter } from "@/integrations/mail/mail";
import { fixtures, TEST_DB, withMigratedDatabase } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("E-Mail-Adresse bestätigen (DB)", () => {
  const f = fixtures(TEST_DB ?? "");
  let ev: typeof import("./email-verification");
  let inv: typeof import("./invites");
  let pr: typeof import("./password-reset");
  const sfx = () => Math.random().toString(36).slice(2, 10);
  const PW = "ein-langes-startpasswort";
  const meta = () => ({ ip: "198.51.100.7", key: `k-${sfx()}` });

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    inv = await import("./invites");
    pr = await import("./password-reset");
    ev = await import("./email-verification");
  });
  beforeEach(() => ev._resetEmailVerificationLimits());
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const paidOrg = async () => {
    const org = await f.org();
    await f.pool.query("update organizations set plan = 'praxis', seats = 5, subscription_status = 'active' where id = $1", [org]);
    return org;
  };
  /** selbst registriertes Konto: Adresse nicht bestätigt */
  const unverified = async () => {
    const email = `unbestaetigt-${sfx()}@example.org`;
    const id = (await f.pool.query("insert into users (email, name, password_hash) values ($1, 'Test', 'x') returning id", [email])).rows[0].id as string;
    return { id, email };
  };
  const verifiedAt = async (id: string) => (await f.pool.query("select email_verified_at from users where id = $1", [id])).rows[0].email_verified_at as Date | null;
  const member = async (org: string, id: string) => (await f.pool.query("select id, active, invite_pending from memberships where organization_id = $1 and user_id = $2", [org, id])).rows[0];
  const tokenFrom = (port: MockMailAdapter) => new URL(/https?:\/\/\S+/.exec(port.sent.at(-1)!.text)![0]).searchParams.get("token")!;

  it("unbestätigtes Konto kann die Einladung nicht annehmen, aber ablehnen; nach dem Bestätigen geht es", async () => {
    const [a, b] = [await paidOrg(), await paidOrg()];
    const u = await unverified();
    for (const org of [a, b]) await inv.inviteMember(org, { name: "x x", email: u.email, role: "therapist", password: PW });
    const ma = await member(a, u.id);
    expect(await inv.respondToInvite(u.id, ma.id, true)).toBeNull();
    expect(await member(a, u.id)).toMatchObject({ active: false, invite_pending: true });
    expect(await inv.respondToInvite(u.id, (await member(b, u.id)).id, false)).toMatchObject({ organizationId: b, accountDeleted: false });

    const port = new MockMailAdapter();
    expect(await ev.sendEmailVerification(u.id, meta(), { port })).toEqual({ status: "sent" });
    expect(port.sent[0].to).toBe(u.email);
    const token = tokenFrom(port);
    const { rows } = await f.pool.query("select token_hash, expires_at from email_verifications where user_id = $1", [u.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(new Date(rows[0].expires_at).getTime() - Date.now()).toBeLessThanOrEqual(30 * 60_000 + 5_000);
    expect(await ev.confirmEmail(token, u.id)).toBe(true);
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
    expect(await ev.confirmEmail(token, u.id)).toBe(false);
    expect(await inv.respondToInvite(u.id, ma.id, true)).toMatchObject({ organizationId: a });
  });

  it("der Link gilt nur für das angemeldete eigene Konto, nicht abgelaufen und nur der neueste", async () => {
    const [u, other] = [await unverified(), await unverified()];
    const port = new MockMailAdapter();
    await ev.sendEmailVerification(u.id, meta(), { port });
    const first = tokenFrom(port);
    await ev.sendEmailVerification(u.id, meta(), { port });
    const second = tokenFrom(port);
    expect(await ev.confirmEmail(first, u.id)).toBe(false);
    // fremdes Konto: weder bestätigt noch verbraucht
    expect(await ev.confirmEmail(second, other.id)).toBe(false);
    expect(await verifiedAt(other.id)).toBeNull();
    expect(await ev.confirmEmail(second, u.id, new Date(Date.now() + 31 * 60_000))).toBe(false);
    expect(await ev.confirmEmail("", u.id)).toBe(false);
    expect(await ev.confirmEmail(second, u.id)).toBe(true);
  });

  it("Mengengrenze je Konto; bestätigte Adresse bekommt keine weitere Mail", async () => {
    const u = await unverified();
    const port = new MockMailAdapter();
    for (let i = 0; i < 3; i++) expect(await ev.sendEmailVerification(u.id, meta(), { port })).toEqual({ status: "sent" });
    expect(await ev.sendEmailVerification(u.id, meta(), { port })).toEqual({ status: "limited" });
    expect(port.sent).toHaveLength(3);
    expect(await ev.confirmEmail(tokenFrom(port), u.id)).toBe(true);
    expect(await ev.sendEmailVerification(u.id, meta(), { port })).toEqual({ status: "verified" });
    expect(port.sent).toHaveLength(3);
  });

  it("gleichzeitige Anforderungen: höchstens 3 Mails, genau ein gültiger Link", async () => {
    const u = await unverified();
    const port = new MockMailAdapter();
    const r = await Promise.all(Array.from({ length: 8 }, () => ev.sendEmailVerification(u.id, meta(), { port })));
    expect(r.filter((x) => x.status === "sent")).toHaveLength(3);
    expect(port.sent).toHaveLength(3);
    expect((await f.pool.query("select 1 from email_verifications where user_id = $1 and used_at is null", [u.id])).rowCount).toBe(1);
  });

  it("Tageslimit je Konto steht in der Datenbank und übersteht einen Neustart", async () => {
    const u = await unverified();
    const port = new MockMailAdapter();
    const t0 = Date.now();
    const at = (h: number) => {
      ev._resetEmailVerificationLimits(); // Arbeitsspeicher leer wie nach einem Neustart
      return ev.sendEmailVerification(u.id, meta(), { port, now: new Date(t0 + h * 3600_000) });
    };
    for (let i = 0; i < 3; i++) expect(await at(0)).toEqual({ status: "sent" });
    expect(await at(0.5)).toEqual({ status: "limited" });
    for (let i = 0; i < 3; i++) expect(await at(2)).toEqual({ status: "sent" });
    expect(await at(6)).toEqual({ status: "limited" });
    expect(await at(24.5)).toEqual({ status: "sent" });
  });

  it("gescheiterter Versand verbraucht weder Stunden- noch Tageslimit", async () => {
    const u = await unverified();
    const broken = new MockMailAdapter();
    broken.send = async () => {
      throw new Error("Mailserver nicht erreichbar");
    };
    for (let i = 0; i < 7; i++) expect(await ev.sendEmailVerification(u.id, meta(), { port: broken })).toEqual({ status: "failed" });
    expect((await f.pool.query("select 1 from email_verifications where user_id = $1", [u.id])).rowCount).toBe(0);
    const port = new MockMailAdapter();
    for (let i = 0; i < 3; i++) expect(await ev.sendEmailVerification(u.id, meta(), { port })).toEqual({ status: "sent" });
    expect(await ev.confirmEmail(tokenFrom(port), u.id)).toBe(true);
  });

  it("Protokoll der Bestätigung in derselben Transaktion: scheitert es, bleibt der Link gültig und die Adresse unbestätigt", async () => {
    const u = await unverified();
    const port = new MockMailAdapter();
    await ev.sendEmailVerification(u.id, meta(), { port });
    const { audit } = await import("@/lib/audit");
    vi.mocked(audit).mockRejectedValueOnce(new Error("Protokoll nicht erreichbar"));
    await expect(ev.confirmEmail(tokenFrom(port), u.id)).rejects.toThrow(/Protokoll/);
    expect(await verifiedAt(u.id)).toBeNull();
    expect(await ev.confirmEmail(tokenFrom(port), u.id)).toBe(true);
  });

  it("Aufbewahrung: Einmal-Links samt IP-Adresse werden nach zwei Tagen gelöscht", async () => {
    const { purgeOldLinks } = await import("./link-retention");
    const u = await unverified();
    for (const t of ["email_verifications", "password_resets"])
      for (const age of ["3 days", "1 hour"])
        await f.pool.query(`insert into ${t} (user_id, token_hash, expires_at, created_ip, created_at) values ($1, $2, now() - $3::interval, '198.51.100.7', now() - $3::interval)`, [u.id, sfx() + sfx(), age]);
    expect(await purgeOldLinks()).toBeGreaterThanOrEqual(2);
    for (const t of ["email_verifications", "password_resets"]) expect((await f.pool.query(`select 1 from ${t} where user_id = $1`, [u.id])).rowCount).toBe(1);
  });

  it("solange das Startpasswort gilt, das die Praxis kennt, gibt es keinen Link und keine Bestätigung", async () => {
    const u = await unverified();
    const port = new MockMailAdapter();
    await ev.sendEmailVerification(u.id, meta(), { port });
    await f.pool.query("update users set must_change_password = true where id = $1", [u.id]);
    expect(await ev.confirmEmail(tokenFrom(port), u.id)).toBe(false);
    expect(await ev.sendEmailVerification(u.id, meta(), { port })).toEqual({ status: "start_password" });
  });

  it("ohne Mailversand: klare Rückmeldung, kein Token; der Betreiber bestätigt nach Prüfung von Hand", async () => {
    const u = await unverified();
    const none = () => {
      throw new MailNotConfiguredError("nicht eingerichtet");
    };
    expect(await ev.sendEmailVerification(u.id, meta(), { platformPort: none })).toEqual({ status: "unconfigured" });
    vi.stubEnv("NODE_ENV", "production");
    expect(await ev.sendEmailVerification(u.id, meta(), { port: new MockMailAdapter() })).toEqual({ status: "unconfigured" });
    vi.unstubAllEnvs();
    expect((await f.pool.query("select 1 from email_verifications where user_id = $1", [u.id])).rowCount).toBe(0);

    const admin = await f.user();
    await expect(ev.platformConfirmEmail({ id: admin, isPlatformAdmin: true, totpEnabled: false }, u.email)).rejects.toThrow(/Zwei-Faktor/);
    await expect(ev.platformConfirmEmail({ id: admin, isPlatformAdmin: false, totpEnabled: true }, u.email)).rejects.toThrow(/Plattform-Admins/);
    expect(await verifiedAt(u.id)).toBeNull();
    expect(await ev.platformConfirmEmail({ id: admin, isPlatformAdmin: true, totpEnabled: true }, ` ${u.email.toUpperCase()} `)).toBe("confirmed");
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
    const { audit } = await import("@/lib/audit");
    expect(vi.mocked(audit).mock.calls.at(-1)![0]).toEqual({ userId: admin, action: "platform.email_confirmed", entity: "user", entityId: u.id });
    expect(await ev.platformConfirmEmail({ id: admin, isPlatformAdmin: true, totpEnabled: true }, `gibt-es-nicht-${sfx()}@example.org`)).toBe("not_found");
  });

  it("Startpasswort-Weg bleibt: Einladung der anlegenden Praxis ohne Bestätigung, die einer zweiten Praxis nicht", async () => {
    const [a, b] = [await paidOrg(), await paidOrg()];
    const email = `neu-${sfx()}@example.org`;
    const r = await inv.inviteMember(a, { name: "Neue Kollegin", email, role: "reception", password: PW });
    if (!("ok" in r)) throw new Error(r.error);
    await inv.inviteMember(b, { name: "Neue Kollegin", email, role: "owner", password: PW });
    // die Praxis kennt das Startpasswort und könnte selbst ein „eigenes“ festlegen – die Einladung von b bekommt sie damit nicht
    expect(await inv.setOwnPassword(r.userId, "neuer-hash", "s")).toEqual({ joined: [a] });
    expect(await verifiedAt(r.userId)).toBeNull();
    expect(await inv.respondToInvite(r.userId, (await member(b, r.userId)).id, true)).toBeNull();
    expect((await member(b, r.userId)).active).toBe(false);
  });

  it("neues Passwort über den Link in der E-Mail bestätigt die Adresse mit", async () => {
    pr._resetPasswordResetLimits();
    const u = await unverified();
    const port = new MockMailAdapter();
    const r = await pr.requestPasswordReset(u.email, meta(), { port });
    await r.send!();
    expect(await verifiedAt(u.id)).toBeNull();
    expect(await pr.resetPassword(tokenFrom(port), "ein-neues-langes-passwort")).toEqual({ ok: true });
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
  });

  it("Migration 0075: bestätigt nur Konten mit Nachweis (Passwort per Mail-Link gesetzt, Plattform-Admin); die übrigen melden sich weiter an, nehmen aber keine fremde Einladung an", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("drizzle/0075_registrierung_und_reste.sql", "utf8").split("--> statement-breakpoint");
    await withMigratedDatabase(async (c) => {
      await c.query("alter table users drop column email_verified_at");
      const add = async (mail: string, must: boolean) => (await c.query("insert into users (email, name, password_hash, must_change_password) values ($1,'T','x',$2) returning id", [mail, must])).rows[0].id as string;
      const at = async (id: string) => (await c.query("select email_verified_at from users where id = $1", [id])).rows[0].email_verified_at;
      const [alt, start, perMail, admin] = [await add("alt@example.org", false), await add("start@example.org", true), await add("mail@example.org", false), await add("admin@example.org", false)];
      await c.query("insert into audit_log (user_id, action) values ($1, 'password.reset'), ($2, 'password.reset_requested')", [perMail, alt]);
      await c.query("update users set is_platform_admin = true where id = $1", [admin]);
      for (const s of sql) await c.query(s);
      expect(await at(perMail)).toBeInstanceOf(Date);
      expect(await at(admin)).toBeInstanceOf(Date);
      expect(await at(alt)).toBeNull();
      expect(await at(start)).toBeNull();
      const neu = await add("neu@example.org", false);
      for (const s of sql) await c.query(s);
      expect(await at(neu)).toBeNull();
    });
  }, 60_000);
});
