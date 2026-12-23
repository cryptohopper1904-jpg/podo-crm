/**
 * Behandlungstag als Eingabe (Logik-Review L-1) und Verknüpfung Doku ↔ Termin (L-9) gegen PostgreSQL.
 * Nur mit TEST_DATABASE_URL; erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
import { berlinDateIso, berlinToUtc } from "@/lib/format";
import { berlinDay, fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Behandlungstag und Terminbezug der Doku (DB)", () => {
  const f = fixtures(TEST_DB!);
  let records: typeof import("./records");
  let dbm: typeof import("@/db");
  let org: string, user: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    records = await import("./records");
    dbm = await import("@/db");
    org = await f.org();
    user = await f.user(org);
  });
  afterAll(async () => {
    await f.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  const ctx = () => ({ org, userId: user, role: "owner" as const });
  const save = (input: Partial<import("./records").NewTreatment> & { patientId: string }) =>
    dbm.withOrg(org, (tx) => records.insertTreatmentRecord(tx, ctx(), { findings: "o. B.", servicesText: "Behandlung", ...input }));
  const row = async (id: string) => (await f.asOrg(org, (c) => c.query("select treated_at, created_at, appointment_id from treatment_records where id = $1", [id]))).rows[0];
  const vo = (patient: string, issuedAt: string, units = 3) =>
    f.asOrg(org, async (c) => (await c.query("insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units) values ($1,$2,$3,'DF',$4) returning id", [org, patient, issuedAt, units])).rows[0].id as string);
  const appt = (patient: string, startsAt: Date, status = "planned") =>
    f.asOrg(org, async (c) => (await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,$5) returning id", [org, patient, startsAt, new Date(startsAt.getTime() + 30 * 60_000), status])).rows[0].id as string);
  const apptStatus = async (id: string) => (await f.asOrg(org, (c) => c.query("select status from appointments where id = $1", [id]))).rows[0].status;

  it("Nachdokumentation: Behandlung vor drei Tagen zählt mit ihrem Tag – die Beginnfrist ist gewahrt", async () => {
    const p = await f.patient(org);
    // ausgestellt vor 31 Tagen → Beginn spätestens vor 3 Tagen (28 Tage)
    const id = await vo(p, berlinDay(-31));
    // heute dokumentiert, ohne Datum: Frist überschritten
    await expect(save({ patientId: p, prescriptionId: id })).rejects.toThrow(/Frist überschritten/);
    const before = Date.now();
    const rec = await save({ patientId: p, prescriptionId: id, treatedOn: berlinDay(-3) });
    const r = await row(rec.id);
    expect(berlinDateIso(r.treated_at)).toBe(berlinDay(-3));
    expect(r.treated_at.getTime()).toBe(berlinToUtc(berlinDay(-3), "12:00").getTime());
    // Erfassungszeit getrennt: jetzt
    expect(r.created_at.getTime()).toBeGreaterThanOrEqual(before - 5000);
    // Folgebehandlung heute: Abstand rechnet ab dem Behandlungstag (3 Tage), nicht ab der Erfassung
    await expect(save({ patientId: p, prescriptionId: id })).rejects.toThrow(/Frequenz unterschritten: 3 Tage/);
  });

  it("nicht in der Zukunft, rückwirkend höchstens 14 Tage, nicht vor dem Ausstellungsdatum der Verordnung", async () => {
    const p = await f.patient(org);
    await expect(save({ patientId: p, treatedOn: berlinDay(1) })).rejects.toThrow(/Zukunft/);
    await expect(save({ patientId: p, treatedOn: berlinDay(-15) })).rejects.toThrow(/mehr als 14 Tage zurück/);
    await expect(save({ patientId: p, treatedOn: "kein-datum" })).rejects.toBeInstanceOf(records.RecordInputError);
    const id = await vo(p, berlinDay(-2));
    await expect(save({ patientId: p, prescriptionId: id, treatedOn: berlinDay(-5) })).rejects.toThrow(/vor dem Ausstellungsdatum/);
    expect((await f.asOrg(org, (c) => c.query("select count(*)::int as n from treatment_records where patient_id = $1", [p]))).rows[0].n).toBe(0);
  });

  it("nachgetragene frühere Behandlung: Frist und Frequenz nach dem Stand am Behandlungstag", async () => {
    const p = await f.patient(org);
    const id = await vo(p, berlinDay(-20));
    await save({ patientId: p, prescriptionId: id }); // heute
    // die Behandlung von vor 10 Tagen wird nachgetragen – die heutige zählt dafür nicht als „letzte Behandlung“
    const rec = await save({ patientId: p, prescriptionId: id, treatedOn: berlinDay(-10) });
    expect(berlinDateIso((await row(rec.id)).treated_at)).toBe(berlinDay(-10));
  });

  it("Termin als Standard: Behandlungstag = Tag und Beginn des Termins, Termin wird erledigt", async () => {
    const p = await f.patient(org);
    const start = berlinToUtc(berlinDay(-3), "10:00");
    const a = await appt(p, start);
    const rec = await save({ patientId: p, appointmentId: a });
    const r = await row(rec.id);
    expect(r.treated_at.getTime()).toBe(start.getTime());
    expect(r.appointment_id).toBe(a);
    expect(await apptStatus(a)).toBe("done");
  });

  it("abgesagter, nicht erschienener oder künftiger Termin: Doku ohne Terminbezug, Termin bleibt unverändert", async () => {
    const p = await f.patient(org);
    const cancelled = await appt(p, berlinToUtc(berlinDay(0), "00:30"), "cancelled");
    const noShow = await appt(p, berlinToUtc(berlinDay(-1), "09:00"), "no_show");
    const tomorrow = await appt(p, berlinToUtc(berlinDay(1), "09:00"));
    for (const [a, status] of [[cancelled, "cancelled"], [noShow, "no_show"], [tomorrow, "planned"]] as const) {
      const rec = await save({ patientId: p, appointmentId: a });
      const r = await row(rec.id);
      expect(r.appointment_id).toBeNull();
      expect(berlinDateIso(r.treated_at)).toBe(berlinDay(0));
      expect(await apptStatus(a)).toBe(status);
    }
  });

  it("Behandlungstag weicht vom Termin ab: Doku ohne Terminbezug (der Termin war an einem anderen Tag)", async () => {
    const p = await f.patient(org);
    const a = await appt(p, berlinToUtc(berlinDay(-3), "10:00"));
    const rec = await save({ patientId: p, appointmentId: a, treatedOn: berlinDay(-1) });
    expect((await row(rec.id)).appointment_id).toBeNull();
    expect(await apptStatus(a)).toBe("planned");
  });

  it("Termin einer anderen Person bleibt ein Fehler", async () => {
    const p = await f.patient(org);
    const other = await f.patient(org, { lastName: "Andere" });
    const a = await appt(other, berlinToUtc(berlinDay(0), "00:10"));
    await expect(save({ patientId: p, appointmentId: a })).rejects.toThrow(/gehört nicht/);
  });
});
