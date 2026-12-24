/**
 * Online-Anamnese gegen PostgreSQL (nur mit TEST_DATABASE_URL; erfundene Daten):
 * Ein Einmal-Link kann nur EINMAL eingelöst werden – auch nicht parallel, nicht nach Ablauf/Widerruf.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
import { Pool } from "pg";
import { generateLinkToken } from "@/lib/patient-link";
import { parseAnamnesis } from "@/lib/anamnesis";

const url = process.env.TEST_DATABASE_URL;

(url ? describe : describe.skip)("Online-Anamnese-Link (DB)", () => {
  let pool: Pool;
  let orgId: string, patientId: string;
  let submit: typeof import("@/server/anamnesis").submitOnlineAnamnesis;
  const data = (() => {
    const r = parseAnamnesis({ diabetes: "on", diabetesType: "2", medications: "Beispielmedikament" }, "online");
    if (!r.ok) throw new Error("parse");
    return r.data;
  })();

  async function asOrg<T>(sqlText: string, params: unknown[]): Promise<T[]> {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.org_id', $1, true)", [orgId]);
      const r = await c.query(sqlText, params);
      await c.query("commit");
      return r.rows as T[];
    } finally {
      c.release();
    }
  }

  async function newLink(opts: { expiresInMs?: number; revoked?: boolean } = {}) {
    const { token, tokenHash } = generateLinkToken();
    await pool.query(
      "insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at, revoked_at) values ($1,$2,'anamnesis',$3,$4,$5)",
      [orgId, patientId, tokenHash, new Date(Date.now() + (opts.expiresInMs ?? 7 * 86400_000)), opts.revoked ? new Date() : null],
    );
    return token;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = new Pool({ connectionString: url });
    orgId = (await pool.query("insert into organizations (name, slug) values ('Anamnese-Test', $1) returning id", [`an-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`])).rows[0].id;
    patientId = (await asOrg<{ id: string }>("insert into patients (organization_id, number, last_name, first_name) values ($1, 1, 'Muster', 'Erika') returning id", [orgId]))[0].id;
    submit = (await import("@/server/anamnesis")).submitOnlineAnamnesis;
  });

  afterAll(async () => {
    await pool?.end();
    await (globalThis as unknown as { pool?: Pool }).pool?.end();
  });

  it("speichert einmal und verweigert die zweite Nutzung", async () => {
    const token = await newLink();
    expect(await submit(token, data, ["sms_reminders"], { ip: "203.0.113.7" })).toEqual({ ok: true });
    expect(await submit(token, data, ["sms_reminders"])).toEqual({ ok: false });

    const an = await asOrg<{ data: { source: string; diabetes: boolean } }>("select data from anamneses where patient_id = $1", [patientId]);
    expect(an).toHaveLength(1);
    expect(an[0].data).toMatchObject({ source: "online", diabetes: true });
    const cons = await asOrg<{ type: string; via: string; granted: boolean }>("select type, via, granted from consents where patient_id = $1 order by type", [patientId]);
    // nur Angekreuztes wird gespeichert – ein leeres Kästchen ist kein Widerruf
    expect(cons.map((c) => [c.type, c.granted])).toEqual([["privacy_notice", true], ["sms_reminders", true]]);
    expect(cons.every((c) => c.via === "online-anamnese")).toBe(true);
    const aud = await asOrg<{ action: string; ip: string | null }>("select action, ip from audit_log where entity_id = $1 and action = 'anamnesis.online.submit'", [patientId]);
    expect(aud).toHaveLength(1);
    expect(aud[0].ip).toBe("203.0.113.7");
    const msg = await asOrg<{ subject: string; body: string }>("select subject, body from messages where patient_id = $1", [patientId]);
    expect(msg).toHaveLength(1);
    expect(msg[0].subject).toBe("Anamnesebogen eingegangen");
    expect(msg[0].body).not.toContain("Beispielmedikament");
  });

  it("nicht angekreuzt ist kein Widerruf: bereits erteilte Einwilligungen bleiben bestehen, gespeicherte Widerrufe auch", async () => {
    const { grantedConsents } = await import("@/lib/reminders");
    const p = (await asOrg<{ id: string }>("insert into patients (organization_id, number, last_name) values ($1, 50, 'Bestand') returning id", [orgId]))[0].id;
    await asOrg("insert into consents (organization_id, patient_id, type, granted, via, recorded_at) values ($1,$2,'email_reminders',true,'praxis', now() - interval '1 day'), ($1,$2,'photo_documentation',true,'praxis', now() - interval '1 day'), ($1,$2,'whatsapp',false,'praxis', now() - interval '1 day')", [orgId, p]);
    const { token, tokenHash } = generateLinkToken();
    await pool.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,'anamnesis',$3, now() + interval '1 day')", [orgId, p, tokenHash]);
    // doppelte und unbekannte Werte (manipulierter Aufruf) werden nicht gespeichert
    expect(await submit(token, data, ["sms_reminders", "sms_reminders", "marketing" as never])).toEqual({ ok: true });
    const rows = await asOrg<{ type: string; granted: boolean; recordedAt: Date; via: string }>('select type, granted, recorded_at as "recordedAt", via from consents where patient_id = $1', [p]);
    expect([...grantedConsents(rows)].sort()).toEqual(["email_reminders", "photo_documentation", "privacy_notice", "sms_reminders"]);
    expect(rows.filter((r) => r.via === "online-anamnese").map((r) => r.type).sort()).toEqual(["privacy_notice", "sms_reminders"]);
  });

  it("Hinweise auf Folgetermine: eigene Einwilligung mit eigener Textversion – online wie in der Akte", async () => {
    const { RECALL_CONSENT_VERSION } = await import("@/lib/consents");
    const { recordConsent } = await import("@/server/consents");
    const userId = (await pool.query("insert into users (email, name, password_hash) values ($1, 'T', 'x') returning id", [`ein-${Date.now()}@example.org`])).rows[0].id;
    await pool.query("insert into memberships (organization_id, user_id, role) values ($1,$2,'owner')", [orgId, userId]);
    const p = (await asOrg<{ id: string }>("insert into patients (organization_id, number, last_name) values ($1, 51, 'Folge') returning id", [orgId]))[0].id;
    const { token, tokenHash } = generateLinkToken();
    await pool.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,'anamnesis',$3, now() + interval '1 day')", [orgId, p, tokenHash]);
    expect(await submit(token, data, ["email_reminders", "recall_notices"])).toEqual({ ok: true });
    expect(await recordConsent(orgId, { patientId: p, type: "recall_notices", granted: true, via: "praxis", recordedBy: userId })).toEqual({ ok: true });
    const rows = await asOrg<{ type: string; via: string; version: string }>("select type::text, via, version from consents where patient_id = $1 order by via, type::text", [p]);
    const { ONLINE_CONSENT_VERSION } = await import("@/server/anamnesis");
    expect(rows).toEqual([
      { type: "email_reminders", via: "online-anamnese", version: ONLINE_CONSENT_VERSION },
      { type: "privacy_notice", via: "online-anamnese", version: ONLINE_CONSENT_VERSION },
      { type: "recall_notices", via: "online-anamnese", version: RECALL_CONSENT_VERSION },
      { type: "recall_notices", via: "praxis", version: RECALL_CONSENT_VERSION },
    ]);
  });

  it("Nachweis nennt die Textversion je Einwilligung", async () => {
    const { RECALL_CONSENT_VERSION } = await import("@/lib/consents");
    const { ONLINE_CONSENT_VERSION } = await import("@/server/anamnesis");
    const p = (await asOrg<{ id: string }>("insert into patients (organization_id, number, last_name) values ($1, 52, 'Nachweis') returning id", [orgId]))[0].id;
    const { token, tokenHash } = generateLinkToken();
    await pool.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,'anamnesis',$3, now() + interval '1 day')", [orgId, p, tokenHash]);
    expect(await submit(token, data, ["recall_notices"])).toEqual({ ok: true });
    const [log] = await asOrg<{ meta: { consentVersions: unknown } }>("select meta from audit_log where action = 'anamnesis.online.submit' and entity_id = $1", [p]);
    expect(log.meta.consentVersions).toEqual({ privacy_notice: ONLINE_CONSENT_VERSION, recall_notices: RECALL_CONSENT_VERSION });
  });

  it("nach beantragter Löschung der Praxis: Bogen gesperrt, Link wird nicht verbraucht", async () => {
    const { publicLinkInfo } = await import("@/server/anamnesis");
    const token = await newLink();
    expect(await publicLinkInfo(token)).not.toBeNull();
    await pool.query("update organizations set deletion_requested_at = now() where id = $1", [orgId]);
    try {
      expect(await publicLinkInfo(token)).toBeNull();
      expect(await submit(token, data, [])).toEqual({ ok: false });
    } finally {
      await pool.query("update organizations set deletion_requested_at = null where id = $1", [orgId]);
    }
    expect(await submit(token, data, [])).toEqual({ ok: true });
  });

  it("parallele Einlösung: genau eine gewinnt", async () => {
    const token = await newLink();
    const results = await Promise.all([submit(token, data, []), submit(token, data, []), submit(token, data, [])]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("abgelaufene, widerrufene und unbekannte Links werden abgewiesen", async () => {
    expect(await submit(await newLink({ expiresInMs: -1000 }), data, [])).toEqual({ ok: false });
    expect(await submit(await newLink({ revoked: true }), data, [])).toEqual({ ok: false });
    expect(await submit(generateLinkToken().token, data, [])).toEqual({ ok: false });
    expect(await submit("kaputt", data, [])).toEqual({ ok: false });
  });

  it("parallele Link-Erzeugung hinterlässt genau einen gültigen Link", async () => {
    const { createAnamnesisLink } = await import("@/server/anamnesis");
    const { can } = await import("@/lib/auth/permissions");
    const userId = (await pool.query("insert into users (email, name, password_hash) values ($1, 'T', 'x') returning id", [`an-${Date.now()}@example.org`])).rows[0].id;
    await pool.query("insert into memberships (organization_id, user_id, role) values ($1,$2,'owner')", [orgId, userId]);
    const auth = { sessionId: "s", user: { id: userId, email: "t@example.org", name: "T", totpEnabled: false, isPlatformAdmin: false }, organization: { id: orgId, name: "P", slug: "p", smallBusiness: false, state: "BB" }, billing: { plan: "internal", subscriptionStatus: "active", trialEndsAt: null, currentPeriodEnd: null, seats: 1 }, access: { mode: "full" as const }, readOnly: false, support: null, mutating: true, role: "owner" as const, can: (p: Parameters<typeof can>[1]) => can("owner", p) };
    const results = await Promise.all(Array.from({ length: 5 }, () => createAnamnesisLink(auth, patientId)));
    expect(results.filter((r) => "token" in r).length).toBeGreaterThanOrEqual(1);
    const active = await pool.query("select count(*)::int n from patient_links where patient_id = $1 and purpose = 'anamnesis' and used_at is null and revoked_at is null", [patientId]);
    expect(active.rows[0].n).toBe(1);
  });

  it("setzt gemeldete Risiken ergänzend am Patienten", async () => {
    const [p] = await asOrg<{ risk_flags: { diabetes?: boolean } }>("select risk_flags from patients where id = $1", [patientId]);
    expect(p.risk_flags.diabetes).toBe(true);
  });

  it("Online-Angabe zu Beschwerden setzt kein Merkmal „Neuropathie“; ein vorhandenes Merkmal bleibt erhalten", async () => {
    const r = parseAnamnesis({ diabetes: "on", neuropathy: "on" }, "online");
    if (!r.ok) throw new Error("parse");
    // offenen Link aus dem Test davor zurückziehen (je Patient:in ist nur ein aktiver Link erlaubt)
    await asOrg("update patient_links set revoked_at = now() where patient_id = $1 and used_at is null and revoked_at is null", [patientId]);
    expect(await submit(await newLink(), r.data, [])).toEqual({ ok: true });
    const read = async () => (await asOrg<{ risk_flags: { diabetes?: boolean; neuropathy?: boolean } }>("select risk_flags from patients where id = $1", [patientId]))[0].risk_flags;
    expect(await read()).toMatchObject({ diabetes: true, neuropathy: false });
    // Angabe selbst bleibt in der (ungeprüften) Online-Version der Anamnese stehen
    const [a] = await asOrg<{ data: { neuropathy?: boolean } }>("select data from anamneses where patient_id = $1 order by created_at desc limit 1", [patientId]);
    expect(a.data.neuropathy).toBe(true);
    // früher gesetztes Merkmal (auch automatisch gesetzt) wird nicht gelöscht
    await asOrg("update patients set risk_flags = risk_flags || '{\"neuropathy\": true}'::jsonb where id = $1", [patientId]);
    expect(await submit(await newLink(), data, [])).toEqual({ ok: true });
    expect((await read()).neuropathy).toBe(true);
  });

  it("archivierte Akte: Link wird abgewiesen und nicht verbraucht", async () => {
    const archived = (await asOrg<{ id: string }>("insert into patients (organization_id, number, last_name, archived_at) values ($1, 99, 'Archiv', now()) returning id", [orgId]))[0].id;
    const { token, tokenHash } = generateLinkToken();
    await pool.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,'anamnesis',$3, now() + interval '1 day')", [orgId, archived, tokenHash]);
    expect(await submit(token, data, [])).toEqual({ ok: false });
    const link = await pool.query("select used_at from patient_links where token_hash = $1", [tokenHash]);
    expect(link.rows[0].used_at).toBeNull();
    expect(await asOrg("select 1 from anamneses where patient_id = $1", [archived])).toHaveLength(0);
  });

  it("anamneses bleiben unveränderbar (Versionen)", async () => {
    await expect(asOrg("update anamneses set data = '{}'::jsonb where patient_id = $1", [patientId])).rejects.toThrow(/unveränderbar/);
  });
});
