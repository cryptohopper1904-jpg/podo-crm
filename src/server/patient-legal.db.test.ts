/**
 * Impressum und Datenschutzhinweise auf den Patientenseiten (Portal, Anamnesebogen, Wartelisten-Angebot):
 * erreichbar auch ohne Praxis-Website und ohne Online-Buchung – aber nur für Praxen, die solche Links verschickt haben
 * (sonst ließen sich über erratene Kürzel Stammdaten beliebiger Praxen abrufen).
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

  it("ohne Website und ohne Online-Buchung: erst erreichbar, wenn die Praxis Patienten-Links nutzt", async () => {
    const org = await f.org({});
    const slug = await slugOf(org);
    expect(await load(slug)).toBeNull();
    await link(org, await f.patient(org), "portal");
    expect(await load(slug)).toMatchObject({ slug, onlineBooking: false });
    expect(await web.patientPageLegal(org)).toEqual({ name: "Testpraxis Fuß", links: { imprint: `/buchen/${slug}/impressum`, privacy: `/buchen/${slug}/datenschutz` } });
  });

  it("nach beantragter Löschung keine Links (die Seiten gibt es dann nicht mehr)", async () => {
    const org = await f.org({});
    await link(org, await f.patient(org), "portal");
    await f.pool.query("update organizations set deletion_requested_at = now() where id = $1", [org]);
    expect(await web.patientPageLegal(org)).toBeNull();
    expect(await load(await slugOf(org))).toBeNull();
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
    expect(t).toContain("IP-Adresse");
    expect(t).toContain("Warteliste");
    expect(t).toContain("höchstens 24 Stunden");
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
