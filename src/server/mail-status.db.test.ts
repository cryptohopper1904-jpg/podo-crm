/** Hinweis „E-Mail-Erinnerungen gehen nicht raus“ und Protokolltext bei gesperrtem Plattform-Server (erfundene Daten). */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { AuthContext } from "@/lib/auth/session";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Patientenmails über den Plattform-Server gesperrt (DB)", () => {
  const f = fixtures(TEST_DB!);
  let status: typeof import("./mail-status");
  let reminders: typeof import("./reminders");
  const auth = (id: string, can = true) => ({ organization: { id }, can: () => can }) as unknown as AuthContext;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    status = await import("./mail-status");
    reminders = await import("./reminders");
  });
  beforeEach(() => {
    vi.stubEnv("INTEGRATIONS_MODE", "");
    vi.stubEnv("SMTP_URL", "smtps://u:p@mail.example:465");
    vi.stubEnv("SMTP_FROM", "noreply@example.org");
    vi.stubEnv("PATIENT_MAIL_VIA_PLATFORM", "");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("Hinweis nur bei eingeschalteten Erinnerungen, fehlendem E-Mail-Konto und passendem Recht", async () => {
    const on = await f.org({ settings: { reminders: { r24: true } } });
    const off = await f.org({ settings: { reminders: { r24: false, recall: false, braceCheck: false } } });
    expect(await status.remindersWithoutMail(auth(on))).toBe(true);
    expect(await status.remindersWithoutMail(auth(on, false))).toBe(false);
    expect(await status.remindersWithoutMail(auth(off))).toBe(false);
    vi.stubEnv("PATIENT_MAIL_VIA_PLATFORM", "1");
    expect(await status.remindersWithoutMail(auth(on))).toBe(false);
  });

  it("E-Mail-Schnittstelle im Testmodus: Hinweis wie ohne E-Mail-Konto, außer die ganze Installation ist im Testmodus", async () => {
    const org = await f.org({ settings: { reminders: { r24: true } } });
    await f.asOrg(org, (c) => c.query("insert into integration_connections (organization_id, provider, status) values ($1,'email_imap','mock')", [org]));
    vi.stubEnv("PATIENT_MAIL_VIA_PLATFORM", "1");
    expect(await status.remindersWithoutMail(auth(org))).toBe(true);
    vi.stubEnv("INTEGRATIONS_MODE", "mock");
    expect(await status.remindersWithoutMail(auth(org))).toBe(false);
  });

  it("Erinnerungslauf: nichts versendet, Protokoll nennt den nächsten Schritt", async () => {
    const org = await f.org({ settings: { reminders: { r24: true } } });
    const p = await f.patient(org, { email: "erika@example.org" });
    await f.consent(org, p, "email_reminders");
    const start = new Date(Date.now() + 24 * 3600_000);
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, new Date(start.getTime() + 30 * 60_000)]));
    const r = await reminders.runRemindersForOrg({ id: org, name: "Testpraxis Fuß", phone: "030 1234567", settings: { reminders: { r24: true } } }, new Date());
    expect(r).toMatchObject({ sent: 0, failed: 0, deferred: 1 });
    const [row] = await reminders.reminderLogFor(org);
    expect(row.log).toMatchObject({ status: "deferred", attempts: 0, detail: expect.stringMatching(/eigenes E-Mail-Konto.*bis 3 Stunden vor dem Termin/) });
  });

  it("E-Mail gesperrt, SMS eingerichtet und erlaubt: Erinnerung geht per SMS", async () => {
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const p = await f.patient(org, { email: "erika@example.org", phoneMobile: "+49 170 1234567" });
    await f.consent(org, p, "email_reminders");
    await f.consent(org, p, "sms_reminders");
    const start = new Date(Date.now() + 24 * 3600_000);
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, new Date(start.getTime() + 30 * 60_000)]));
    const via: string[] = [];
    const getPort = async (_: string, provider: string) => ({ kind: "mock", send: async (m: { to: string }) => (via.push(`${provider}/${m.to}`), { externalId: "x" }) }) as never;
    await reminders.runRemindersForOrg({ id: org, name: "Testpraxis Fuß", phone: null, settings }, new Date(), { getPort, available: new Set(["sms"]) });
    expect(via).toEqual(["sms/+49 170 1234567"]);
  });

  it("SMS nur im Testmodus: kein Ausweichweg – Erinnerung wird aufgeschoben statt als „gesendet“ zu gelten", async () => {
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const p = await f.patient(org, { email: "erika@example.org", phoneMobile: "+49 170 1234567" });
    await f.consent(org, p, "email_reminders");
    await f.consent(org, p, "sms_reminders");
    await f.asOrg(org, (c) => c.query("insert into integration_connections (organization_id, provider, status) values ($1,'sms','mock')", [org]));
    const start = new Date(Date.now() + 24 * 3600_000);
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, new Date(start.getTime() + 30 * 60_000)]));
    const o = { id: org, name: "Testpraxis Fuß", phone: null, settings };
    expect(await reminders.runRemindersForOrg(o, new Date())).toMatchObject({ sent: 0, failed: 0, deferred: 1 });
    // ganze Installation im Testmodus: wie bisher über den Testversand
    const { availableChannels } = await import("./message-channels");
    expect([...(await availableChannels(org))]).toEqual([]);
    vi.stubEnv("INTEGRATIONS_MODE", "mock");
    expect([...(await availableChannels(org))].sort()).toEqual(["email", "sms", "whatsapp"]);
  });

  it("Hinweis auch, wenn nur die Warteliste genutzt wird", async () => {
    const org = await f.org({ settings: { reminders: { r24: false, recall: false, braceCheck: false } } });
    const p = await f.patient(org, { email: "erika@example.org" });
    const add = (wanted: boolean) => f.asOrg(org, (c) => c.query("insert into waitlist (organization_id, patient_id, notify_wanted) values ($1,$2,$3) returning id", [org, p, wanted]));
    const id = (await add(true)).rows[0].id;
    expect(await status.remindersWithoutMail(auth(org))).toBe(true);
    await f.asOrg(org, (c) => c.query("update waitlist set resolved_at = now() where id = $1", [id]));
    await add(false);
    expect(await status.remindersWithoutMail(auth(org))).toBe(false);
  });
});
