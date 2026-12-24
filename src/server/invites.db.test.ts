/**
 * Einladungen ins Team (AppSec, Punkt 8): bestehende Konten werden nicht ohne Zustimmung Mitglied; neues und bestehendes
 * Konto sehen für die einladende Praxis gleich aus; ausstehend = kein Zugriff, Platz reserviert. Erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Einladungen ins Team (DB)", () => {
  const fx = fixtures(TEST_DB ?? "");
  let inv: typeof import("./invites");
  let billing: typeof import("./billing");
  const sfx = () => Math.random().toString(36).slice(2, 10);
  const PW = "ein-langes-startpasswort";

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    inv = await import("./invites");
    billing = await import("./billing");
  });
  afterAll(async () => {
    await fx.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const paidOrg = async (seats = 5) => {
    const org = await fx.org();
    await fx.pool.query("update organizations set plan = 'praxis', seats = $2, subscription_status = 'active' where id = $1", [org, seats]);
    return org;
  };
  const membership = async (org: string, userId: string) =>
    (await fx.pool.query("select id, active, invite_pending, invite_auto, role from memberships where organization_id = $1 and user_id = $2", [org, userId])).rows[0];

  it("bestehendes Konto: ausstehend bis zur ausdrücklichen Bestätigung, Passwort und Name bleiben unverändert", async () => {
    const org = await paidOrg();
    const email = `vorhanden-${sfx()}@example.org`;
    const existing = (await fx.pool.query("insert into users (email, name, password_hash, email_verified_at) values ($1, 'Echter Name', 'alt-hash', now()) returning id", [email])).rows[0].id as string;
    const r = await inv.inviteMember(org, { name: "Falscher Name", email, role: "therapist", password: PW });
    expect(r).toEqual({ ok: true, userId: existing, membershipId: (await membership(org, existing)).id });
    expect(await membership(org, existing)).toMatchObject({ active: false, invite_pending: true, invite_auto: false, role: "therapist" });
    expect((await fx.pool.query("select name, password_hash from users where id = $1", [existing])).rows[0]).toEqual({ name: "Echter Name", password_hash: "alt-hash" });
    // die Anmeldung allein aktiviert nichts (nur Einladungen an eigens angelegte Konten)
    expect(await inv.acceptAutoInvites(existing)).toEqual([]);
    expect((await membership(org, existing)).active).toBe(false);
    // die Person sieht die Einladung und nimmt an
    const open = await inv.pendingInvites(existing);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ organizationId: org, role: "therapist" });
    // eine fremde Person kann sie nicht beantworten
    const other = await fx.user();
    expect(await inv.respondToInvite(other, open[0].id, true)).toBeNull();
    expect(await inv.respondToInvite(existing, open[0].id, true)).toMatchObject({ organizationId: org });
    expect(await membership(org, existing)).toMatchObject({ active: true, invite_pending: false });
    // zweimal geht nicht
    expect(await inv.respondToInvite(existing, open[0].id, false)).toBeNull();
  });

  it("neues Konto: gleiches Ergebnis für die Praxis (ausstehend), aktiv erst mit eigenem Passwort", async () => {
    const org = await paidOrg();
    const email = `neu-${sfx()}@example.org`;
    const r = await inv.inviteMember(org, { name: "Neue Kollegin", email, role: "reception", password: PW });
    if (!("ok" in r)) throw new Error("Einladung fehlgeschlagen");
    // für die Praxis nicht von einem bestehenden Konto zu unterscheiden: ausstehend, nicht aktiv
    expect(await membership(org, r.userId)).toMatchObject({ active: false, invite_pending: true });
    expect((await fx.pool.query("select name from users where id = $1", [r.userId])).rows[0].name).toBe("Neue Kollegin");
    // solange das Startpasswort gilt, das die Praxis kennt: weder automatisch noch ausdrücklich annehmbar
    expect(await inv.acceptAutoInvites(r.userId)).toEqual([]);
    expect(await inv.respondToInvite(r.userId, (await membership(org, r.userId)).id, true)).toBeNull();
    expect(await membership(org, r.userId)).toMatchObject({ active: false, invite_pending: true });
    await fx.pool.query("insert into sessions (id, user_id, verified, expires_at) values ($1,$3,true,now() + interval '1 hour'), ($2,$3,true,now() + interval '1 hour')", [`a-${r.userId}`, `b-${r.userId}`, r.userId]);
    expect(await inv.setOwnPassword(r.userId, "neuer-hash", `a-${r.userId}`)).toEqual({ joined: [org] });
    expect(await membership(org, r.userId)).toMatchObject({ active: true, invite_pending: false, invite_auto: false });
    const u = (await fx.pool.query("select must_change_password, password_hash, last_login_at from users where id = $1", [r.userId])).rows[0];
    expect(u).toMatchObject({ must_change_password: false, password_hash: "neuer-hash", last_login_at: expect.any(Date) });
    // andere Sitzungen (mit dem Startpasswort geöffnet) sind beendet, die eigene bleibt
    expect((await fx.pool.query("select id from sessions where user_id = $1", [r.userId])).rows).toEqual([{ id: `a-${r.userId}` }]);
    // zweites Mal geht nicht (kein Weg, ein eigenes Passwort ohne das alte zu ersetzen)
    expect(await inv.setOwnPassword(r.userId, "x", `a-${r.userId}`)).toBeNull();
  });

  it("ablehnen und zurückziehen löschen die ausstehende Mitgliedschaft; aktive Mitglieder sind davon nicht betroffen", async () => {
    const org = await paidOrg();
    const other = await paidOrg();
    const u1 = await fx.user();
    const u2 = await fx.user();
    const mail = async (id: string) => (await fx.pool.query("select email from users where id = $1", [id])).rows[0].email as string;
    await inv.inviteMember(org, { name: "x x", email: await mail(u1), role: "therapist", password: PW });
    await inv.inviteMember(org, { name: "x x", email: await mail(u2), role: "therapist", password: PW });
    const [i1] = await inv.pendingInvites(u1);
    expect(await inv.respondToInvite(u1, i1.id, false)).toMatchObject({ organizationId: org });
    expect(await membership(org, u1)).toBeUndefined();
    const m2 = await membership(org, u2);
    // fremde Praxis kann die Einladung nicht zurückziehen
    expect(await inv.revokeInvite(other, m2.id)).toBeNull();
    expect(await inv.revokeInvite(org, m2.id)).toEqual({ userId: u2 });
    expect(await membership(org, u2)).toBeUndefined();
    // aktive Mitgliedschaft lässt sich so nicht löschen
    const active = await fx.user(org, "therapist");
    expect(await inv.revokeInvite(org, (await membership(org, active)).id)).toBeNull();
    expect(await inv.respondToInvite(active, (await membership(org, active)).id, false)).toBeNull();
    expect((await membership(org, active)).active).toBe(true);
  });

  const userExists = async (id: string) => (await fx.pool.query("select 1 from users where id = $1", [id])).rowCount === 1;
  const invite = async (org: string, email = `konto-${sfx()}@example.org`) => {
    const r = await inv.inviteMember(org, { name: "x x", email, role: "reception", password: PW });
    if (!("ok" in r)) throw new Error(r.error);
    return { userId: r.userId, email, membershipId: (await membership(org, r.userId)).id as string };
  };

  it("zurückziehen und ablehnen löschen ein nur dafür angelegtes, nie genutztes Konto mit", async () => {
    const org = await paidOrg();
    const a = await invite(org);
    expect(await inv.revokeInvite(org, a.membershipId)).toEqual({ userId: a.userId });
    expect(await userExists(a.userId)).toBe(false);
    const b = await invite(org);
    expect(await inv.respondToInvite(b.userId, b.membershipId, false)).toMatchObject({ organizationId: org, accountDeleted: true });
    expect(await userExists(b.userId)).toBe(false);
  });

  it("Konto bleibt: schon angemeldet, weitere Mitgliedschaft oder bestehendes Konto", async () => {
    const org = await paidOrg();
    const other = await paidOrg();
    // schon angemeldet
    const used = await invite(org);
    await fx.pool.query("update users set last_login_at = now() where id = $1", [used.userId]);
    await inv.revokeInvite(org, used.membershipId);
    expect(await userExists(used.userId)).toBe(true);
    // zweite Praxis hat dieselbe Adresse eingeladen: bleibt, bis auch diese Einladung weg ist
    const shared = await invite(org);
    const second = await invite(other, shared.email);
    expect(second.userId).toBe(shared.userId);
    await inv.revokeInvite(org, shared.membershipId);
    expect(await userExists(shared.userId)).toBe(true);
    await inv.revokeInvite(other, second.membershipId);
    expect(await userExists(shared.userId)).toBe(false);
    // bestehendes Konto (nie angemeldet, aber nicht für eine Einladung angelegt)
    const existing = await fx.user();
    const mail = (await fx.pool.query("select email from users where id = $1", [existing])).rows[0].email as string;
    const e = await invite(org, mail);
    await inv.revokeInvite(org, e.membershipId);
    expect(await userExists(existing)).toBe(true);
  });

  it("Einladungen je Praxis gedrosselt: 20 je Stunde, andere Praxis unberührt", async () => {
    const org = await paidOrg();
    for (let i = 0; i < inv.INVITES_PER_HOUR; i++) {
      const x = await invite(org);
      // zurückziehen macht das Kontingent nicht wieder frei
      await inv.revokeInvite(org, x.membershipId);
    }
    expect(await inv.inviteMember(org, { name: "x x", email: `zuviel-${sfx()}@example.org`, role: "reception", password: PW })).toEqual({ error: expect.stringMatching(/Zu viele Einladungen/) });
    await invite(await paidOrg());
  }, 60_000);

  it("doppelte Einladung und bereits im Team: Hinweis nur zur eigenen Teamliste", async () => {
    const org = await paidOrg();
    const member = await fx.user(org, "therapist");
    const email = (await fx.pool.query("select email from users where id = $1", [member])).rows[0].email as string;
    expect(await inv.inviteMember(org, { name: "x x", email, role: "therapist", password: PW })).toEqual({ error: "Diese Person ist bereits im Team." });
    const neu = `doppelt-${sfx()}@example.org`;
    await inv.inviteMember(org, { name: "x x", email: neu, role: "therapist", password: PW });
    expect(await inv.inviteMember(org, { name: "x x", email: neu, role: "therapist", password: PW })).toMatchObject({ error: expect.stringMatching(/offene Einladung/) });
  });

  it("ausstehende Einladungen reservieren einen Platz; ohne freien Platz keine Einladung", async () => {
    const org = await paidOrg(2);
    await fx.user(org, "owner");
    expect(await billing.usedSeats(org)).toBe(1);
    const a = await inv.inviteMember(org, { name: "x x", email: `a-${sfx()}@example.org`, role: "therapist", password: PW });
    expect("ok" in a).toBe(true);
    expect(await billing.usedSeats(org)).toBe(2);
    const bMail = `b-${sfx()}@example.org`;
    const b = await inv.inviteMember(org, { name: "x x", email: bMail, role: "therapist", password: PW });
    expect(b).toMatchObject({ error: expect.any(String) });
    // gescheiterte Einladung hinterlässt kein verwaistes Konto (mit einem Passwort, das die Praxis kennt)
    expect((await fx.pool.query("select 1 from users where email = $1", [bMail])).rowCount).toBe(0);
    // Empfang belegt keinen Platz
    expect("ok" in (await inv.inviteMember(org, { name: "x x", email: `c-${sfx()}@example.org`, role: "reception", password: PW }))).toBe(true);
  });

  it("Datenbank: ausstehend und aktiv zugleich ist ausgeschlossen (CHECK)", async () => {
    const org = await paidOrg();
    const u = await fx.user();
    await expect(fx.pool.query("insert into memberships (organization_id, user_id, role, active, invite_pending) values ($1,$2,'therapist', true, true)", [org, u])).rejects.toThrow(/memberships_invite_not_active/);
  });
});
