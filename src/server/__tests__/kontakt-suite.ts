/**
 * Kontaktformular → Vertriebstool gegen eine echte Datenbank (gemockter MailPort, es wird nichts versendet):
 * neuer Lead mit Herkunft, nur ein Verlaufseintrag bei bekannter E-Mail, nie eine Werbe-Einwilligung aus dem Formular,
 * Telefonnummer nur im Verlauf, Sperrliste, Löschfrist, Benachrichtigung des Betreibers ohne Angaben der Praxis.
 * Läuft als letzter Block INNERHALB von vertrieb.db.test.ts (dort eingebunden): Beide arbeiten auf sales_leads,
 * sales_settings und sales_blocklist der gemeinsamen Test-DB – als eigene Testdatei liefen sie parallel und
 * würden sich gegenseitig die Daten löschen. „server-only“ und das Audit sind dort gemockt.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MockMailAdapter } from "@/integrations/mail/mail";
import { parseAnfrage, WERBUNG_WORTLAUT, type Anfrage } from "@/lib/kontakt/anfrage";
import { art14Overdue } from "@/lib/vertrieb/dsgvo";
import type { Pool } from "pg";
import type { fixtures } from "./db-fixtures";

const env = { PUBLIC_URL: "https://podo.example", PUBLIC_CONTACT_EMAIL: "kontakt@podo.example", NODE_ENV: "test" };
const now = new Date("2026-12-23T10:00:00Z");

function anfrage(over: Record<string, string> = {}): Anfrage {
  const r = parseAnfrage({
    praxis: "Kontakt-Praxis Muster",
    name: "Erika Muster",
    email: "anfrage@kontakt-test.example",
    telefon: "",
    behandler: "2-3",
    software: "pododesk",
    kasse: "ja",
    wunsch: "testzugang",
    nachricht: "Wir möchten PodoHero ausprobieren.",
    werbung: "",
    ...over,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.data;
}

export function kontaktSuite(ctx: { f: ReturnType<typeof fixtures>; ownerPool: Pool }) {
  describe("Kontaktformular → Lead", () => {
    const { f, ownerPool } = ctx;
    let k: typeof import("../kontakt");
    let v: typeof import("../vertrieb");
    let auditCalls: () => { action: string; entityId?: string; meta?: Record<string, unknown>; withoutIp?: boolean }[];
    const leadByEmail = async (email: string) => (await f.pool.query("select *, source_retrieved_at::text as retrieved from sales_leads where lower(email) = $1", [email])).rows;
    const events = async (leadId: string) => (await f.pool.query("select kind, text, meta, created_by from sales_lead_events where lead_id = $1 order by created_at, kind", [leadId])).rows;
    const cleanup = async () => {
      await f.pool.query("delete from sales_leads where email like '%@kontakt-test.example'; delete from sales_blocklist");
    };

    beforeAll(async () => {
      k = await import("../kontakt");
      v = await import("../vertrieb");
      const { audit } = await import("@/lib/audit");
      auditCalls = () => vi.mocked(audit).mock.calls.map((c) => c[0] as { action: string; entityId?: string; meta?: Record<string, unknown>; withoutIp?: boolean });
      await cleanup();
      // Kanarienwert der Sperrliste neu setzen lassen (vorherige Tests wechseln den Schlüssel)
      await ownerPool.query("delete from sales_settings");
    });
    afterAll(cleanup);

    it("neue Anfrage: Lead mit Quelle, Abrufdatum heute, Status „Interessiert“, Löschfrist 12 Monate – ohne Werbe-Einwilligung", async () => {
      const port = new MockMailAdapter();
      const r = await k.submitContactRequest(anfrage(), { now, env, port });
      expect(r).toMatchObject({ outcome: "created" });
      expect(port.sent).toHaveLength(0); // erst mit notify (nach der Antwort)
      expect(await r.notify()).toBe(true);
      const [lead] = await leadByEmail("anfrage@kontakt-test.example");
      expect(lead).toMatchObject({ id: r.leadId, name: "Kontakt-Praxis Muster", contact_person: "Erika Muster", source: "Kontaktformular Website", retrieved: "2026-12-23", status: "interessiert", step: 0, phone: null });
      // Anfrage ist KEINE Werbe-Einwilligung: weder E-Mail noch Telefon
      expect(lead.consent_at).toBeNull();
      expect(lead.consent_email_kind).toBeNull();
      expect(lead.consent_phone_at).toBeNull();
      expect(new Date(lead.delete_after).toISOString()).toBe("2027-12-23T10:00:00.000Z");
      // eigene Anfrage: kein Erstbrief nach Art. 14 fällig, auch nach Monaten nicht
      expect(art14Overdue({ source: lead.source, sourceRetrievedAt: lead.retrieved, art14NoticeAt: null }, "2027-06-01")).toBe(false);

      const ev = await events(lead.id);
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ kind: "inquiry", text: "Wir möchten PodoHero ausprobieren.", created_by: null });
      expect(ev[0].meta).toMatchObject({ wunsch: "testzugang", wunschLabel: "Testzugang", behandler: "2 bis 3", software: "pododesk", kasse: "ja", telefon: null, werbung: null, merged: false });

      // Benachrichtigung an den Betreiber: nur Verweis auf den Eintrag, keine Angaben der Praxis
      expect(port.sent).toHaveLength(1);
      expect(port.sent[0].to).toBe("kontakt@podo.example");
      expect(port.sent[0].text).toContain(`https://podo.example/plattform/vertrieb/${lead.id}`);
      expect(port.sent[0].text).not.toMatch(/Muster|kontakt-test\.example|ausprobieren/);
      // Audit ohne Personendaten und ohne IP
      const a = auditCalls().find((c) => c.action === "kontakt.anfrage" && c.entityId === lead.id)!;
      expect(a).toMatchObject({ meta: { merged: false, wunsch: "testzugang", neuigkeiten: false }, withoutIp: true });
      // im Vertriebstool sichtbar und nicht für den Mailversand freigegeben
      const pre = await v.previewSend([lead.id], { now, env });
      expect(pre.count).toBe(0);
      expect(pre.first).toBeNull();
    });

    /** Alle Spalten des Leads – eine Anfrage darf an einem bestehenden Eintrag nichts ändern */
    const snapshot = async (email: string) => (await f.pool.query("select * from sales_leads where lower(email) = $1", [email])).rows[0];

    it("gleiche E-Mail (andere Schreibweise): kein Duplikat, nur ein neuer Verlaufseintrag – der Lead bleibt unverändert", async () => {
      const before = await snapshot("anfrage@kontakt-test.example");
      const later = new Date(now.getTime() + 3600_000);
      const r = await k.submitContactRequest(anfrage({ email: "Anfrage@Kontakt-Test.example", praxis: "Ganz andere Praxis", name: "Jemand Anderes", wunsch: "rueckruf", telefon: "030 1234567", nachricht: "" }), {
        now: later,
        env: {},
      });
      expect(r).toMatchObject({ outcome: "merged", leadId: before.id });
      expect(await r.notify()).toBe(false);
      expect(await leadByEmail("anfrage@kontakt-test.example")).toHaveLength(1);
      expect(await snapshot("anfrage@kontakt-test.example")).toEqual(before);
      const ev = await events(before.id);
      expect(ev.map((e) => e.kind)).toEqual(["inquiry", "inquiry"]);
      // Rückrufnummer nur im Verlauf
      expect(ev[1].meta).toMatchObject({ wunsch: "rueckruf", telefon: "030 1234567", praxis: "Ganz andere Praxis", ansprechperson: "Jemand Anderes", merged: true });
      expect(ev[1].text).toBeNull();
    });

    it("neuer Lead mit Telefonnummer: Nummer nur im Verlauf, nicht im Telefonfeld", async () => {
      const r = await k.submitContactRequest(anfrage({ email: "rueckruf@kontakt-test.example", wunsch: "rueckruf", telefon: "030 1234567" }), { now, env: {} });
      expect(await snapshot("rueckruf@kontakt-test.example")).toMatchObject({ phone: null, consent_phone_at: null });
      expect((await events(r.leadId!))[0].meta).toMatchObject({ telefon: "030 1234567" });
    });

    it("Kästchen gesetzt: nur Wortlaut und Zeitpunkt im Verlauf, nie eine Einwilligung; ein Widerruf bleibt bestehen", async () => {
      const admin = await f.user();
      const t = new Date(now.getTime() + 2 * 3600_000);
      const r = await k.submitContactRequest(anfrage({ email: "news@kontakt-test.example", werbung: "on" }), { now: t, env: {} });
      expect(await snapshot("news@kontakt-test.example")).toMatchObject({ consent_at: null, consent_note: null, consent_email_kind: null, consent_email_revoked_at: null });
      const ev = await events(r.leadId!);
      expect(ev.map((e) => e.kind)).toEqual(["inquiry"]);
      expect(ev[0].meta.werbung).toEqual({ wortlaut: WERBUNG_WORTLAUT, zeitpunkt: t.toISOString() });
      expect((await v.previewSend([r.leadId!], { now: t, env })).count).toBe(0);

      await v.recordLeadConsent(admin, r.leadId!, { channel: "email", note: "E-Mail vom 01.12.2026", kind: "email", date: "2026-12-01" });
      await f.pool.query("update sales_leads set consent_email_revoked_at = $2 where id = $1", [r.leadId, now]);
      const revoked = await snapshot("news@kontakt-test.example");
      await k.submitContactRequest(anfrage({ email: "news@kontakt-test.example", werbung: "on" }), { now: new Date(t.getTime() + 60_000), env: {} });
      expect(await snapshot("news@kontakt-test.example")).toEqual(revoked);
      expect(revoked.consent_email_revoked_at).not.toBeNull();
    });

    it("bestehender Lead aus anderer Quelle: unverändert, fällt aber im Schnellfilter „Anfragen“ auf (neueste zuerst)", async () => {
      const admin = await f.user();
      const create = (name: string, email: string, zip: string) =>
        v.createLead(admin, { name, contactPerson: null, email, phone: null, website: null, street: null, zip, city: "Berlin", distanceKm: null, source: "OpenStreetMap", sourceRetrievedAt: "2026-12-01", notes: null }, {}, now);
      const id = await create("Praxis Altbestand", "alt@kontakt-test.example", "10115");
      await create("Praxis ohne Anfrage", "still@kontakt-test.example", "10117");
      const before = await snapshot("alt@kontakt-test.example");
      const at = new Date(now.getTime() + 24 * 3600_000);
      const r = await k.submitContactRequest(anfrage({ email: "alt@kontakt-test.example", telefon: "030 555666" }), { now: at, env: {} });
      expect(r).toMatchObject({ outcome: "merged", leadId: id });
      expect(await snapshot("alt@kontakt-test.example")).toEqual(before);
      expect(before).toMatchObject({ status: "neu", source: "OpenStreetMap", contact_person: null, phone: null });
      const pl = await import("../vertrieb-pipeline");
      const hits = pl.filterPipeline(await pl.loadPipeline(), { inquiry: true });
      expect(hits[0]).toMatchObject({ id, lastInquiryAt: at });
      expect(hits.map((l) => l.email)).toContain("anfrage@kontakt-test.example");
      expect(hits.map((l) => l.email)).not.toContain("still@kontakt-test.example");
    });

    it("Sperrliste (Widerspruch): kein Lead, keine Einwilligung – Anfrage nur per E-Mail an den Betreiber", async () => {
      const admin = await f.user();
      await v.addSuppression(admin, "gesperrt@kontakt-test.example");
      const port = new MockMailAdapter();
      const r = await k.submitContactRequest(anfrage({ email: "gesperrt@kontakt-test.example", werbung: "on", wunsch: "rueckruf", telefon: "030 7654321" }), { now, env, port });
      expect(r).toMatchObject({ outcome: "blocked", leadId: null });
      expect(await r.notify()).toBe(true);
      expect(await leadByEmail("gesperrt@kontakt-test.example")).toHaveLength(0);
      expect(port.sent).toHaveLength(1);
      expect(port.sent[0].text).toContain("Sperrliste");
      expect(port.sent[0].text).toContain("gesperrt@kontakt-test.example");
      expect(port.sent[0].text).toContain("Rückrufbitte unter: 030 7654321");
      expect(port.sent[0].text).not.toContain("Neuigkeiten");
      // ohne eingerichteten Versand: Warnung im Protokoll, ohne Adresse
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const r2 = await k.submitContactRequest(anfrage({ email: "gesperrt@kontakt-test.example" }), { now, env: {} });
        expect(r2.outcome).toBe("blocked");
        expect(await r2.notify()).toBe(false);
        const lines = err.mock.calls.map((c) => String(c[0]));
        expect(lines.filter((l) => l.includes("kontakt.gesperrt_ohne_versand"))).toHaveLength(1);
        expect(lines.join()).not.toContain("gesperrt@");
      } finally {
        err.mockRestore();
      }
    });

    it("Abmeldung während der Anfrage: Sperrliste zählt nach dem Warten – die gelöschte Praxis entsteht nicht neu", async () => {
      const { blocklistHash } = await import("@/lib/vertrieb/blocklist");
      const email = "gleichzeitig@kontakt-test.example";
      await k.submitContactRequest(anfrage({ email }), { now, env: {} });
      const c = await f.pool.connect();
      try {
        await c.query("begin");
        await c.query("select id from sales_leads where email = $1 for update", [email]);
        const pending = k.submitContactRequest(anfrage({ email }), { now, env: {} });
        // warten, bis die Anfrage auf die gesperrte Zeile wartet
        await expect
          .poll(async () => (await ownerPool.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rows[0].n)
          .toBeGreaterThan(0);
        await c.query("insert into sales_blocklist (hash, kind, reason) values ($1, 'email', 'abgemeldet')", [blocklistHash(email)]);
        await c.query("delete from sales_leads where email = $1", [email]);
        await c.query("commit");
        expect(await pending).toMatchObject({ outcome: "blocked", leadId: null });
      } finally {
        c.release();
      }
      expect(await leadByEmail(email)).toHaveLength(0);
    });

    it("höchstens 10 Benachrichtigungen je Stunde – gespeichert wird trotzdem, eine Warnung im Protokoll", async () => {
      k.kontaktMailLimiter.reset();
      const port = new MockMailAdapter();
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        for (let i = 0; i < 13; i++) await (await k.submitContactRequest(anfrage({ email: "viele@kontakt-test.example" }), { now, env, port })).notify();
        expect(port.sent).toHaveLength(10);
        expect(err.mock.calls.filter((c) => String(c[0]).includes("kontakt.maillimit"))).toHaveLength(1);
      } finally {
        err.mockRestore();
        k.kontaktMailLimiter.reset();
      }
      expect(await events((await leadByEmail("viele@kontakt-test.example"))[0].id)).toHaveLength(13);
    });

    it("Benachrichtigung scheitert oder ist nicht eingerichtet: Anfrage ist trotzdem gespeichert", async () => {
      const failing = {
        kind: "mock" as const,
        isMock: true,
        source: "mock" as const,
        send: async () => {
          throw new Error("smtp weg");
        },
      };
      const r = await k.submitContactRequest(anfrage({ email: "ohne-mail@kontakt-test.example" }), { now, env, port: failing });
      expect(r).toMatchObject({ outcome: "created" });
      expect(await r.notify()).toBe(false);
      expect(await leadByEmail("ohne-mail@kontakt-test.example")).toHaveLength(1);
      // ungültige Betreiber-Adresse: kein Versandversuch
      const port = new MockMailAdapter();
      const r2 = await k.submitContactRequest(anfrage({ email: "ohne-mail@kontakt-test.example" }), { now, env: { PUBLIC_CONTACT_EMAIL: "kein mail" }, port });
      expect(await r2.notify()).toBe(false);
      expect(port.sent).toHaveLength(0);
    });

    it("gleichzeitige Anfragen derselben Adresse ergeben einen Lead", async () => {
      const rs = await Promise.all(Array.from({ length: 4 }, () => k.submitContactRequest(anfrage({ email: "parallel@kontakt-test.example" }), { now, env: {} })));
      expect(rs.filter((r) => r.outcome === "created")).toHaveLength(1);
      const rows = await leadByEmail("parallel@kontakt-test.example");
      expect(rows).toHaveLength(1);
      expect(await events(rows[0].id)).toHaveLength(4);
    });

    it("Löschlauf: weder das Kästchen noch eine neue Anfrage verlängert die Frist; mit echter Einwilligung zählt die letzte Anfrage", async () => {
      await cleanup();
      const admin = await f.user();
      await k.submitContactRequest(anfrage({ email: "haken@kontakt-test.example", werbung: "on" }), { now, env: {} });
      const mit = await k.submitContactRequest(anfrage({ email: "mit@kontakt-test.example" }), { now, env: {} });
      await v.recordLeadConsent(admin, mit.leadId!, { channel: "email", note: "E-Mail vom 01.12.2026", kind: "email", date: "2026-12-01" });
      // kurz vor dem Löschdatum meldet sich die Praxis mit Kästchen noch einmal
      await k.submitContactRequest(anfrage({ email: "haken@kontakt-test.example", werbung: "on" }), { now: new Date("2027-12-20T10:00:00Z"), env: {} });
      await v.purgeStaleLeads(new Date("2028-01-24T10:00:00Z"));
      expect(await leadByEmail("haken@kontakt-test.example")).toHaveLength(0);
      expect(await leadByEmail("mit@kontakt-test.example")).toHaveLength(1);
      // 20 Monate später fragt die Praxis mit Einwilligung erneut an: 24 Monate ab dieser Anfrage
      await k.submitContactRequest(anfrage({ email: "mit@kontakt-test.example" }), { now: new Date("2028-08-23T10:00:00Z"), env: {} });
      await v.purgeStaleLeads(new Date("2029-01-10T10:00:00Z"));
      expect(await leadByEmail("mit@kontakt-test.example")).toHaveLength(1);
      await v.purgeStaleLeads(new Date("2030-09-01T10:00:00Z"));
      expect(await leadByEmail("mit@kontakt-test.example")).toHaveLength(0);
    });
  });
}
