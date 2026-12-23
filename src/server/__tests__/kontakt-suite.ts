/**
 * Kontaktformular → Vertriebstool gegen eine echte Datenbank (gemockter MailPort, es wird nichts versendet):
 * neuer Lead mit Herkunft, Zusammenführen bei gleicher E-Mail, Trennung Anfrage / Werbe-Einwilligung, Rückrufbitte
 * ohne Telefon-Einwilligung, Sperrliste, Löschfrist, Benachrichtigung des Betreibers ohne Angaben der Praxis.
 * Läuft als letzter Block INNERHALB von vertrieb.db.test.ts (dort eingebunden): Beide arbeiten auf sales_leads,
 * sales_settings und sales_blocklist der gemeinsamen Test-DB – als eigene Testdatei liefen sie parallel und
 * würden sich gegenseitig die Daten löschen. „server-only“ und das Audit sind dort gemockt.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MockMailAdapter } from "@/integrations/mail/mail";
import { parseAnfrage, WERBUNG_WORTLAUT, type Anfrage } from "@/lib/kontakt/anfrage";
import { art14Overdue, emailConsentValid, phoneConsentValid, phoneVisible } from "@/lib/vertrieb/dsgvo";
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
      expect(r).toMatchObject({ outcome: "created", notified: true });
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
      expect(ev[0].meta).toMatchObject({ wunsch: "testzugang", wunschLabel: "Testzugang", behandler: "2 bis 3", software: "pododesk", kasse: "ja", telefon: null, werbung: false, merged: false });

      // Benachrichtigung an den Betreiber: nur Verweis auf den Eintrag, keine Angaben der Praxis
      expect(port.sent).toHaveLength(1);
      expect(port.sent[0].to).toBe("kontakt@podo.example");
      expect(port.sent[0].text).toContain(`https://podo.example/plattform/vertrieb/${lead.id}`);
      expect(port.sent[0].text).not.toMatch(/Muster|kontakt-test\.example|ausprobieren/);
      // Audit ohne Personendaten und ohne IP
      const a = auditCalls().find((c) => c.action === "kontakt.anfrage" && c.entityId === lead.id)!;
      expect(a).toMatchObject({ meta: { merged: false, wunsch: "testzugang", consent: false }, withoutIp: true });
      // im Vertriebstool sichtbar und nicht für den Mailversand freigegeben
      const pre = await v.previewSend([lead.id], { now, env });
      expect(pre.count).toBe(0);
      expect(pre.first).toBeNull();
    });

    it("gleiche E-Mail (andere Schreibweise): kein Duplikat, neuer Verlaufseintrag; bestehende Angaben werden nicht überschrieben", async () => {
      const later = new Date(now.getTime() + 3600_000);
      const r = await k.submitContactRequest(anfrage({ email: "Anfrage@Kontakt-Test.example", praxis: "Ganz andere Praxis", name: "Jemand Anderes", wunsch: "rueckruf", telefon: "030 1234567", nachricht: "" }), {
        now: later,
        env: {},
      });
      expect(r).toMatchObject({ outcome: "merged", notified: false });
      const rows = await leadByEmail("anfrage@kontakt-test.example");
      expect(rows).toHaveLength(1);
      const lead = rows[0];
      expect(lead.id).toBe(r.leadId);
      // Name/Ansprechperson bleiben (unangemeldetes Formular überschreibt nichts), leeres Telefon wird ergänzt
      expect(lead).toMatchObject({ name: "Kontakt-Praxis Muster", contact_person: "Erika Muster", phone: "030 1234567", status: "interessiert" });
      expect(new Date(lead.delete_after).toISOString()).toBe("2027-12-23T10:00:00.000Z"); // Frist wird nicht verlängert
      // Rückrufbitte: Nummer im Verlauf, aber KEINE Telefon-Einwilligung – in den Stammdaten bleibt sie ausgeblendet
      expect(lead.consent_phone_at).toBeNull();
      expect(phoneConsentValid({ consentEmailAt: lead.consent_at, consentPhoneAt: lead.consent_phone_at })).toBe(false);
      expect(phoneVisible({ consentEmailAt: null, consentPhoneAt: null, status: lead.status, org: null })).toBe(false);
      const ev = await events(lead.id);
      expect(ev.map((e) => e.kind)).toEqual(["inquiry", "inquiry"]);
      expect(ev[1].meta).toMatchObject({ wunsch: "rueckruf", telefon: "030 1234567", praxis: "Ganz andere Praxis", ansprechperson: "Jemand Anderes", merged: true });
      expect(ev[1].text).toBeNull();
    });

    it("Kästchen gesetzt: E-Mail-Einwilligung mit Erteilungsweg „Kontaktformular (Website)“ und Wortlaut – nur dann", async () => {
      const t = new Date(now.getTime() + 2 * 3600_000);
      await k.submitContactRequest(anfrage({ werbung: "on" }), { now: t, env: {} });
      const [lead] = await leadByEmail("anfrage@kontakt-test.example");
      expect(lead.consent_email_kind).toBe("formular");
      expect(new Date(lead.consent_at).toISOString()).toBe(t.toISOString());
      expect(lead.consent_note).toContain(WERBUNG_WORTLAUT);
      expect(lead.consent_note).toContain("23.12.2026");
      expect(lead.consent_phone_at).toBeNull(); // weiterhin keine Telefon-Einwilligung
      expect(emailConsentValid({ consentEmailAt: lead.consent_at, consentEmailRevokedAt: lead.consent_email_revoked_at })).toBe(true);
      const ev = await events(lead.id);
      const consent = ev.filter((e) => e.kind === "consent");
      expect(consent).toHaveLength(1);
      expect(consent[0].meta).toMatchObject({ channel: "email", kind: "formular", kindLabel: "Kontaktformular (Website)" });
      // erneute Anfrage mit Kästchen: bestehende gültige Einwilligung bleibt unverändert (kein zweiter Vermerk)
      await k.submitContactRequest(anfrage({ werbung: "on" }), { now: new Date(t.getTime() + 60_000), env: {} });
      const [again] = await leadByEmail("anfrage@kontakt-test.example");
      expect(new Date(again.consent_at).toISOString()).toBe(t.toISOString());
      expect((await events(lead.id)).filter((e) => e.kind === "consent")).toHaveLength(1);
    });

    it("bestehender Lead aus anderer Quelle: Herkunft bleibt, Status wird „Interessiert“ (Kunde bleibt Kunde)", async () => {
      const admin = await f.user();
      const id = await v.createLead(
        admin,
        {
          name: "Praxis Altbestand",
          contactPerson: null,
          email: "alt@kontakt-test.example",
          phone: null,
          website: null,
          street: null,
          zip: "10115",
          city: "Berlin",
          distanceKm: null,
          source: "OpenStreetMap",
          sourceRetrievedAt: "2026-12-01",
          notes: null,
        },
        {},
        now,
      );
      const r = await k.submitContactRequest(anfrage({ email: "alt@kontakt-test.example" }), { now, env: {} });
      expect(r).toMatchObject({ outcome: "merged", leadId: id });
      const [lead] = await leadByEmail("alt@kontakt-test.example");
      expect(lead).toMatchObject({ source: "OpenStreetMap", status: "interessiert", contact_person: "Erika Muster", name: "Praxis Altbestand" });
      expect((await events(id)).map((e) => e.kind).sort()).toEqual(["inquiry", "status"]);
      await v.setLeadStatus(admin, id, "kunde");
      await k.submitContactRequest(anfrage({ email: "alt@kontakt-test.example" }), { now, env: {} });
      expect((await leadByEmail("alt@kontakt-test.example"))[0].status).toBe("kunde");
    });

    it("Sperrliste (Widerspruch): kein Lead, keine Einwilligung – Anfrage nur per E-Mail an den Betreiber", async () => {
      const admin = await f.user();
      await v.addSuppression(admin, "gesperrt@kontakt-test.example");
      const port = new MockMailAdapter();
      const r = await k.submitContactRequest(anfrage({ email: "gesperrt@kontakt-test.example", werbung: "on", wunsch: "rueckruf", telefon: "030 7654321" }), { now, env, port });
      expect(r).toEqual({ outcome: "blocked", leadId: null, notified: true });
      expect(await leadByEmail("gesperrt@kontakt-test.example")).toHaveLength(0);
      expect(port.sent).toHaveLength(1);
      expect(port.sent[0].text).toContain("Sperrliste");
      expect(port.sent[0].text).toContain("gesperrt@kontakt-test.example");
      expect(port.sent[0].text).toContain("Rückrufbitte unter: 030 7654321");
      expect(port.sent[0].text).not.toContain("Neuigkeiten per E-Mail");
      // ohne eingerichtete Benachrichtigung meldet das Ergebnis „nicht benachrichtigt“ (die Action zeigt dann keinen Erfolg)
      expect(await k.submitContactRequest(anfrage({ email: "gesperrt@kontakt-test.example" }), { now, env: {} })).toEqual({ outcome: "blocked", leadId: null, notified: false });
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
      expect(r).toMatchObject({ outcome: "created", notified: false });
      expect(await leadByEmail("ohne-mail@kontakt-test.example")).toHaveLength(1);
      // ungültige Betreiber-Adresse: kein Versandversuch
      const port = new MockMailAdapter();
      await k.submitContactRequest(anfrage({ email: "ohne-mail@kontakt-test.example" }), { now, env: { PUBLIC_CONTACT_EMAIL: "kein mail" }, port });
      expect(port.sent).toHaveLength(0);
    });

    it("gleichzeitige Anfragen derselben Adresse ergeben einen Lead", async () => {
      const rs = await Promise.all(Array.from({ length: 4 }, () => k.submitContactRequest(anfrage({ email: "parallel@kontakt-test.example" }), { now, env: {} })));
      expect(rs.filter((r) => r.outcome === "created")).toHaveLength(1);
      const rows = await leadByEmail("parallel@kontakt-test.example");
      expect(rows).toHaveLength(1);
      expect(await events(rows[0].id)).toHaveLength(4);
    });

    it("Löschlauf: Anfrage ohne Einwilligung wird am Löschdatum gelöscht, mit Einwilligung zählt die letzte Anfrage als Reaktion", async () => {
      await cleanup();
      await k.submitContactRequest(anfrage({ email: "ohne@kontakt-test.example" }), { now, env: {} });
      await k.submitContactRequest(anfrage({ email: "mit@kontakt-test.example", werbung: "on" }), { now, env: {} });
      const in13 = new Date("2028-01-24T10:00:00Z");
      // 20 Monate später meldet sich die Praxis mit Einwilligung erneut
      await k.submitContactRequest(anfrage({ email: "mit@kontakt-test.example" }), { now: new Date("2028-08-23T10:00:00Z"), env: {} });
      await v.purgeStaleLeads(in13);
      expect(await leadByEmail("ohne@kontakt-test.example")).toHaveLength(0);
      expect(await leadByEmail("mit@kontakt-test.example")).toHaveLength(1);
      // 24 Monate nach der Einwilligung, aber weniger als 24 Monate nach der letzten Anfrage: bleibt
      await v.purgeStaleLeads(new Date("2029-01-10T10:00:00Z"));
      expect(await leadByEmail("mit@kontakt-test.example")).toHaveLength(1);
      await v.purgeStaleLeads(new Date("2030-09-01T10:00:00Z"));
      expect(await leadByEmail("mit@kontakt-test.example")).toHaveLength(0);
    });
  });
}
