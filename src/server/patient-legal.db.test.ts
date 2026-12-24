/**
 * Impressum und Datenschutzhinweise auf den Patientenseiten (Portal, Anamnesebogen, Wartelisten-Angebot):
 * erreichbar auch ohne Praxis-Website und ohne Online-Buchung – aber nur mit signiertem Verweis aus einem gültigen
 * persönlichen Link (sonst ließen sich über erratene Kürzel Stammdaten von Praxen abrufen).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Rechtliche Hinweise auf Patientenseiten (DB)", () => {
  const f = fixtures(TEST_DB!);
  let web: typeof import("./website");
  let load: typeof import("@/app/buchen/[slug]/_legal/load").loadBookingLegal;
  let PrivacyContent: typeof import("@/app/p/[slug]/_site/legal-content").PrivacyContent;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    web = await import("./website");
    load = (await import("@/app/buchen/[slug]/_legal/load")).loadBookingLegal;
    PrivacyContent = (await import("@/app/p/[slug]/_site/legal-content")).PrivacyContent;
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const slugOf = async (org: string) => (await f.pool.query("select slug from organizations where id = $1", [org])).rows[0].slug as string;
  const link = (org: string, patient: string, purpose: string) =>
    f.pool.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,$3, md5(random()::text) || md5(random()::text), now() + interval '1 day')", [org, patient, purpose]);
  const privacy = async (slug: string) => renderToStaticMarkup(createElement(PrivacyContent, { site: (await web.loadPracticeLegal(slug))! }));

  const refOf = (href: string) => new URL(href, "http://x").searchParams.get("h");

  it("ohne Website und ohne Online-Buchung: nur mit signiertem Verweis, ohne Freitexte der unveröffentlichten Website", async () => {
    const org = await f.org({ settings: { website: { enabled: false, imprint: "Entwurf-Impressum", privacy: "Entwurf-Datenschutz" } } });
    const other = await f.org({});
    const slug = await slugOf(org);
    await link(org, await f.patient(org), "portal");
    // auch wenn Patienten-Links genutzt werden: über das Kürzel allein nichts
    expect(await load(slug)).toBeNull();
    const legal = (await web.patientPageLegal(org))!;
    const ref = refOf(legal.links.privacy)!;
    expect(legal).toEqual({ name: "Testpraxis Fuß", links: { imprint: `/buchen/${slug}/impressum?h=${ref}`, privacy: `/buchen/${slug}/datenschutz?h=${ref}` } });
    expect(await load(slug, ref)).toMatchObject({ slug, onlineBooking: false, imprint: "", privacy: "", legalRef: ref });
    expect(await load(slug, refOf((await web.patientPageLegal(other))!.links.privacy))).toBeNull();
    expect(await load(slug, `${ref}x`)).toBeNull();
    // abgelaufener persönlicher Link: kein neuer Verweis
    expect(await web.patientPageLegal(org, false)).toBeNull();
  });

  it("Website veröffentlicht: öffentliche Seiten ohne Verweis, auch bei abgelaufenem Link", async () => {
    const org = await f.org({ settings: { website: { enabled: true } } });
    const slug = await slugOf(org);
    expect((await web.patientPageLegal(org, false))?.links).toEqual({ imprint: `/p/${slug}/impressum`, privacy: `/p/${slug}/datenschutz` });
  });

  it("Warnung bei unvollständigem Impressum auch ohne Online-Buchung, sobald Patientenseiten genutzt werden", async () => {
    const org = await f.org({ settings: { onlineBooking: { enabled: false } } });
    expect(await web.imprintWarning(org)).toBeNull();
    await link(org, await f.patient(org), "anamnesis");
    expect(await web.imprintWarning(org)).toMatchObject({ blocks: "patientPages", missing: expect.arrayContaining(["owner"]) });
  });

  it("nach beantragter Löschung: Hinweise nur noch über den Verweis, auch bei veröffentlichter Website", async () => {
    const org = await f.org({ settings: { website: { enabled: true } } });
    await link(org, await f.patient(org), "portal");
    await f.pool.query("update organizations set deletion_requested_at = now() where id = $1", [org]);
    const slug = await slugOf(org);
    const { links } = (await web.patientPageLegal(org))!;
    expect(links.privacy).toMatch(new RegExp(`^/buchen/${slug}/datenschutz\\?h=`));
    expect(await load(slug)).toBeNull();
    expect(await load(slug, refOf(links.privacy))).toMatchObject({ slug });
  });

  it("Datenschutztext nennt nur genutzte Patientenseiten – Portal mit Cookie, Anamnese, Warteliste", async () => {
    const org = await f.org({});
    const slug = await slugOf(org);
    const p = await f.patient(org);
    let t = await privacy(slug);
    for (const s of ["Patientenportal", "podo_portal", "Online-Anamnesebogen", "Warteliste"]) expect(t, s).not.toContain(s);
    await link(org, p, "portal");
    t = await privacy(slug);
    expect(t).toContain("Patientenportal");
    expect(t).toContain("podo_portal");
    expect(t).toContain("2 Stunden");
    expect(t).toContain("30 Tage");
    expect(t).toContain("Testpraxis Fuß");
    expect(t).not.toContain("Online-Anamnesebogen");
    await link(org, p, "anamnesis");
    await link(org, p, "waitlist_offer");
    t = await privacy(slug);
    expect(t).toContain("Online-Anamnesebogen");
    expect(t).toContain("Art. 9 Abs. 2 lit. h DSGVO");
    expect(t).toContain("Art. 6 Abs. 1 lit. b DSGVO und für");
    expect(t).toMatch(/IP-Adresse der Bogen abgesendet wurde \(Art\. 6 Abs\. 1 lit\. f DSGVO/);
    expect(t).toContain(">Nachrichten<");
    expect(t).toContain("Der Widerruf gilt für die Zukunft");
    expect(t).toContain("Warteliste");
    expect(t).toContain("höchstens 24 Stunden");
  });

  it("WhatsApp nur bei Nutzung und mit Garantie; E-Mail-Versand über PodoHero wird genannt", async () => {
    const org = await f.org({});
    const slug = await slugOf(org);
    await link(org, await f.patient(org), "portal");
    let t = await privacy(slug);
    expect(t).not.toContain("WhatsApp");
    expect(t).toContain("E-Mail-Anbieter der Praxis");
    await f.asOrg(org, (c) => c.query("insert into integration_connections (organization_id, provider, status) values ($1,'whatsapp','connected')", [org]));
    vi.stubEnv("INTEGRATIONS_MODE", "");
    vi.stubEnv("SMTP_URL", "smtps://u:p@mail.example:465");
    vi.stubEnv("SMTP_FROM", "noreply@example.org");
    vi.stubEnv("PATIENT_MAIL_VIA_PLATFORM", "1");
    t = await privacy(slug);
    vi.unstubAllEnvs();
    expect(t).toMatch(/WhatsApp von Meta.*Art\. 45 DSGVO.*Art\. 46 Abs\. 2 lit\. c DSGVO/);
    expect(t).toContain("E-Mails verschickt PodoHero im Auftrag der Praxis");
  });

  it("WhatsApp-Hinweis auch ohne Schnittstelle, sobald eine Einwilligung gilt; nach Widerruf nicht mehr", async () => {
    const org = await f.org({});
    const slug = await slugOf(org);
    const p = await f.patient(org);
    await link(org, p, "portal");
    await f.consent(org, await f.patient(org), "whatsapp", false);
    expect(await privacy(slug)).not.toContain("WhatsApp");
    await f.consent(org, p, "whatsapp");
    expect(await privacy(slug)).toMatch(/WhatsApp von Meta.*Art\. 46 Abs\. 2 lit\. c DSGVO/);
    // Bogen: Kästchen weiterhin nur mit eingerichteter Schnittstelle; nach außen nur ja/nein
    expect(await web.patientPagesUse(org)).toMatchObject({ whatsapp: true, whatsappConnected: false });
    await f.consent(org, p, "whatsapp", false);
    expect(await privacy(slug)).not.toContain("WhatsApp");
  });

  it("SMS-Anbieter nur genannt, wenn die Praxis einen verbunden hat; Telefonnummer statt Mobilnummer", async () => {
    const org = await f.org({ settings: { onlineBooking: { enabled: true }, imprint: { owner: "Petra Test", profession: "Podologin" } } });
    await f.pool.query("update organizations set state = 'BB', street = 'Teststraße 1', zip = '16540', city = 'Hohen Neuendorf', email = 'praxis@example.org' where id = $1", [org]);
    const slug = await slugOf(org);
    let t = await privacy(slug);
    expect(t).toContain("Online-Terminanfrage");
    expect(t).not.toContain("Mobilnummer");
    expect(t).not.toContain("SMS");
    const connect = (status: string) =>
      f.asOrg(org, (c) => c.query("insert into integration_connections (organization_id, provider, status) values ($1,'sms',$2) on conflict (organization_id, provider) do update set status = excluded.status", [org, status]));
    await connect("disconnected");
    expect(await privacy(slug)).not.toContain("SMS");
    await connect("connected");
    t = await privacy(slug);
    expect(t).toContain("Für Nachrichten per SMS nutzt die Praxis einen Anbieter mit Sitz in Deutschland.");
  });
});
