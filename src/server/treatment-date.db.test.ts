/**
 * Behandlungstag als Eingabe (Logik-Review L-1) und Verknüpfung Doku ↔ Termin (L-9) gegen PostgreSQL.
 * Nur mit TEST_DATABASE_URL; erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
import { berlinDateIso, berlinToUtc } from "@/lib/format";
import { RULES_VERSION } from "@/lib/rules/prescription";
import { berlinDay, fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Behandlungstag und Terminbezug der Doku (DB)", () => {
  const f = fixtures(TEST_DB!);
  let records: typeof import("./records");
  let invoices: typeof import("./invoices");
  let dbm: typeof import("@/db");
  let org: string, user: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    records = await import("./records");
    invoices = await import("./invoices");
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

  // ───────────── Terminbezug und Abrechnung (Doppelabrechnung) ─────────────

  const service = () => ({ organization: { id: org, name: "T", smallBusiness: false }, user: { id: user, name: "Test" }, can: () => true }) as never;
  const receipt = (patient: string, ref: { appointmentId?: string; treatmentRecordId?: string }) =>
    invoices.createInvoice(service(), {
      kind: "receipt",
      patientId: patient,
      billingContactId: null,
      issuedAt: berlinDay(0),
      dueDays: 14,
      therapeuticConfirmed: true,
      notes: null,
      lines: [{ serviceId: null, treatmentRecordId: ref.treatmentRecordId ?? null, appointmentId: ref.appointmentId ?? null, description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: 4500, vatRate: 0 }],
      payments: [{ method: "cash", amountCents: 4500, voucherCode: null, externalRef: null }],
    });
  const recordCount = async (p: string) => (await f.asOrg(org, (c) => c.query("select count(*)::int as n from treatment_records where patient_id = $1", [p]))).rows[0].n as number;

  it("abgerechneter Termin, Doku mit anderem Tag: abgelehnt – sonst ließe sich die Behandlung zweimal abrechnen", async () => {
    const p = await f.patient(org);
    const a = await appt(p, berlinToUtc(berlinDay(-3), "10:00"), "done");
    await receipt(p, { appointmentId: a });
    const billedTwice = async () => {
      const rec = await save({ patientId: p, appointmentId: a, treatedOn: berlinDay(-1) });
      await receipt(p, { treatmentRecordId: rec.id });
    };
    await expect(billedTwice()).rejects.toThrow(/Termin vom .* ist bereits abgerechnet oder angezahlt/);
    expect(await recordCount(p)).toBe(0);
    // mit dem Tag des Termins: verknüpft, die Abrechnungssperre greift
    const rec = await save({ patientId: p, appointmentId: a, treatedOn: berlinDay(-3) });
    expect((await row(rec.id)).appointment_id).toBe(a);
    await expect(receipt(p, { treatmentRecordId: rec.id })).rejects.toThrow(/wurde bereits die Quittung/);
  });

  it("angezahlter Termin, Doku mit anderem Tag: abgelehnt", async () => {
    const p = await f.patient(org);
    const a = await appt(p, berlinToUtc(berlinDay(3), "10:00"));
    await invoices.createDeposit(service(), { patientId: p, appointmentId: a, treatmentRecordId: null, description: "Anzahlung", amountCents: 4500, vatRate: 0, method: "cash", notes: null });
    const start = berlinToUtc(berlinDay(-3), "10:00");
    await f.asOrg(org, (c) => c.query("update appointments set starts_at = $2, ends_at = $3 where id = $1", [a, start, new Date(start.getTime() + 30 * 60_000)]));
    await expect(save({ patientId: p, appointmentId: a, treatedOn: berlinDay(-1) })).rejects.toThrow(/abgerechnet oder angezahlt/);
  });

  it("Doku ohne Terminangabe am Tag eines abgerechneten Termins: wird verknüpft, die Abrechnungssperre greift", async () => {
    const p = await f.patient(org);
    const a = await appt(p, berlinToUtc(berlinDay(-2), "10:00"), "done");
    await receipt(p, { appointmentId: a });
    const billedTwice = async () => {
      const rec = await save({ patientId: p, treatedOn: berlinDay(-2) });
      expect.soft((await row(rec.id)).appointment_id).toBe(a);
      await receipt(p, { treatmentRecordId: rec.id });
    };
    await expect(billedTwice()).rejects.toThrow(/wurde bereits die Quittung/);
    // der Termin ist jetzt dokumentiert: eine zweite Behandlung am selben Tag ist wieder ohne Termin möglich
    const second = await save({ patientId: p, treatedOn: berlinDay(-2) });
    expect((await row(second.id)).appointment_id).toBeNull();
  });

  it("ausdrücklich „ohne Termin“ am Tag eines abgerechneten Termins: abgelehnt mit Hinweis", async () => {
    const p = await f.patient(org);
    const a = await appt(p, berlinToUtc(berlinDay(-2), "10:00"), "done");
    await receipt(p, { appointmentId: a });
    await expect(save({ patientId: p, treatedOn: berlinDay(-2), withoutAppointment: true })).rejects.toThrow(/bereits abgerechnet oder angezahlt.*Termin auswählen/);
    // nicht abgerechnet: „ohne Termin“ ist erlaubt
    const q = await f.patient(org);
    await appt(q, berlinToUtc(berlinDay(-2), "10:00"));
    const rec = await save({ patientId: q, treatedOn: berlinDay(-2), withoutAppointment: true });
    expect((await row(rec.id)).appointment_id).toBeNull();
  });

  it("nicht abgerechneter Termin an einem anderen Tag: gespeichert, die fehlende Verknüpfung wird gemeldet", async () => {
    const p = await f.patient(org);
    const start = berlinToUtc(berlinDay(-3), "10:00");
    const a = await appt(p, start);
    const rec = await save({ patientId: p, appointmentId: a, treatedOn: berlinDay(-1) });
    expect(rec.appointmentNotLinked).toEqual({ id: a, startsAt: start });
    expect((await save({ patientId: p, appointmentId: a, treatedOn: berlinDay(-3) })).appointmentNotLinked).toBeNull();
  });

  it("Termine für das Formular: nur verknüpfbare, noch nicht dokumentierte der letzten 14 Tage, mit Abrechnungsstand", async () => {
    const p = await f.patient(org);
    const open = await appt(p, berlinToUtc(berlinDay(-2), "10:00"));
    const billed = await appt(p, berlinToUtc(berlinDay(-1), "11:00"), "done");
    await receipt(p, { appointmentId: billed });
    const documented = await appt(p, berlinToUtc(berlinDay(-4), "10:00"));
    await save({ patientId: p, appointmentId: documented });
    await appt(p, berlinToUtc(berlinDay(-2), "12:00"), "cancelled");
    await appt(p, berlinToUtc(berlinDay(-20), "10:00"));
    await appt(p, berlinToUtc(berlinDay(1), "10:00"));
    expect(await dbm.withOrg(org, (tx) => records.undocumentedAppointments(tx, org, p))).toEqual([
      { id: open, day: berlinDay(-2), time: "10:00", invoiced: false },
      { id: billed, day: berlinDay(-1), time: "11:00", invoiced: true },
    ]);
  });

  // ───────────── Nachtrag erkennbar (Hash-Kette, Audit) ─────────────

  it("Nachtrag: backdated steht in structured und in der Hash-Kette; Behandlung von heute ohne Vermerk", async () => {
    const p = await f.patient(org);
    const back = await save({ patientId: p, treatedOn: berlinDay(-2) });
    const now = await save({ patientId: p });
    const { chainHash, treatmentContent, verifyChain } = await import("@/lib/records");
    const rows = (await f.asOrg(org, (c) => c.query("select * from treatment_records where patient_id = $1 order by created_at", [p]))).rows;
    expect(rows[0].structured.backdated).toEqual({ treatedOn: berlinDay(-2), recordedAt: expect.stringMatching(/^\d{4}-.*Z$/) });
    expect(berlinDateIso(new Date(rows[0].structured.backdated.recordedAt))).toBe(berlinDay(0));
    expect(rows[1].structured).not.toHaveProperty("backdated");
    expect(back).toMatchObject({ treatedOn: berlinDay(-2), backdated: true });
    expect(now).toMatchObject({ treatedOn: berlinDay(0), backdated: false });
    const content = (r: (typeof rows)[number], structured = r.structured) =>
      treatmentContent({
        patientId: r.patient_id, authorId: r.author_id, treatedAt: r.treated_at.toISOString(), findings: r.findings, servicesText: r.services_text, material: r.material, sterileBatchCode: r.sterile_batch_code,
        reaction: r.reaction, recommendation: r.recommendation, footPoints: r.foot_points, structured, appointmentId: r.appointment_id, missingPhotoReason: r.missing_photo_reason, aiAssisted: r.ai_assisted,
        countersignRequired: r.countersign_required, prescriptionId: r.prescription_id,
      });
    expect(verifyChain(rows.map((r) => ({ prevHash: r.prev_hash, hash: r.hash, content: content(r) })))).toBe(-1);
    // ohne den Vermerk stimmt der Hash nicht mehr – der Nachtrag lässt sich nicht nachträglich verbergen
    const { backdated: _hidden, ...hidden } = rows[0].structured;
    expect(_hidden).toBeTruthy();
    expect(chainHash(null, content(rows[0], hidden))).not.toBe(rows[0].hash);
  });

  it("Audit record.create: Behandlungstag, Nachtrag und „Termin nicht verknüpft“", async () => {
    const { audit } = await import("@/lib/audit");
    const p = await f.patient(org);
    const a = await appt(p, berlinToUtc(berlinDay(-3), "10:00"));
    const auth = { organization: { id: org, name: "T" }, user: { id: user, name: "Test" }, role: "owner", can: () => true } as never;
    vi.mocked(audit).mockClear();
    await records.createTreatmentRecord(auth, { patientId: p, appointmentId: a, treatedOn: berlinDay(-1), findings: "o. B.", servicesText: "x" });
    expect(vi.mocked(audit).mock.calls[0][0]).toMatchObject({ action: "record.create", meta: { treatedOn: berlinDay(-1), backdated: true, appointmentNotLinked: a } });
  });

  // ───────────── Sterilgut-Charge am Behandlungstag ─────────────

  it("Sterilgut-Charge zählt am Behandlungstag: gestern noch verwendbar, heute abgelaufen", async () => {
    const p = await f.patient(org);
    const code = `CH-${Math.random().toString(36).slice(2, 8)}`;
    await f.asOrg(org, (c) => c.query("insert into sterile_batches (organization_id, code, result, expires_at) values ($1,$2,'released',$3)", [org, code, berlinDay(-1)]));
    await expect(save({ patientId: p, sterileBatchCode: code })).rejects.toThrow(/Charge .*abgelaufen/);
    const rec = await save({ patientId: p, sterileBatchCode: code, treatedOn: berlinDay(-1) });
    expect(rec.id).toBeTruthy();
  });

  // ───────────── Nachtragen auf eine inzwischen abgelaufene Verordnung (feste Daten) ─────────────

  describe("Verordnung vom 20.11.2026, Beginnfrist Fr 18.12.2026, Nachtrag am Mo 21.12.2026", () => {
    beforeAll(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-21T09:00:00Z") });
    });
    afterAll(() => {
      vi.useRealTimers();
    });
    const auth = () => ({ organization: { id: org, name: "T", slug: "t", smallBusiness: false, state: "BB", billingMode: "with_gkv" }, user: { id: user, name: "Test" }, role: "owner", can: () => true }) as never;
    const fullVo = (patient: string) =>
      f.asOrg(org, async (c) => {
        await c.query("update organizations set ik = '109911114' where id = $1", [org]);
        return (
          await c.query(
            `insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units, status, start_by, positions, frequency_per_week, rules_version,
               icd10, insurer_ik, insurance_number, insured_status, doctor_lanr, doctor_bsnr, doctor_signed, leitsymptomatik, doctor_name)
             values ($1,$2,'2026-11-20','DF',3,'open','2026-12-18',$3,'1x alle 4-6 Wochen',$4,'E11.74','109911114','A000500015','1','123456601','123456789',true,'c','Dr. Beispiel') returning id`,
            [org, patient, JSON.stringify([{ position: "78020", label: "Podologische Behandlung (groß)", units: 3 }]), RULES_VERSION],
          )
        ).rows[0].id as string;
      });
    const voRow = async (id: string) => (await f.asOrg(org, (c) => c.query("select status, expired_reason from prescriptions where id = $1", [id]))).rows[0];

    it("automatisch abgelaufen: Behandlung vom 18.12. lässt sich nachtragen, die von heute nicht", async () => {
      const presc = await import("./prescriptions");
      const p = await f.patient(org);
      const id = await fullVo(p);
      await presc.listPatientPrescriptions(auth(), p); // Akte geöffnet → automatisch „Frist überschritten“
      expect(await voRow(id)).toEqual({ status: "expired", expired_reason: "start_missed" });
      await expect(save({ patientId: p, prescriptionId: id })).rejects.toThrow(/keine weitere Einheit|Frist überschritten/);
      await expect(save({ patientId: p, prescriptionId: id, treatedOn: "2026-12-19" })).rejects.toThrow(/Frist überschritten/);
      const rec = await save({ patientId: p, prescriptionId: id, treatedOn: "2026-12-18" });
      expect(berlinDateIso((await row(rec.id)).treated_at)).toBe("2026-12-18");
      // Behandlung hat rechtzeitig begonnen → wieder „in Behandlung“
      expect(await voRow(id)).toEqual({ status: "active", expired_reason: null });
    });

    it("von Hand als verfallen markiert: kein Nachtrag", async () => {
      const p = await f.patient(org);
      const id = await fullVo(p);
      await f.asOrg(org, (c) => c.query("update prescriptions set status = 'expired', expired_reason = 'manual' where id = $1", [id]));
      await expect(save({ patientId: p, prescriptionId: id, treatedOn: "2026-12-18" })).rejects.toThrow(/keine weitere Einheit/);
    });

    it("Auswahl im Formular: am 18.12. angeboten, am 21.12. nicht", async () => {
      const presc = await import("./prescriptions");
      const { bookableOn } = await import("@/lib/rules/prescription-bookable");
      const p = await f.patient(org);
      const id = await fullVo(p);
      await presc.listPatientPrescriptions(auth(), p);
      const list = await dbm.withOrg(org, (tx) => presc.backdatablePrescriptions(tx, org, p));
      expect(list.map((x) => x.id)).toEqual([id]);
      expect(bookableOn(list[0], "2026-12-18", "2026-12-21")).toMatchObject({ remaining: 3, deviationText: null });
      expect(bookableOn(list[0], "2026-12-19", "2026-12-21")).toBeNull();
      expect(bookableOn(list[0], "2026-12-21", "2026-12-21")).toBeNull();
      expect(bookableOn(list[0], "2026-11-19", "2026-12-21")).toBeNull();
    });
  });

  it("Termin einer anderen Person bleibt ein Fehler", async () => {
    const p = await f.patient(org);
    const other = await f.patient(org, { lastName: "Andere" });
    const a = await appt(other, berlinToUtc(berlinDay(0), "00:10"));
    await expect(save({ patientId: p, appointmentId: a })).rejects.toThrow(/gehört nicht/);
  });
});
