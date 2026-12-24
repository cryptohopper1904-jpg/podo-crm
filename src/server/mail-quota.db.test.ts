/**
 * Tageskontingent des Plattform-Mailservers gegen PostgreSQL: strenger, solange die Adresse der Inhaber:in unbestätigt ist;
 * Zähler überstehen einen Neustart, gelten je Praxis und Berliner Tag und sind nicht zu überholen. Erfundene Daten.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Tageskontingent Plattform-Mailserver (DB)", () => {
  const f = fixtures(TEST_DB ?? "");
  const env = { ...process.env };
  let mail: typeof import("./mail");
  let sent = 0;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    env.DATABASE_URL = TEST_DB;
    mail = await import("./mail");
  });
  beforeEach(() => {
    sent = 0;
    delete process.env.INTEGRATIONS_MODE;
    process.env.SMTP_URL = "smtps://u:p@mail.example:465";
    process.env.SMTP_FROM = "noreply@example.org";
    // Patientenmails über den Plattform-Server freigegeben (Standard: gesperrt)
    process.env.PATIENT_MAIL_VIA_PLATFORM = "1";
    mail._setTransportFactory(() => ({ sendMail: async () => ({ messageId: `<${++sent}@x>` }), verify: async () => true }));
    mail._resetMailRateLimit();
  });
  afterEach(() => {
    process.env = { ...env };
    vi.useRealTimers();
    mail._setTransportFactory(undefined);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const trialOrg = async (verified: boolean) => {
    const org = await f.org();
    await f.pool.query("update organizations set plan = 'trial', subscription_status = 'trialing' where id = $1", [org]);
    const owner = await f.user(org, "owner");
    if (!verified) await f.pool.query("update users set email_verified_at = null where id = $1", [owner]);
    return { org, owner };
  };
  const reminder = (org: string, i: number | string) =>
    mail.sendMail(org, { to: `p${i}@example.org`, subject: "Terminerinnerung", text: "Ihr Termin am 05.01.2027 um 09:30 Uhr." }, { purpose: "appointment_reminder", quota: "appointment_reminder" });
  const other = (org: string) => mail.sendMail(org, { to: "p@example.org", subject: "Hallo", text: "Text" }, { purpose: "invoice" });

  it("Erinnerungslauf: Tageslimit und Kanalwahl wirken zusammen – 20 gesendet, Rest aufgeschoben ohne Fehlversuch", async () => {
    const { org } = await trialOrg(false);
    const reminders = await import("./reminders");
    const start = new Date(Date.now() + 24 * 3600_000);
    for (let i = 0; i < 22; i++) {
      const p = await f.patient(org, { lastName: `Limit${i}`, email: `lauf${i}@example.org`, phoneMobile: "+49 170 1234567" });
      await f.consent(org, p, "email_reminders");
      // SMS erlaubt, aber nicht eingerichtet: kein Ausweichen
      await f.consent(org, p, "sms_reminders");
      const s = new Date(start.getTime() + i * 60_000);
      await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, s, new Date(s.getTime() + 30 * 60_000)]));
    }
    expect(await reminders.runRemindersForOrg({ id: org, name: "Testpraxis Fuß", phone: null, settings: { reminders: { r24: true } } }, new Date())).toMatchObject({ sent: 20, deferred: 2, failed: 0 });
    expect(sent).toBe(20);
    const rows = (await reminders.reminderLogFor(org)).map((r) => r.log);
    expect(rows.every((r) => r.channel === "email")).toBe(true);
    expect(rows.filter((r) => r.status === "deferred").map((r) => r.attempts)).toEqual([0, 0]);
  }, 20_000);

  it("unbestätigte Inhaber-Adresse: 20 Erinnerungen je Tag, Hinweis auf das Bestätigen; danach gilt das normale Limit", async () => {
    const { org, owner } = await trialOrg(false);
    // eine bestätigte Person ohne Inhaber-Rolle ändert daran nichts
    await f.user(org, "therapist");
    for (let i = 0; i < 20; i++) await reminder(org, i);
    await expect(reminder(org, "x")).rejects.toMatchObject({ code: "RELAY_LIMIT", message: expect.stringMatching(/höchstens 20 Terminerinnerungen.*Einstellungen → Sicherheit/) });
    expect(sent).toBe(20);
    await f.pool.query("update users set email_verified_at = now() where id = $1", [owner]);
    await expect(reminder(org, "x")).resolves.toMatchObject({ mock: false });
  });

  it("bestätigte Adresse: normales Limit von 100", async () => {
    const { org } = await trialOrg(true);
    for (let i = 0; i < mail.MAIL_RELAY_TRIAL_REMINDERS_PER_DAY; i++) await reminder(org, i);
    await expect(reminder(org, "x")).rejects.toMatchObject({ code: "RELAY_LIMIT", message: expect.stringMatching(/höchstens 100 Terminerinnerungen/) });
  });

  it("Zähler überstehen einen Neustart, gelten je Praxis und beginnen am nächsten Tag neu", async () => {
    const [a, b] = [await trialOrg(true), await trialOrg(true)];
    for (let i = 0; i < mail.MAIL_RELAY_TRIAL_PER_DAY; i++) await other(a.org);
    mail._resetMailRateLimit(); // wie nach einem Neustart: Arbeitsspeicher leer
    await expect(other(a.org)).rejects.toMatchObject({ code: "RELAY_LIMIT" });
    await expect(other(b.org)).resolves.toMatchObject({ mock: false });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 25 * 3600_000 });
    await expect(other(a.org)).resolves.toMatchObject({ mock: false });
  });

  it("gleichzeitige Mails überholen das Kontingent nicht", async () => {
    const { org } = await trialOrg(false);
    const r = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => reminder(org, i)));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(20);
    expect(sent).toBe(20);
  });

  const counted = async (org: string) => ((await f.asOrg(org, (c) => c.query("select coalesce(sum(sent), 0)::int n from mail_relay_counters"))).rows[0] as { n: number }).n;

  it("Grenze je Empfänger: gleichzeitig abgelehnte Erinnerungen verbrauchen weder Tages- noch Stundenkontingent", async () => {
    const { org } = await trialOrg(true);
    const same = await Promise.allSettled(Array.from({ length: 30 }, () => reminder(org, "gleich")));
    const ok = same.filter((x) => x.status === "fulfilled").length;
    expect(ok).toBe(mail.REMINDERS_PER_RECIPIENT);
    expect(await counted(org)).toBe(ok);
    // Stundengrenze: genau die übrigen Mails gehen noch
    const rest = mail.MAIL_RATE_PER_HOUR - ok;
    const more = await Promise.allSettled(Array.from({ length: Math.min(rest, 40) }, (_, i) => reminder(org, i)));
    expect(more.every((x) => x.status === "fulfilled")).toBe(true);
    expect(mail._hourlyCount(org)).toBe(ok + more.length);
  });

  it("Tageskontingent erreicht: Stundengrenze und Grenze je Empfänger werden zurückgegeben", async () => {
    const { org, owner } = await trialOrg(false);
    for (let i = 0; i < 20; i++) await reminder(org, i);
    for (let i = 0; i < mail.REMINDERS_PER_RECIPIENT + 2; i++) await expect(reminder(org, "x")).rejects.toMatchObject({ code: "RELAY_LIMIT" });
    expect(mail._hourlyCount(org)).toBe(20);
    await f.pool.query("update users set email_verified_at = now() where id = $1", [owner]);
    await expect(reminder(org, "x")).resolves.toMatchObject({ mock: false });
  });

  it("Tabelle ist je Praxis abgeschottet (RLS FORCE)", async () => {
    const t = (await f.pool.query("select relrowsecurity, relforcerowsecurity from pg_class where relname = 'mail_relay_counters'")).rows[0];
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const { org } = await trialOrg(true);
    await other(org);
    expect((await f.pool.query("select 1 from mail_relay_counters")).rowCount).toBe(0);
    expect((await f.asOrg(org, (c) => c.query("select quota, sent from mail_relay_counters"))).rows).toEqual([{ quota: "default", sent: 1 }]);
  });
});
