/**
 * Zuordnen, Umordnen und Bestätigen (Online-Buchung, KI-Telefon, eigene Termine) und Posteingang mit vielen Nachrichten.
 * Vorher: KI-Telefon-Termine ließen sich weder zuordnen noch bestätigen, der Posteingang ordnete auch Archivierten und
 * Verstorbenen zu, und nach 200 neueren Nachrichten war eine offene Anfrage unsichtbar.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { AuthContext } from "@/lib/auth/session";
import { ONLINE_REQUEST_SUBJECT } from "@/lib/online-request";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Termin/Nachricht zuordnen und bestätigen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let as: typeof import("./appointment-assign");
  let cs: typeof import("./calendar-status");
  let org: string;
  let user: string;
  const auth = (o = org) => ({ role: "owner", support: null, organization: { id: o }, user: { id: user }, can: () => true }) as unknown as AuthContext;
  const FUTURE = new Date(Date.now() + 20 * 86400_000);
  const one = async (sql: string, args: unknown[]) => (await f.asOrg(org, (c) => c.query(sql, args))).rows[0];
  const appt = async (o: { source?: string; ext?: string | null; patient?: string | null; start?: Date; status?: string } = {}) => {
    const start = o.start ?? FUTURE;
    const id = crypto.randomUUID();
    await f.asOrg(org, (c) =>
      c.query("insert into appointments (id, organization_id, patient_id, starts_at, ends_at, source, external_id, title, status) values ($1,$2,$3,$4,$5,$6,$7,'Vorgemerkt',$8)", [
        id, org, o.patient ?? null, start, new Date(start.getTime() + 1800_000), o.source ?? "manual", o.ext === undefined ? null : (o.ext ?? `online-request:${id}`), o.status ?? "planned",
      ]),
    );
    return id;
  };
  const msg = async (o: { key?: string | null; channel?: string; subject?: string; from?: string; ext?: string }) =>
    (await one("insert into messages (organization_id, channel, direction, from_address, subject, body, thread_key, external_id) values ($1,$2,'inbound',$3,$4,'Text',$5,$6) returning id", [org, o.channel ?? "phone", o.from ?? null, o.subject ?? null, o.key ?? null, o.ext ?? null])).id as string;
  const patientOf = async (table: "appointments" | "messages", id: string) => (await one(`select patient_id from ${table} where id = $1`, [id])).patient_id;

  let person: string, archived: string, dead: string;
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    as = await import("./appointment-assign");
    cs = await import("./calendar-status");
    org = await f.org();
    user = await f.user(org, "owner");
    person = await f.patient(org, { lastName: "Zuordnung" });
    archived = await f.patient(org, { lastName: "Archiv" });
    dead = await f.patient(org, { lastName: "Verstorben", email: "angehoerige@example.org" });
    await f.asOrg(org, async (c) => {
      await c.query("update patients set archived_at = now() where id = $1", [archived]);
      await c.query(`update patients set extra = '{"deceased": {"at": "2026-01-01"}}'::jsonb where id = $1`, [dead]);
    });
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("KI-Telefon: zuordnen (Nachricht zieht mit), bestätigen, rückgängig – mit Protokoll", async () => {
    const id = await appt({ source: "voice_agent", ext: "vapi:anruf-1" });
    const m = await msg({ key: "vapi:anruf-1" });
    expect(await cs.changeAppointmentStatus(auth(), { id, status: "confirmed" })).toEqual({ ok: false, error: cs.CONFIRM_NEEDS_PATIENT_MSG });
    expect(await as.assignAppointmentPatient(auth(), id, person)).toEqual({ ok: true, prescriptionCleared: false });
    expect(await patientOf("messages", m)).toBe(person);
    expect(await cs.changeAppointmentStatus(auth(), { id, status: "confirmed" })).toMatchObject({ ok: true, prev: "planned" });
    expect((await one("select status from appointments where id = $1", [id])).status).toBe("confirmed");
    // Kontakt zum Bescheidgeben: nur mit Recht auf Patient:innen
    await f.asOrg(org, (c) => c.query("update patients set phone_landline = '03381 000000', email = 'z@example.org' where id = $1", [person]));
    expect(await cs.confirmContact(auth(), id)).toEqual({ phone: "03381 000000", email: "z@example.org" });
    expect(await cs.confirmContact({ ...auth(), can: () => false } as AuthContext, id)).toBeNull();
    // zurück nur als „Rückgängig“ (mit erwartetem Status)
    expect(await cs.changeAppointmentStatus(auth(), { id, status: "planned" })).toMatchObject({ ok: false });
    expect(await cs.changeAppointmentStatus(auth(), { id, status: "planned", expected: "confirmed" })).toMatchObject({ ok: true });
    const log = await one("select meta from audit_log where organization_id = $1 and action = 'appointment.assign_patient' and entity_id = $2", [org, id]);
    expect(log.meta).toMatchObject({ from: null, to: person, messages: 1 });
  });

  it("KI-Telefon über den Posteingang: Termin wird mit zugeordnet", async () => {
    const id = await appt({ source: "voice_agent", ext: "vapi:anruf-2" });
    const m = await msg({ key: "vapi:anruf-2" });
    expect(await as.matchMessagePatient(auth(), m, { patientId: person })).toEqual({ ok: true, appointmentId: id });
    expect(await patientOf("appointments", id)).toBe(person);
  });

  it("Bestätigen nur für Online-Buchung und KI-Telefon", async () => {
    const id = await appt({ patient: person });
    expect(await cs.changeAppointmentStatus(auth(), { id, status: "confirmed" })).toEqual({ ok: false, error: cs.NOT_ALLOWED_MSG });
    const online = await appt({ source: "online", ext: null, patient: person });
    expect(await cs.changeAppointmentStatus(auth(), { id: online, status: "confirmed" })).toMatchObject({ ok: true });
  });

  it("archivierte und verstorbene Personen sind überall ausgeschlossen; Vergangenes bleibt für die Abrechnung möglich", async () => {
    const id = await appt({ source: "online", ext: null });
    const m = await msg({ key: `online-request:${id}`, subject: ONLINE_REQUEST_SUBJECT, channel: "email", from: "angehoerige@example.org" });
    expect(await as.assignAppointmentPatient(auth(), id, archived)).toEqual({ ok: false, error: as.ASSIGN_ARCHIVED });
    expect(await as.assignAppointmentPatient(auth(), id, dead)).toEqual({ ok: false, error: as.ASSIGN_DECEASED });
    expect(await as.matchMessagePatient(auth(), m, { patientId: archived })).toEqual({ ok: false, error: as.ASSIGN_ARCHIVED });
    expect(await as.matchMessagePatient(auth(), m, { bySender: true })).toMatchObject({ ok: false });
    expect(await patientOf("messages", m)).toBeNull();
    // Nachricht (z. B. von Angehörigen) geht, der künftige Termin bleibt ohne Person
    expect(await as.matchMessagePatient(auth(), m, { patientId: dead })).toEqual({ ok: true, appointmentId: null, appointmentSkipped: true });
    expect(await patientOf("messages", m)).toBe(dead);
    expect(await patientOf("appointments", id)).toBeNull();
    const plain = await msg({ channel: "email", from: "angehoerige@example.org" });
    expect(await as.matchMessagePatient(auth(), plain, { patientId: dead })).toEqual({ ok: true, appointmentId: null });
    const past = await appt({ start: new Date(Date.now() - 5 * 86400_000) });
    expect(await as.assignAppointmentPatient(auth(), past, dead)).toMatchObject({ ok: true });
    expect(await as.assignAppointmentPatient(auth(), past, archived)).toEqual({ ok: false, error: as.ASSIGN_ARCHIVED });
  });

  it("umordnen: falsche Person ersetzt; abgesagt, dokumentiert, im Entwurf oder fremde Praxis → nicht", async () => {
    const other = await f.patient(org, { lastName: "Richtig" });
    const id = await appt({ patient: person });
    expect(await as.assignAppointmentPatient(auth(), id, other)).toMatchObject({ ok: true });
    expect(await patientOf("appointments", id)).toBe(other);
    const cancelled = await appt({ status: "cancelled" });
    expect(await as.assignAppointmentPatient(auth(), cancelled, person)).toMatchObject({ ok: false, error: expect.stringMatching(/abgesagt/) });
    await f.asOrg(org, async (c) => {
      const inv = (await c.query("insert into invoices (organization_id, status) values ($1,'draft') returning id", [org])).rows[0].id;
      await c.query("insert into invoice_lines (organization_id, invoice_id, appointment_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1,$2,$3,'B',100,100,0,1)", [org, inv, id]);
    });
    expect(await as.assignAppointmentPatient(auth(), id, person)).toMatchObject({ ok: false, error: expect.stringMatching(/Rechnungsentwurf/) });
    const o2 = await f.org();
    const foreign = await f.patient(o2, { lastName: "Fremd" });
    const free = await appt();
    expect(await as.assignAppointmentPatient(auth(), free, foreign)).toEqual({ ok: false, error: as.ASSIGN_NOT_FOUND });
    expect(await as.assignAppointmentPatient(auth(o2), free, foreign)).toEqual({ ok: false, error: as.ASSIGN_NOT_FOUND });
  });

  it("zwei Fenster: wer mit veraltetem Stand zuordnet, überschreibt nicht still", async () => {
    const second = await f.patient(org, { lastName: "Zweite" });
    const id = await appt();
    const res = await Promise.all([person, second].map((p) => as.assignAppointmentPatient(auth(), id, p, { expectedPatientId: null })));
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(res.find((r) => !r.ok)).toEqual({ ok: false, error: as.ASSIGN_STALE });
    expect(await patientOf("appointments", id)).toBe(res[0].ok ? person : second);
    // mit aktuellem Stand geht das Umordnen
    expect(await as.assignAppointmentPatient(auth(), id, res[0].ok ? second : person, { expectedPatientId: res[0].ok ? person : second })).toMatchObject({ ok: true });
    const m = await msg({ channel: "email" });
    const both = await Promise.all([person, second].map((p) => as.matchMessagePatient(auth(), m, { patientId: p })));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, error: as.MATCH_STALE });
  });

  it("gefälschter thread_key (E-Mail mit Anbieter-ID): die Nachricht zieht beim Zuordnen des Termins nicht mit", async () => {
    const id = await appt({ source: "online", ext: null });
    const forged = await msg({ key: `online-request:${id}`, subject: ONLINE_REQUEST_SUBJECT, channel: "email", ext: "mail-1" });
    expect(await as.assignAppointmentPatient(auth(), id, person)).toMatchObject({ ok: true });
    expect(await patientOf("messages", forged)).toBeNull();
  });

  it("Posteingang: alte offene Nachricht bleibt trotz 250 neuerer beantworteter sichtbar, Gesamtzahl und Seiten stimmen", async () => {
    const { inboxPage } = await import("./inbox");
    const o = await f.org();
    await f.asOrg(o, async (c) => {
      await c.query("insert into messages (organization_id, channel, direction, body, status, received_at) values ($1,'email','inbound','alt und offen','new', now() - interval '90 days')", [o]);
      await c.query("insert into messages (organization_id, channel, direction, body, status, received_at) select $1,'email','inbound','beantwortet','answered', now() - g * interval '1 minute' from generate_series(1,250) g", [o]);
    });
    const a = await inboxPage(o);
    expect(a.open).toMatchObject({ total: 1, page: 1, pages: 1 });
    expect(a.open.rows[0].m.body).toBe("alt und offen");
    expect(a.answered).toMatchObject({ total: 250, pages: 9 });
    await f.asOrg(o, (c) => c.query("insert into messages (organization_id, channel, direction, body, status) select $1,'email','inbound','neu','new' from generate_series(1,120)", [o]));
    const seen = new Set<string>();
    for (let p = 1; p <= 3; p++) for (const r of (await inboxPage(o, { open: p })).open.rows) seen.add(r.m.id);
    expect(seen.size).toBe(121);
  });
});
