/** Erinnerungs-Runner gegen PostgreSQL: Dedupe über reminder_log, Einwilligung, Fehlerprotokoll (erfundene Daten). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { MessagingPort, OutboundMessage } from "@/integrations/types";
import { berlinDateIso, dateDe } from "@/lib/format";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Erinnerungen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let mod: typeof import("./reminders");
  const sent: OutboundMessage[] = [];
  const port = (fail = false): MessagingPort => ({
    provider: "sms",
    isMock: true,
    async send(m) {
      if (fail) throw new Error("Gateway nicht erreichbar");
      sent.push(m);
      return { externalId: `x${sent.length}` };
    },
    parseInbound: () => [],
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    mod = await import("./reminders");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("versendet je Termin genau einmal (Dedupe) und nur mit Einwilligung", async () => {
    const org = await f.org({ settings: { reminders: { r24: true } } });
    const withConsent = await f.patient(org, { phoneMobile: "+49 170 1111111" });
    const without = await f.patient(org, { lastName: "Ohne", phoneMobile: "+49 170 2222222" });
    await f.consent(org, withConsent, "sms_reminders");
    await f.consent(org, without, "marketing");
    const start = new Date(Date.now() + 24 * 3600_000);
    const end = new Date(start.getTime() + 30 * 60_000);
    await f.asOrg(org, async (c) => {
      for (const p of [withConsent, without]) {
        await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, end]);
      }
    });
    const o = { id: org, name: "Testpraxis Fuß", phone: "030 1234567", settings: { reminders: { r24: true } } };
    const first = await mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() });
    expect(first).toMatchObject({ planned: 1, sent: 1, failed: 0, skipped: 1 });
    expect(sent.at(-1)?.body).toMatch(/^Erinnerung: Ihr Termin bei Testpraxis Fuß am /);

    // zweiter Lauf (z. B. 15 Minuten später, oder parallel) → nichts doppelt
    const [a, b] = await Promise.all([
      mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() }),
      mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() }),
    ]);
    expect(a.sent + b.sent).toBe(0);
    expect(a.duplicates + b.duplicates).toBe(2);

    const log = await mod.reminderLogFor(org);
    expect(log).toHaveLength(1);
    expect(log[0].log).toMatchObject({ kind: "reminder_24h", status: "sent", channel: "sms" });
  });

  const backdate = (org: string, minutes: number) =>
    f.asOrg(org, (c) => c.query("update reminder_log set at = at - make_interval(mins => $2) where organization_id = $1", [org, minutes]));

  it("fehlgeschlagene Erinnerung: nach Wartezeit erneut, höchstens 3 Versuche (L-3)", async () => {
    const org = await f.org();
    const p = await f.patient(org, { phoneMobile: "+49 170 3333333" });
    const planned = [{ kind: "recall" as const, dedupeKey: `recall:${p}:2026-11`, patientId: p, appointmentId: null, channel: "sms" as const, to: "+49 170 3333333", subject: "s", body: "b" }];
    const r1 = await mod.sendPlannedReminders(org, planned, { getPort: async () => port(true) });
    expect(r1).toMatchObject({ sent: 0, failed: 1 });
    let log = await mod.reminderLogFor(org);
    expect(log[0].log).toMatchObject({ status: "failed", detail: "Error", attempts: 1 }); // describeError gibt bewusst keine Upstream-Texte weiter
    // sofort danach (z. B. paralleler Lauf): noch kein neuer Versuch
    expect(await mod.sendPlannedReminders(org, planned, { getPort: async () => port() })).toMatchObject({ sent: 0, duplicates: 1 });
    // nächster Lauf (15 Minuten später): zweiter Versuch, wieder Fehler; dritter Versuch gelingt
    await backdate(org, 15);
    expect(await mod.sendPlannedReminders(org, planned, { getPort: async () => port(true) })).toMatchObject({ sent: 0, failed: 1 });
    log = await mod.reminderLogFor(org);
    expect(log).toHaveLength(1);
    expect(log[0].log).toMatchObject({ status: "failed", attempts: 2 });
    expect(log[0].log.detail).toMatch(/Versuch 2 von 3/);
    await backdate(org, 15);
    expect(await mod.sendPlannedReminders(org, planned, { getPort: async () => port() })).toMatchObject({ sent: 1, failed: 0 });
    log = await mod.reminderLogFor(org);
    expect(log[0].log).toMatchObject({ status: "sent", attempts: 3 });
    // gesendet bleibt gesendet
    await backdate(org, 600);
    expect(await mod.sendPlannedReminders(org, planned, { getPort: async () => port() })).toMatchObject({ sent: 0, duplicates: 1 });
  });

  it("Tageslimit des Plattform-Mailservers: Erinnerung bleibt sichtbar, wird ohne Fehlversuch erneut versucht – bis 3 Stunden vor dem Termin", async () => {
    const { MailRelayLimitError, MailRecipientLimitError } = await import("./mail");
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const now = new Date();
    const start = new Date(now.getTime() + 24 * 3600_000);
    for (const n of [1, 2]) {
      const p = await f.patient(org, { lastName: `Limit${n}`, email: `limit${n}@example.org` });
      await f.consent(org, p, "email_reminders");
      const s = new Date(start.getTime() + n * 60_000);
      await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, s, new Date(s.getTime() + 30 * 60_000)]));
    }
    const o = { id: org, name: "Testpraxis Fuß", phone: "030 1234567", settings };
    let tries = 0;
    let quotas: string[] = [];
    const run = (at: Date, error?: () => Error) =>
      mod.runRemindersForOrg(o, at, {
        getPort: async (_o, _p, quota) => {
          quotas.push(quota);
          return { ...port(), provider: "email_imap", send: async (m) => {
            tries++;
            if (error) throw error();
            return port().send(m);
          } };
        },
      });
    const limit = () => new MailRelayLimitError("appointment_reminder");
    // mehr Läufe als erlaubte Versuche: kein Versuch wird verbraucht, je Lauf nur eine Anfrage an den Mailversand
    for (let i = 0; i < 5; i++) {
      expect(await run(now, limit)).toMatchObject({ sent: 0, failed: 0, deferred: 2 });
      await backdate(org, 15);
    }
    expect(tries).toBe(5);
    expect(new Set(quotas)).toEqual(new Set(["appointment_reminder"]));
    let rows = await mod.reminderLogFor(org);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.log).toMatchObject({ status: "deferred", attempts: 0, detail: expect.stringMatching(/Terminerinnerungen je Tag.*automatisch erneut/) });
    const { REMINDER_STATUS_LABEL } = await import("@/lib/reminders");
    expect(REMINDER_STATUS_LABEL.deferred).toBe("nicht versendet – aufgeschoben");
    // 10 Stunden vor dem Termin (außerhalb des normalen Fensters): Limit wieder frei → versendet, Text ohne abgelaufene Absagefrist
    expect(await run(new Date(start.getTime() - 10 * 3600_000))).toMatchObject({ sent: 2 });
    expect(sent.at(-1)?.body).not.toMatch(/24 h/);
    rows = await mod.reminderLogFor(org);
    for (const r of rows) expect(r.log).toMatchObject({ status: "sent", attempts: 1 });
    // Grenze je Empfänger betrifft nur diese Person; echte Fehler zählen weiterhin als Versuch
    await f.asOrg(org, (c) => c.query("delete from reminder_log where organization_id = $1", [org]));
    tries = 0;
    quotas = [];
    expect(await run(now, () => new MailRecipientLimitError())).toMatchObject({ deferred: 2 });
    expect(tries).toBe(2);
    await backdate(org, 15);
    // zu kurz vor dem Termin: kein Versand mehr, der Eintrag bleibt als „nicht versendet“ stehen
    expect(await run(new Date(start.getTime() - 2 * 3600_000))).toMatchObject({ planned: 0, sent: 0 });
    expect((await mod.reminderLogFor(org)).map((r) => r.log.status)).toEqual(["deferred", "deferred"]);
  });

  it("außerhalb des normalen Fensters wird nur nachgeholt, was am Tageslimit hängen blieb", async () => {
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const p = await f.patient(org, { phoneMobile: "+49 170 3333399" });
    await f.consent(org, p, "sms_reminders");
    const start = new Date(Date.now() + 10 * 3600_000);
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, new Date(start.getTime() + 30 * 60_000)]));
    expect(await mod.runRemindersForOrg({ id: org, name: "Testpraxis Fuß", phone: null, settings }, new Date(), { getPort: async () => port() })).toMatchObject({ planned: 0, sent: 0 });
  });

  it("zurückgestellte Erinnerung scheitert später an einem anderen Fehler: weitere Versuche bis 3 Stunden vor dem Termin, nie doppelt, „unklar“ nie", async () => {
    const { MailRelayLimitError } = await import("./mail");
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const p = await f.patient(org, { email: "spaet@example.org" });
    await f.consent(org, p, "email_reminders");
    const now = new Date();
    const start = new Date(now.getTime() + 24 * 3600_000);
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, new Date(start.getTime() + 30 * 60_000)]));
    const o = { id: org, name: "Testpraxis Fuß", phone: null, settings };
    let tries = 0;
    const run = (hoursBefore: number, error?: Error) =>
      mod.runRemindersForOrg(o, new Date(start.getTime() - hoursBefore * 3600_000), {
        getPort: async () => ({ ...port(), provider: "email_imap", send: async (m) => {
          tries++;
          if (error) throw error;
          return port().send(m);
        } }),
      });
    const row = async () => (await mod.reminderLogFor(org))[0].log;
    const set = (sql: string) => f.asOrg(org, (c) => c.query(`update reminder_log set ${sql} where organization_id = $1`, [org]));
    expect(await run(24, new MailRelayLimitError("appointment_reminder"))).toMatchObject({ deferred: 1 });
    await backdate(org, 15);
    expect(await run(10, new Error("Anmeldung abgelehnt"))).toMatchObject({ failed: 1 });
    expect(await row()).toMatchObject({ status: "failed", attempts: 1 });
    // Wartezeit gilt weiter; danach neuer Versuch, genau eine Nachricht
    expect(await run(10)).toMatchObject({ sent: 0, duplicates: 1 });
    await backdate(org, 15);
    expect(await run(2)).toMatchObject({ planned: 0, sent: 0 });
    expect(await run(9)).toMatchObject({ sent: 1 });
    expect(await row()).toMatchObject({ status: "sent", attempts: 2 });
    await backdate(org, 60);
    expect(await run(8)).toMatchObject({ planned: 0, sent: 0 });
    // Ausgang unklar bzw. Versuche aufgebraucht: kein weiterer Versuch
    const before = tries;
    await set("status = 'unclear', attempts = 1");
    expect(await run(8)).toMatchObject({ planned: 0, sent: 0 });
    await set("status = 'failed', attempts = 3");
    expect(await run(8)).toMatchObject({ planned: 0, sent: 0 });
    expect(tries).toBe(before);
    // Absturz zwischen Reservierung und Übergabe: „in Versand“ wird erst nach 30 Minuten übernommen
    await set("status = 'pending', attempts = 1, at = now() - interval '20 minutes'");
    expect(await run(8)).toMatchObject({ sent: 0 });
    await backdate(org, 20);
    expect(await run(8)).toMatchObject({ sent: 1 });
  });

  it("nach drei Fehlversuchen ist Schluss; hängengebliebenes „in Versand“ wird nach 30 Minuten übernommen (L-3)", async () => {
    const org = await f.org();
    const p = await f.patient(org, { phoneMobile: "+49 170 3333334" });
    const planned = [{ kind: "recall" as const, dedupeKey: `recall:${p}:2026-11`, patientId: p, appointmentId: null, channel: "sms" as const, to: "+49 170 3333334", subject: "s", body: "b" }];
    for (let i = 0; i < 3; i++) {
      expect(await mod.sendPlannedReminders(org, planned, { getPort: async () => port(true) })).toMatchObject({ failed: 1 });
      await backdate(org, 15);
    }
    expect(await mod.sendPlannedReminders(org, planned, { getPort: async () => port() })).toMatchObject({ sent: 0, duplicates: 1 });
    expect((await mod.reminderLogFor(org))[0].log).toMatchObject({ status: "failed", attempts: 3 });

    // Absturz zwischen Reservierung und Versand: Zeile bleibt „pending“
    const q = await f.patient(org, { lastName: "Zwei", phoneMobile: "+49 170 3333335" });
    const stuck = [{ ...planned[0], dedupeKey: `recall:${q}:2026-11`, patientId: q }];
    expect(await mod.claimReminder(org, stuck[0])).not.toBeNull();
    await backdate(org, 20);
    expect(await mod.sendPlannedReminders(org, stuck, { getPort: async () => port() })).toMatchObject({ sent: 0, duplicates: 1 });
    await backdate(org, 20);
    expect(await mod.sendPlannedReminders(org, stuck, { getPort: async () => port() })).toMatchObject({ sent: 1 });
  });

  it("verschobener Termin bekommt eine neue 24-h-Erinnerung; gleiche Erinnerung am selben Tag nicht doppelt (L-4)", async () => {
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const p = await f.patient(org, { phoneMobile: "+49 170 4444444" });
    await f.consent(org, p, "sms_reminders");
    const now = new Date();
    const start = new Date(now.getTime() + 24 * 3600_000);
    const id = await f.asOrg(org, async (c) => (await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned') returning id", [org, p, start, new Date(start.getTime() + 30 * 60_000)])).rows[0].id as string);
    const o = { id: org, name: "Testpraxis Fuß", phone: null, settings };
    const run = (at: Date) => mod.runRemindersForOrg(o, at, { getPort: async () => port() });
    expect(await run(now)).toMatchObject({ sent: 1 });
    // nur die Uhrzeit ändert sich (15 Minuten später, gleicher Tag aus Sicht der Erinnerung) → nichts doppelt
    const sameDay = new Date(start.getTime() + (berlinDateIso(new Date(start.getTime() + 15 * 60_000)) === berlinDateIso(start) ? 15 : -15) * 60_000);
    await f.asOrg(org, (c) => c.query("update appointments set starts_at = $2, ends_at = $3 where id = $1", [id, sameDay, new Date(sameDay.getTime() + 30 * 60_000)]));
    expect(await run(now)).toMatchObject({ sent: 0, duplicates: 1 });
    // zwei Tage weiter verschoben → am Vortag des neuen Termins kommt eine neue Erinnerung mit der neuen Zeit
    const moved = new Date(start.getTime() + 48 * 3600_000);
    await f.asOrg(org, (c) => c.query("update appointments set starts_at = $2, ends_at = $3 where id = $1", [id, moved, new Date(moved.getTime() + 30 * 60_000)]));
    expect(await run(now)).toMatchObject({ planned: 0 });
    const before = sent.length;
    expect(await run(new Date(now.getTime() + 48 * 3600_000))).toMatchObject({ sent: 1 });
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)?.body).toContain(dateDe(moved));
    expect((await mod.reminderLogFor(org)).filter((l) => l.log.kind === "reminder_24h")).toHaveLength(2);
  });

  it("umgeordneter Termin: die neue Person bekommt eine eigene Erinnerung, niemand eine doppelte", async () => {
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const a = await f.patient(org, { phoneMobile: "+49 170 4444446" });
    const b = await f.patient(org, { phoneMobile: "+49 170 4444447" });
    await f.consent(org, a, "sms_reminders");
    await f.consent(org, b, "sms_reminders");
    const start = new Date(Date.now() + 24 * 3600_000);
    const id = await f.asOrg(org, async (c) => (await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned') returning id", [org, a, start, new Date(start.getTime() + 30 * 60_000)])).rows[0].id as string);
    const o = { id: org, name: "Testpraxis Fuß", phone: null, settings };
    const run = () => mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() });
    const assign = (p: string) => f.asOrg(org, (c) => c.query("update appointments set patient_id = $2 where id = $1", [id, p]));
    expect(await run()).toMatchObject({ sent: 1 });
    // Schlüssel ohne Umordnen unverändert (bereits Versandtes vor dem Update zählt weiter)
    expect((await mod.reminderLogFor(org))[0].log.dedupeKey).toBe(`r24:${id}:${berlinDateIso(start)}`);
    await assign(b);
    expect(await run()).toMatchObject({ sent: 1 });
    expect(sent.at(-1)?.to).toBe("+49 170 4444447");
    expect(await run()).toMatchObject({ sent: 0, duplicates: 1 });
    // zurück zur ersten Person: sie hat ihre Erinnerung schon
    await assign(a);
    expect(await run()).toMatchObject({ sent: 0, duplicates: 1 });
  });

  it("Übergang: Erinnerung mit altem Schlüssel (ohne Tag) aus den letzten Stunden zählt weiter als gesendet (L-4)", async () => {
    const settings = { reminders: { r24: true } };
    const org = await f.org({ settings });
    const p = await f.patient(org, { phoneMobile: "+49 170 4444445" });
    await f.consent(org, p, "sms_reminders");
    const start = new Date(Date.now() + 24 * 3600_000);
    const id = await f.asOrg(org, async (c) => (await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned') returning id", [org, p, start, new Date(start.getTime() + 30 * 60_000)])).rows[0].id as string);
    await f.asOrg(org, (c) => c.query("insert into reminder_log (organization_id, patient_id, appointment_id, kind, channel, status, dedupe_key) values ($1,$2,$3,'reminder_24h','sms','sent',$4)", [org, p, id, `r24:${id}`]));
    const o = { id: org, name: "Testpraxis Fuß", phone: null, settings };
    expect(await mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() })).toMatchObject({ sent: 0, duplicates: 1 });
  });

  it("Nur-Lesen-Modus und Löschantrag: keine Erinnerung, keine Rückholung (L-2)", async () => {
    const settings = { reminders: { r24: true, recall: true } };
    const mk = async (sql: string) => {
      const org = await f.org({ settings });
      await f.pool.query(`update organizations set ${sql} where id = $1`, [org]);
      const p = await f.patient(org, { phoneMobile: "+49 170 5555555" });
      await f.consent(org, p, "sms_reminders");
      const start = new Date(Date.now() + 24 * 3600_000);
      const old = new Date(Date.now() - 70 * 86400_000);
      const q = await f.patient(org, { lastName: "Rückhol", phoneMobile: "+49 170 5555556" });
      await f.consent(org, q, "sms_reminders");
      await f.consent(org, q, "recall_notices");
      await f.asOrg(org, async (c) => {
        await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, new Date(start.getTime() + 30 * 60_000)]);
        await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'done')", [org, q, old, new Date(old.getTime() + 30 * 60_000)]);
      });
      return { id: org, name: "Testpraxis Fuß", phone: null, settings };
    };
    const before = sent.length;
    // Gegenprobe: aktive Praxis versendet beides
    expect(await mod.runRemindersForOrg(await mk("plan = 'starter', subscription_status = 'active'"), new Date(), { getPort: async () => port() })).toMatchObject({ sent: 2 });
    expect(sent.length).toBe(before + 2);
    for (const state of [
      "deletion_requested_at = now()",
      "plan = 'trial', subscription_status = 'trialing', trial_ends_at = now() - interval '1 day'",
      "plan = 'starter', subscription_status = 'canceled', current_period_end = now() - interval '20 days'",
    ]) {
      const o = await mk(state);
      const r = await mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() });
      expect(r).toMatchObject({ planned: 0, sent: 0, blocked: "org" });
      expect(await mod.reminderLogFor(o.id)).toHaveLength(0);
    }
    expect(sent.length).toBe(before + 2);
  });

  it("Rückholung: dokumentierte Behandlung ohne Kalendertermin zählt als letzter Besuch (L-8)", async () => {
    const settings = { reminders: { recall: true } };
    const org = await f.org({ settings });
    const user = await f.user(org);
    const o = { id: org, name: "Testpraxis Fuß", phone: null, settings };
    const mk = async (lastName: string, phone: string) => {
      const p = await f.patient(org, { lastName, phoneMobile: phone });
      await f.consent(org, p, "sms_reminders");
      await f.consent(org, p, "recall_notices");
      return p;
    };
    const rec = (p: string, daysAgo: number) =>
      f.asOrg(org, (c) => c.query("insert into treatment_records (organization_id, patient_id, author_id, treated_at, hash) values ($1,$2,$3,$4,md5(random()::text))", [org, p, user, new Date(Date.now() - daysAgo * 86400_000)]));
    const done = (p: string, daysAgo: number) => {
      const s = new Date(Date.now() - daysAgo * 86400_000);
      return f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'done')", [org, p, s, new Date(s.getTime() + 30 * 60_000)]));
    };
    // A: letzter Termin vor 10 Wochen, Behandlung ohne Termin vor 1 Woche → keine Rückholung
    const a = await mk("Kürzlich", "+49 170 6666661");
    await done(a, 70);
    await rec(a, 7);
    // B: nie ein Kalendertermin, nur Doku vor 10 Wochen → Rückholung
    const b = await mk("NurDoku", "+49 170 6666662");
    await rec(b, 70);
    // C: Termin vor 10 Wochen, ältere Doku → Rückholung (spätestes Datum zählt)
    const c = await mk("Termin", "+49 170 6666663");
    await done(c, 70);
    await rec(c, 100);
    const r = await mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() });
    expect(r).toMatchObject({ sent: 2 });
    const log = await mod.reminderLogFor(org);
    expect(log.map((l) => l.log.patientId).sort()).toEqual([b, c].sort());
  });

  const recallTo = (p: string, phone: string, patch: Record<string, unknown> = {}) => ({ kind: "recall" as const, dedupeKey: `recall:${p}:2026-12`, patientId: p, appointmentId: null, channel: "sms" as const, to: phone, subject: "s", body: "b", ...patch });

  it("Speichern im Verlauf scheitert nach dem Versand: gilt als gesendet, kein zweiter Versand, der Lauf geht weiter", async () => {
    const org = await f.org();
    const a = await f.patient(org, { phoneMobile: "+49 170 7777771" });
    const b = await f.patient(org, { lastName: "Zwei", phoneMobile: "+49 170 7777772" });
    // NUL-Zeichen im Betreff: PostgreSQL lehnt den Eintrag in messages ab
    const list = [recallTo(a, "a@example.org", { channel: "email", subject: "Betreff\u0000" }), recallTo(b, "+49 170 7777772")];
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = sent.length;
    expect(await mod.sendPlannedReminders(org, list, { getPort: async () => port() })).toMatchObject({ sent: 2, failed: 0 });
    // protokolliert ohne personenbezogene Daten
    expect(err).toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toMatch(/example\.org|Betreff|7777771/);
    err.mockRestore();
    expect((await mod.reminderLogFor(org)).map((l) => l.log.status)).toEqual(["sent", "sent"]);
    await backdate(org, 600);
    expect(await mod.sendPlannedReminders(org, list, { getPort: async () => port() })).toMatchObject({ sent: 0, duplicates: 2 });
    expect(sent.length).toBe(before + 2);
  });

  it("Status „gesendet“ lässt sich nicht speichern: kein zweiter Versand nach 30 Minuten, die übrigen Personen werden bedient", async () => {
    const org = await f.org();
    const a = await f.patient(org, { phoneMobile: "+49 170 7777773" });
    const b = await f.patient(org, { lastName: "Zwei", phoneMobile: "+49 170 7777774" });
    const list = [recallTo(a, "+49 170 7777773"), recallTo(b, "+49 170 7777774")];
    let n = 0;
    // NUL-Zeichen in der Kennung des Anbieters: weder reminder_log noch messages lassen sich schreiben
    const broken: MessagingPort = { ...port(), isMock: false, send: async () => ({ externalId: n++ === 0 ? "x\u0000" : `ok${n}` }) };
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await mod.sendPlannedReminders(org, list, { getPort: async () => broken })).toMatchObject({ sent: 2 });
    err.mockRestore();
    expect(n).toBe(2);
    const status = async (p: string) => (await mod.reminderLogFor(org)).find((l) => l.log.patientId === p)!.log.status;
    expect(await status(b)).toBe("sent");
    expect(await status(a)).toBe("unclear");
    await backdate(org, 600);
    expect(await mod.sendPlannedReminders(org, list, { getPort: async () => broken })).toMatchObject({ sent: 0, duplicates: 2 });
    expect(n).toBe(2);
  });

  it("unklarer Ausgang (Zeitüberschreitung nach der Übergabe) wird nicht wiederholt", async () => {
    const org = await f.org();
    const p = await f.patient(org, { phoneMobile: "+49 170 7777775" });
    const list = [recallTo(p, "+49 170 7777775")];
    const timeout: MessagingPort = { ...port(), send: async () => Promise.reject(new DOMException("The operation timed out", "TimeoutError")) };
    expect(await mod.sendPlannedReminders(org, list, { getPort: async () => timeout })).toMatchObject({ sent: 0, failed: 0, unclear: 1 });
    const [l] = await mod.reminderLogFor(org);
    expect(l.log).toMatchObject({ status: "unclear", attempts: 1 });
    expect(l.log.detail).toMatch(/nicht wiederholt/);
    await backdate(org, 600);
    expect(await mod.sendPlannedReminders(org, list, { getPort: async () => port() })).toMatchObject({ sent: 0, duplicates: 1 });
  });

  it("Rückholung nur mit eigener Einwilligung; Übersicht zeigt, wem sie fehlt (alte Einwilligungen werden nicht umgedeutet)", async () => {
    const settings = { reminders: { recall: true } };
    const org = await f.org({ settings });
    const user = await f.user(org);
    const o = { id: org, name: "Testpraxis Fuß", phone: null, settings };
    const mk = async (lastName: string, consents: [string, boolean?][], phone: string | null = "+49 170 8888881", daysAgo = 70) => {
      const p = await f.patient(org, { lastName, phoneMobile: phone });
      for (const [type, granted] of consents) await f.consent(org, p, type, granted ?? true);
      const s = new Date(Date.now() - daysAgo * 86400_000);
      await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'done')", [org, p, s, new Date(s.getTime() + 30 * 60_000)]));
      return p;
    };
    const ok = await mk("Beides", [["sms_reminders"], ["recall_notices"]]);
    const old = await mk("Alt", [["sms_reminders"]]);
    const revoked = await mk("Widerrufen", [["sms_reminders"], ["recall_notices", true], ["recall_notices", false]]);
    const noWay = await mk("OhneWeg", [["recall_notices"]]);
    const none = await mk("Nichts", []);
    await mk("Neulich", [], null, 7); // nicht überfällig
    const wish = await mk("Wunsch", []); // möchte keine Erinnerungen → nicht nachfragen
    await f.asOrg(org, (c) => c.query("update patients set extra = '{\"no_reminders\": true}'::jsonb where id = $1", [wish]));

    const { can } = await import("@/lib/auth/permissions");
    const auth = { user: { id: user }, organization: { id: org }, role: "owner", can: (x: Parameters<typeof can>[1]) => can("owner", x), readOnly: false } as unknown as Parameters<typeof mod.recallGaps>[0];
    const gaps = await mod.recallGaps(auth);
    // ausdrückliches Nein: nur gezählt, nicht zum Nachfragen gelistet
    expect(gaps).toMatchObject({ total: 3, declined: 1 });
    expect(gaps.rows.map((r) => r.patientId)).not.toContain(revoked);
    expect(Object.fromEntries(gaps.rows.map((r) => [r.patientId, r.reason]))).toEqual({ [old]: "consent", [none]: "consent", [noWay]: "channel" });

    const before = sent.length;
    expect(await mod.runRemindersForOrg(o, new Date(), { getPort: async () => port() })).toMatchObject({ sent: 1 });
    expect(sent.length).toBe(before + 1);
    expect((await mod.reminderLogFor(org)).map((l) => l.log.patientId)).toEqual([ok]);
  });

  it("Rückholungen am Stundenlimit: kein Fehlversuch, der nächste Lauf holt sie nach", async () => {
    const { MailRateLimitError } = await import("./mail");
    const org = await f.org();
    const list = [];
    for (const n of [1, 2, 3]) {
      const p = await f.patient(org, { lastName: `Stunde${n}`, email: `stunde${n}@example.org` });
      list.push({ ...recallTo(p, `stunde${n}@example.org`), channel: "email" as const });
    }
    let tries = 0;
    const full: MessagingPort = { ...port(), provider: "email_imap", send: async () => (tries++, Promise.reject(new MailRateLimitError())) };
    for (let i = 0; i < 5; i++) {
      expect(await mod.sendPlannedReminders(org, list, { getPort: async () => full })).toMatchObject({ sent: 0, failed: 0, deferred: 3 });
      await backdate(org, 15);
    }
    // je Lauf nur eine Anfrage an den Mailversand
    expect(tries).toBe(5);
    for (const r of await mod.reminderLogFor(org)) expect(r.log).toMatchObject({ status: "deferred", attempts: 0, detail: expect.stringMatching(/letzten Stunde.*automatisch erneut versucht/) });
    expect(await mod.sendPlannedReminders(org, list, { getPort: async () => port() })).toMatchObject({ sent: 3 });
  });

  it("Übersicht auch, wenn nur die Spangen-Erinnerung an ist", async () => {
    const org = await f.org({ settings: { reminders: { braceCheck: true } } });
    const user = await f.user(org);
    const { can } = await import("@/lib/auth/permissions");
    const auth = { user: { id: user }, organization: { id: org }, role: "owner", can: (x: Parameters<typeof can>[1]) => can("owner", x), readOnly: false } as unknown as Parameters<typeof mod.recallGaps>[0];
    const brace = async (lastName: string, days: number) => {
      const p = await f.patient(org, { lastName, phoneMobile: "+49 170 8888882" });
      await f.consent(org, p, "sms_reminders");
      await f.asOrg(org, (c) => c.query("insert into brace_episodes (organization_id, patient_id, side, toe, started_at) values ($1,$2,'left',1, current_date - $3::int)", [org, p, days]));
      return p;
    };
    const due = await brace("Spange", 40);
    await brace("Frisch", 5);
    expect((await mod.recallGaps(auth)).rows.map((r) => [r.patientId, r.reason])).toEqual([[due, "consent"]]);
  });

  it("Altbestand: möglicher stiller Widerruf wird nur angezeigt, archivierte und geklärte Personen nicht", async () => {
    const org = await f.org({});
    const user = await f.user(org);
    const { can } = await import("@/lib/auth/permissions");
    const authFor = (role: "owner" | "reception") => ({ user: { id: user }, organization: { id: org }, role, can: (x: Parameters<typeof can>[1]) => can(role, x), readOnly: false }) as unknown as Parameters<typeof mod.recallGaps>[0];
    const add = (p: string, granted: boolean, via: string, day: number) =>
      f.asOrg(org, (c) => c.query("insert into consents (organization_id, patient_id, type, granted, via, recorded_at) values ($1,$2,'sms_reminders',$3,$4, now() - make_interval(days => $5))", [org, p, granted, via, 100 - day]));
    const mk = async (rows: [boolean, string][], archived = false) => {
      const p = await f.patient(org);
      for (const [i, [g, via]] of rows.entries()) await add(p, g, via, i);
      if (archived) await f.asOrg(org, (c) => c.query("update patients set archived_at = now() where id = $1", [p]));
      return p;
    };
    const silent = await mk([[true, "praxis"], [false, "online-anamnese"]]);
    await mk([[true, "praxis"], [false, "praxis"]]);
    await mk([[true, "praxis"], [false, "online-anamnese"], [true, "praxis"]]);
    await mk([[true, "praxis"], [false, "online-anamnese"]], true);
    const count = async () => (await f.asOrg(org, (c) => c.query("select count(*)::int as n from consents where organization_id = $1", [org]))).rows[0].n;
    const before = await count();
    const r = await mod.possibleSilentWithdrawals(authFor("owner"));
    expect(r).toMatchObject({ total: 1, rows: [{ patientId: silent }] });
    expect(r.rows[0].labels).toHaveLength(1);
    expect(await count()).toBe(before);
    await expect(mod.possibleSilentWithdrawals(authFor("reception"))).rejects.toThrow();
  });

  it("hängendes „in Versand“ zählt nur 30 Minuten als letzte Rückholung", async () => {
    const settings = { reminders: { recall: true } };
    const org = await f.org({ settings });
    const p = await f.patient(org, { phoneMobile: "+49 170 7777776" });
    const last = async () => {
      const c = await import("@/db").then(({ withOrg }) => withOrg(org, (tx) => mod.loadReminderCandidates(tx, org, mod.parseReminderSettings(settings.reminders), { name: "T", phone: null })));
      return c.lastRecallAt.has(p);
    };
    expect(await mod.claimReminder(org, recallTo(p, "+49 170 7777776"))).not.toBeNull();
    expect(await last()).toBe(true);
    await backdate(org, 40);
    expect(await last()).toBe(false);
  });
});
