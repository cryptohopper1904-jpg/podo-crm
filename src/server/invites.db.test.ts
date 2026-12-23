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
    const existing = (await fx.pool.query("insert into users (email, name, password_hash) values ($1, 'Echter Name', 'alt-hash') returning id", [email])).rows[0].id as string;
    const r = await inv.inviteMember(org, { name: "Falscher Name", email, role: "therapist", password: PW });
    expect(r).toEqual({ ok: true, userId: existing });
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

  it("neues Konto: gleiches Ergebnis für die Praxis (ausstehend), aktiv mit der ersten Anmeldung", async () => {
    const org = await paidOrg();
    const email = `neu-${sfx()}@example.org`;
    const r = await inv.inviteMember(org, { name: "Neue Kollegin", email, role: "reception", password: PW });
    if (!("ok" in r)) throw new Error("Einladung fehlgeschlagen");
    // für die Praxis nicht von einem bestehenden Konto zu unterscheiden: ausstehend, nicht aktiv
    expect(await membership(org, r.userId)).toMatchObject({ active: false, invite_pending: true });
    expect((await fx.pool.query("select name from users where id = $1", [r.userId])).rows[0].name).toBe("Neue Kollegin");
    expect(await inv.acceptAutoInvites(r.userId)).toEqual([org]);
    expect(await membership(org, r.userId)).toMatchObject({ active: true, invite_pending: false, invite_auto: false });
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
