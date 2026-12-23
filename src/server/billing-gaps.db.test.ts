/**
 * Folgepaket Abrechnung gegen PostgreSQL (App-Rolle, RLS aktiv, erfundene Daten): privat gegen Kasse, Befreiung nach
 * Abrechnungsreife, Erstattung bei stornierter Verordnung, Quittung mit altem Leistungsdatum, zwei Leistungen desselben
 * Tages auf einem Beleg, Sammelvorschlag, Behandlungsbeginn vor PodoHero.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinToUtc } from "@/lib/format";
import { RULES_VERSION } from "@/lib/rules/prescription";
import { berlinDay, fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Folgepaket Abrechnung (DB)", () => {
  const f = fixtures(TEST_DB!);
  let presc: typeof import("./prescriptions");
  let records: typeof import("./records");
  let invoices: typeof import("./invoices");
  let billing: typeof import("./appointment-billing");
  let copay: typeof import("./copayments");
  let exemptions: typeof import("./copayment-exemptions");
  let stale: typeof import("./stale-receipts");
  let dbm: typeof import("@/db");

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    presc = await import("./prescriptions");
    records = await import("./records");
    invoices = await import("./invoices");
    billing = await import("./appointment-billing");
    copay = await import("./copayments");
    exemptions = await import("./copayment-exemptions");
    stale = await import("./stale-receipts");
    dbm = await import("@/db");
  });
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    await f.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  async function world(billingMode = "with_gkv") {
    const org = await f.org();
    const user = await f.user(org);
    await f.pool.query("update organizations set ik = '109911114' where id = $1", [org]);
    const patient = await f.patient(org, { lastName: "Musterfrau", firstName: "Erika" });
    const auth = { organization: { id: org, name: "Testpraxis", slug: "t", smallBusiness: false, state: "BB", billingMode }, user: { id: user, name: "Anna Test" }, role: "owner", can: () => true } as never;
    const q = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => f.asOrg(org, async (c) => (await c.query(text, params)).rows as T[]);
    await q("update patients set birth_date = '1950-03-01', insurance_type = 'gkv' where id = $1", [patient]);
    const service = (await q<{ id: string }>("insert into services (organization_id, code, name, price_cents, vat_rate) values ($1,'PKB','Podologische Komplexbehandlung',4500,0) returning id", [org]))[0].id;
    const vo = async (o: { units?: number; issuedAt?: string; status?: string; rules?: string; importData?: unknown } = {}) =>
      (
        await q<{ id: string }>(
          `insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units, status, start_by, positions, frequency_per_week, rules_version,
             icd10, insurer_ik, insurance_number, insured_status, doctor_lanr, doctor_bsnr, doctor_signed, leitsymptomatik, doctor_name, prescription_kind, prescription_kind_confirmed_at, import_data)
           values ($1,$2,$3,'DF',$4,$5,($3::date + 28),$6,'1x alle 4-6 Wochen',$7,'E11.74','109911114','A000500015','1','123456601','123456789',true,'c','Dr. Beispiel','03',now(),$8) returning id`,
          [org, patient, o.issuedAt ?? berlinDay(-10), o.units ?? 1, o.status ?? "open", JSON.stringify([{ position: "78020", label: "Podologische Behandlung (groß)", units: o.units ?? 1 }]), o.rules ?? RULES_VERSION, o.importData ? JSON.stringify(o.importData) : null],
        )
      )[0].id;
    const appt = async (day: string, time = "10:00", prescriptionId: string | null = null, status = "planned") => {
      const at = berlinToUtc(day, time);
      return (await q<{ id: string }>("insert into appointments (organization_id, patient_id, prescription_id, starts_at, ends_at, status) values ($1,$2,$3,$4,$5,$6) returning id", [org, patient, prescriptionId, at, new Date(at.getTime() + 30 * 60_000), status]))[0].id;
    };
    const treat = (o: Partial<import("./records").NewTreatment> = {}) =>
      dbm.withOrg(org, (tx) => records.insertTreatmentRecord(tx, { org, userId: user, role: "owner" }, { patientId: patient, findings: "o. B.", servicesText: "Behandlung", ...o }));
    const sign = (recordId: string, prescriptionId: string) => q("insert into treatment_signatures (organization_id, record_id, patient_id, prescription_id, kind, created_by) values ($1,$2,$3,$4,'paper',$5)", [org, recordId, patient, prescriptionId, user]);
    type L = { appointmentId?: string; treatmentRecordId?: string; serviceId?: string; vatRate?: number };
    const doc = (lines: L[], extra: Record<string, unknown> = {}) =>
      invoices.createInvoice(auth, {
        kind: "receipt",
        patientId: patient,
        billingContactId: null,
        issuedAt: berlinDay(0),
        dueDays: 14,
        therapeuticConfirmed: true,
        notes: null,
        lines: lines.map((l) => ({ serviceId: l.serviceId ?? null, treatmentRecordId: l.treatmentRecordId ?? null, appointmentId: l.appointmentId ?? null, description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: 4500, vatRate: l.vatRate ?? 0 })),
        payments: extra.kind && extra.kind !== "receipt" ? [] : [{ method: "cash", amountCents: 4500 * lines.length }],
        ...extra,
      } as never);
    const meta = async (action: string, id: string) => (await q<{ meta: Record<string, unknown> }>("select meta from audit_log where action = $1 and entity_id = $2 order by at desc limit 1", [action, id]))[0]?.meta;
    const ready = (id: string, privateAck?: string[]) => presc.changePrescriptionStatus(auth, { id, patientId: patient, to: "billing_ready", ...(privateAck ? { privateAck } : {}) });
    const due = async (id: string) => (await presc.listPatientPrescriptions(auth, patient))!.prescriptions.find((x) => x.id === id)!;
    return { org, user, patient, auth, q, service, vo, appt, treat, sign, doc, meta, ready, due };
  }

  // ───────────── 1 Privat gegen Kasse ─────────────

  it("1: Privatquittung für eine Behandlung auf Verordnung → Rückfrage, Bestätigung im Protokoll", async () => {
    const w = await world();
    const vo = await w.vo();
    const rec = await w.treat({ prescriptionId: vo });
    const err = await w.doc([{ treatmentRecordId: rec.id }]).catch((e) => e);
    expect(err).toBeInstanceOf(invoices.DuplicateInvoiceError);
    expect(err.message).toMatch(/Verordnung vom .* Krankenkasse/);
    expect(err.duplicate).toMatchObject({ id: vo, href: `/kunden/${w.patient}/verordnungen` });
    // Bestätigung eines anderen Belegs zählt nicht
    await expect(w.doc([{ treatmentRecordId: rec.id }], { duplicateAck: "00000000-0000-4000-8000-000000000000" })).rejects.toBeInstanceOf(invoices.DuplicateInvoiceError);
    const q = await w.doc([{ treatmentRecordId: rec.id }], { duplicateAck: vo });
    expect(await w.meta("invoice.create", q.id)).toMatchObject({ alongsidePrescriptions: [vo] });
  });

  it("1: auch ohne Bezug (Leistung am selben Tag) und über den Termin der Verordnung; Produkte, 19 % und andere Tage ohne Rückfrage", async () => {
    const w = await world();
    const vo = await w.vo({ units: 2 });
    const a = await w.appt(berlinDay(0), "08:00", vo);
    await expect(w.doc([{ appointmentId: a }])).rejects.toMatchObject({ duplicate: { id: vo } });
    await w.treat({ prescriptionId: vo, appointmentId: a });
    await expect(w.doc([{ serviceId: w.service }])).rejects.toMatchObject({ duplicate: { id: vo } });
    await expect(w.doc([{ vatRate: 19 }])).resolves.toMatchObject({ status: "paid" });
    await expect(w.doc([{ serviceId: w.service }], { serviceDate: berlinDay(-1) })).resolves.toMatchObject({ status: "paid" });
    // eigener privater Termin am selben Tag ist eindeutig eine andere Behandlung
    const own = await w.appt(berlinDay(0), "12:00");
    await expect(w.doc([{ appointmentId: own }])).resolves.toMatchObject({ status: "paid" });
  });

  it("1: mehrere Verordnungen auf einer Sammelrechnung → eine Rückfrage für alle; abgelaufene Verordnung nur mit Doku", async () => {
    const w = await world();
    const [v1, v2] = [await w.vo(), await w.vo()];
    const r1 = await w.treat({ prescriptionId: v1, treatedOn: berlinDay(-2) });
    const r2 = await w.treat({ prescriptionId: v2, treatedOn: berlinDay(-1) });
    const lines = [{ treatmentRecordId: r1.id }, { treatmentRecordId: r2.id }];
    const err = await w.doc(lines, { kind: "collective" }).catch((e) => e);
    expect(err.duplicate.id.split(",").sort()).toEqual([v1, v2].sort());
    await expect(w.doc(lines, { kind: "collective", duplicateAck: err.duplicate.id })).resolves.toMatchObject({ status: "issued" });
    // Termin auf abgelaufener Verordnung, noch nicht dokumentiert: wird privat bezahlt
    const v3 = await w.vo({ status: "expired" });
    const a = await w.appt(berlinDay(-3), "10:00", v3);
    await expect(w.doc([{ appointmentId: a }])).resolves.toMatchObject({ status: "paid" });
  });

  it("1: stornierte Verordnung und Praxis „nur Privat“: keine Rückfrage", async () => {
    const w = await world();
    const vo = await w.vo();
    const rec = await w.treat({ prescriptionId: vo });
    await w.q("update prescriptions set status = 'cancelled' where id = $1", [vo]);
    await expect(w.doc([{ treatmentRecordId: rec.id }])).resolves.toMatchObject({ status: "paid" });
    const p = await world("private_only");
    const vo2 = await p.vo();
    const rec2 = await p.treat({ prescriptionId: vo2 });
    await expect(p.doc([{ treatmentRecordId: rec2.id }])).resolves.toMatchObject({ status: "paid" });
  });

  it("1: „abrechnungsreif“ und Abrechnungslauf mit vorhandener Privatquittung → Rückfrage, Bestätigung im Protokoll", async () => {
    const w = await world();
    const vo = await w.vo();
    const rec = await w.treat({ prescriptionId: vo });
    await w.sign(rec.id, vo);
    const priv = await w.doc([{ treatmentRecordId: rec.id }], { duplicateAck: vo });
    const asked = await w.ready(vo);
    expect(asked).toMatchObject({ error: expect.stringContaining(priv.number), confirm: [{ id: priv.id, number: priv.number }] });
    expect((await w.due(vo)).status).toBe("completed");
    expect(await w.ready(vo, ["00000000-0000-4000-8000-000000000000"])).toHaveProperty("confirm");
    expect(await w.ready(vo, [priv.id])).toEqual({ ok: true });
    expect(await w.meta("prescription.status", vo)).toMatchObject({ to: "billing_ready", confirmedPrivateDocuments: [priv.number] });
    // danach noch ein privater Beleg am selben Tag: nur dieser wird beim Lauf abgefragt
    const later = await w.doc([{ serviceId: w.service }], { duplicateAck: vo });
    const run = await presc.createBillingBatch(w.auth, [vo], { partner: "manual" });
    expect(run).toMatchObject({ error: expect.stringContaining(later.number), confirm: [{ id: later.id }] });
    expect((run as { confirm: unknown[] }).confirm).toHaveLength(1);
    const ok = await presc.createBillingBatch(w.auth, [vo], { partner: "manual", privateAck: [later.id] });
    expect(ok).toMatchObject({ count: 1 });
    expect(await w.meta("billing_batch.create", (ok as { id: string }).id)).toMatchObject({ confirmedPrivateDocuments: [later.number] });
  });

  it("1: stornierte Privatquittung und Beleg eines anderen Tages: keine Rückfrage", async () => {
    const w = await world();
    const vo = await w.vo();
    const rec = await w.treat({ prescriptionId: vo });
    await w.sign(rec.id, vo);
    const priv = await w.doc([{ treatmentRecordId: rec.id }], { duplicateAck: vo });
    await invoices.cancelInvoice(w.auth, priv.id, "Versehentlich privat");
    await w.doc([{ serviceId: w.service }], { serviceDate: berlinDay(-1) });
    expect(await w.ready(vo)).toEqual({ ok: true });
  });

  // ───────────── 2 Befreiung nach Abrechnungsreife ─────────────

  it("2: Befreiung nach „abrechnungsreif“ hinterlegt → Hinweis, Beträge bleiben unverändert", async () => {
    const w = await world();
    const vo = await w.vo();
    const rec = await w.treat({ prescriptionId: vo });
    await w.sign(rec.id, vo);
    expect(await w.ready(vo)).toEqual({ ok: true });
    const before = await w.due(vo);
    expect(before.exemptionHint).toBeNull();
    const year = berlinDay(0).slice(0, 4);
    expect(await exemptions.addCopaymentExemption(w.auth, exemptions.exemptionInput.parse({ patientId: w.patient, validFrom: `${year}-01-01`, validTo: `${year}-12-31`, insurerIk: "" }))).not.toHaveProperty("error");
    const after = await w.due(vo);
    expect(after.exemptionHint).toMatch(/Befreiung nach Abrechnungsreife hinterlegt – bitte prüfen, ggf\. zurücksetzen\/erstatten/);
    expect(after.priceSnapshot).toEqual(before.priceSnapshot);
    expect(after.copaymentCents).toBe(before.copaymentCents);
    expect((await presc.listRunningPrescriptions(w.auth, ["billing_ready"])).find((r) => r.vo.id === vo)!.exemptionHint).toBe(after.exemptionHint);
    // zurückgenommen und neu gesetzt: Betrag neu berechnet, Hinweis weg
    await presc.changePrescriptionStatus(w.auth, { id: vo, patientId: w.patient, to: "completed" });
    expect(await w.ready(vo)).toEqual({ ok: true });
    expect(await w.due(vo)).toMatchObject({ copaymentCents: 0, exemptionHint: null });
  });

  // ───────────── 3 Verordnung ohne Behandlung storniert ─────────────

  it("3: Zuzahlung quittiert, Verordnung ohne Behandlung storniert → Erstattungshinweis bis zur Erstattung", async () => {
    const w = await world();
    const vo = await w.vo();
    const paid = await copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" });
    if ("error" in paid) throw new Error(paid.error);
    const res = await presc.changePrescriptionStatus(w.auth, { id: vo, patientId: w.patient, to: "cancelled" });
    expect(res).toMatchObject({ ok: true, warning: expect.stringMatching(/ohne Behandlung storniert.*erstatten/) });
    const d = (await w.due(vo)).copaymentDue;
    expect(d.overpaidCents).toBe(paid.amountCents);
    expect(copay.overpaidText(d)).toMatch(/ohne Behandlung storniert/);
    expect(await copay.refundCopaymentReceipt(w.auth, { invoiceId: paid.id, patientId: w.patient, method: "transfer", reason: "Verordnung storniert" })).toMatchObject({ refundError: null });
    expect(copay.overpaidText((await w.due(vo)).copaymentDue)).toBeNull();
  });

  // ───────────── 4 Quittung mit altem Leistungsdatum ─────────────

  it("4: Quittung zum Termin, danach Doku mit anderem Behandlungstag → Beleg mit altem Leistungsdatum wird genannt", async () => {
    const w = await world();
    const a = await w.appt(berlinDay(-3), "10:00", null, "done");
    const q = await w.doc([{ appointmentId: a }]);
    const rec = await w.treat({ appointmentId: a, treatedOn: berlinDay(-1) });
    const hints = () => dbm.withOrg(w.org, (tx) => stale.staleReceiptsFor(tx, w.org, rec.id));
    expect(await hints()).toEqual([{ id: q.id, number: q.number, kind: "receipt", serviceDate: berlinDay(-3), serviceDateTo: null }]);
    await invoices.cancelInvoice(w.auth, q.id, "falsches Leistungsdatum");
    expect(await hints()).toEqual([]);
    // gleicher Tag: kein Hinweis
    const b = await w.appt(berlinDay(-2), "10:00", null, "done");
    await w.doc([{ appointmentId: b }]);
    const same = await w.treat({ appointmentId: b });
    expect(await dbm.withOrg(w.org, (tx) => stale.staleReceiptsFor(tx, w.org, same.id))).toEqual([]);
  });

  // ───────────── 5 Zwei Leistungen desselben Tages auf einem Beleg ─────────────

  it("5: Doku „ohne Termin“ und Termin desselben Tages auf einem Beleg → Rückfrage; zwei eigene Termine nicht", async () => {
    const w = await world();
    const day = berlinDay(-1);
    const a = await w.appt(day, "10:00");
    const rec = await w.treat({ treatedOn: day, withoutAppointment: true });
    const lines = [{ treatmentRecordId: rec.id }, { appointmentId: a }];
    const err = await w.doc(lines, { kind: "collective", dueDays: 14 }).catch((e) => e);
    expect(err).toBeInstanceOf(invoices.DuplicateInvoiceError);
    expect(err.message).toMatch(/zwei Leistungen/);
    const ok = await w.doc(lines, { kind: "collective", dueDays: 14, duplicateAck: err.duplicate.id });
    expect(await w.meta("invoice.create", ok.id)).toMatchObject({ sameDayConfirmed: 1 });
    const b = await w.appt(berlinDay(-2), "09:00");
    const c = await w.appt(berlinDay(-2), "15:00");
    await expect(w.doc([{ appointmentId: b }, { appointmentId: c }], { kind: "collective" })).resolves.toMatchObject({ status: "issued" });
  });

  // ───────────── 6 Sammelvorschlag ─────────────

  it("6: Doku zum Termin vom 20., behandelt am 22. – der eigene Termin am 22. bleibt im Vorschlag", async () => {
    const w = await world();
    const [d1, d2] = [addDaysIso(berlinDay(0), -4), addDaysIso(berlinDay(0), -2)];
    const a1 = await w.appt(d1);
    const a2 = await w.appt(d2);
    const rec = await w.treat({ appointmentId: a1, treatedOn: d2 });
    const s = await billing.patientYearSuggestion(w.auth, w.patient, Number(d2.slice(0, 4)));
    expect(s!.lines.map((l) => [l.treatmentRecordId, l.appointmentId])).toEqual(expect.arrayContaining([[rec.id, a1], [null, a2]]));
    // Doku ohne Termin blendet den Termin desselben Tages weiterhin aus
    const w2 = await world();
    await w2.appt(d2);
    await w2.treat({ treatedOn: d2, withoutAppointment: true });
    expect((await billing.patientYearSuggestion(w2.auth, w2.patient, Number(d2.slice(0, 4))))!.items).toBe(1);
  });

  // ───────────── 7 Behandlungsbeginn vor PodoHero ─────────────

  const in2027 = () => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-20T10:00:00Z") });
  const treatedAt = async (w: Awaited<ReturnType<typeof world>>, vo: string, day: string) => {
    const [r] = await w.q<{ id: string }>("insert into treatment_records (organization_id, patient_id, author_id, treated_at, prescription_id, hash) values ($1,$2,$3,$4,$5,$6) returning id", [w.org, w.patient, w.user, berlinToUtc(day, "10:00"), vo, `h-${vo}-${day}`]);
    await w.sign(r.id, vo);
  };

  it("7: übernommene Verordnung, Beginn unbekannt → kein stilles 15 €: Hinweis, Quittung und Abrechnungsreife fragen nach", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-10", status: "active", rules: "import-tinana" });
    in2027();
    await treatedAt(w, vo, "2027-01-14");
    await w.q("update prescriptions set status = 'completed' where id = $1", [vo]);
    const d = await w.due(vo);
    expect(d.copaymentDue).toMatchObject({ startUnclear: true });
    expect(await copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" })).toEqual({ error: expect.stringMatching(/Behandlungsbeginn/) });
    expect(await w.ready(vo)).toEqual({ error: expect.stringMatching(/Behandlungsbeginn/) });
    // Beginn im alten Programm 2026 → 10 €
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: "2026-12-15" })).toEqual({ ok: true });
    expect((await w.due(vo)).copaymentDue).toMatchObject({ startUnclear: false });
    expect(await w.ready(vo)).toEqual({ ok: true });
    const snap = (await w.due(vo)).priceSnapshot as { flatFeeCents: number; firstTreatmentOn?: string };
    expect(snap).toMatchObject({ flatFeeCents: 1000, firstTreatmentOn: "2026-12-15" });
    expect(await w.meta("prescription.treatment_start", vo)).toMatchObject({ startedOn: "2026-12-15" });
    // nach der Abrechnungsreife nicht mehr still änderbar
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: null })).toHaveProperty("error");
  });

  it("7: „erste Behandlung war in PodoHero“ → 15 €; Datum wird geprüft", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-20", status: "active", rules: "import-tinana" });
    in2027();
    await treatedAt(w, vo, "2027-01-14");
    await w.q("update prescriptions set status = 'completed' where id = $1", [vo]);
    for (const bad of ["2026-12-19", "2027-01-21", "2027-01-15", "2026-02-30"]) expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: bad })).toHaveProperty("error");
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: null })).toEqual({ ok: true });
    expect(await w.ready(vo)).toEqual({ ok: true });
    expect((await w.due(vo)).priceSnapshot).toMatchObject({ flatFeeCents: 1500 });
  });

  const form = (w: Awaited<ReturnType<typeof world>>, extra: Record<string, unknown> = {}) =>
    presc.prescriptionInput.parse({
      patientId: w.patient, issuedAt: "2026-12-10", diagnosisGroup: "DF", units: "2", frequencyPerWeek: "1x alle 4-6 Wochen", leitsymptomatik: "a", icd10: "E11.74", doctorSigned: "on", doctorSignedAsked: "1", insurerIk: "109911114",
      insuranceNumber: "A000500015", insuredStatus: "1", doctorLanr: "123456601", doctorBsnr: "123456789", positions: JSON.stringify([{ position: "78020", label: "groß", units: 2 }]), startedOnAsked: "1", ...extra,
    });

  it("7: Beginn beim Erfassen angegeben: 10 € trotz erster PodoHero-Behandlung 2027, Frist gewahrt, bleibt beim Bearbeiten erhalten", async () => {
    const w = await world();
    in2027();
    expect(await presc.savePrescription(w.auth, form(w, { startedOn: "2026-12-01" }))).toEqual({ error: expect.stringMatching(/Ausstellungsdatum/) });
    const s = await presc.savePrescription(w.auth, form(w, { startedOn: "2026-12-15" }));
    if ("error" in s) throw new Error(s.error);
    expect(await w.due(s.id)).toMatchObject({ status: "open", copaymentCents: 2 * 519 + 1000, importData: { treatmentStart: { on: "2026-12-15" } } });
    expect((await w.due(s.id)).evaluation.startState).toBe("started");
    // Bearbeiten ohne das Feld (z. B. älteres Formular) lässt die Angabe stehen, leeres Feld entfernt sie
    await presc.savePrescription(w.auth, form(w, { id: s.id, startedOnAsked: undefined }));
    expect((await w.due(s.id)).importData).toEqual({ treatmentStart: { on: "2026-12-15" } });
    await presc.savePrescription(w.auth, form(w, { id: s.id }));
    expect((await w.due(s.id)).copaymentCents).toBe(2 * 519 + 1500);
  });

  // ───────────── 7 fehlende Tests: Restquittung und Nachtrag ─────────────

  it("7: vorab mit 10 € geschätzt quittiert, erste Behandlung 2027 → Restquittung über 5 €; Nachtrag aus 2026 → 5 € überzahlt", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-10" });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T10:00:00Z") });
    const first = await copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" });
    if ("error" in first) throw new Error(first.error);
    expect(first.amountCents).toBe(519 + 1000);
    expect((await w.q<{ notes: string }>("select notes from invoices where id = $1", [first.id]))[0].notes).toMatch(/geschätzt/i);
    in2027();
    await treatedAt(w, vo, "2027-01-04");
    expect((await w.due(vo)).copaymentDue).toMatchObject({ expectedCents: 519 + 1500, openCents: 500, overpaidCents: 0 });
    const rest = await copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" });
    expect(rest).toMatchObject({ amountCents: 500 });
    // Nachtrag: die Behandlung hatte schon 2026 begonnen
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: "2026-12-28" })).toEqual({ ok: true });
    const d = (await w.due(vo)).copaymentDue;
    expect(d).toMatchObject({ expectedCents: 519 + 1000, openCents: 0, overpaidCents: 500 });
    expect(copay.overpaidText(d)).toMatch(/Überzahlt: 5,00 €/);
  });
});
