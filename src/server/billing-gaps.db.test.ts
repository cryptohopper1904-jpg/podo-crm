/**
 * Folgepaket Abrechnung gegen PostgreSQL (App-Rolle, RLS aktiv, erfundene Daten): privat gegen Kasse, Befreiung nach
 * Abrechnungsreife, Erstattung bei stornierter Verordnung, Quittung mit altem Leistungsdatum, zwei Leistungen desselben
 * Tages auf einem Beleg, Sammelvorschlag, Behandlungsbeginn vor PodoHero.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", async (orig) => ({ audit: vi.fn((await orig<typeof import("@/lib/audit")>()).audit) }));
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinToUtc } from "@/lib/format";
import { RULES_VERSION } from "@/lib/rules/prescription";
import { copaymentFlatCents } from "@/lib/rules/copayment-flat";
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
    expect(await w.ready(vo, [`${vo}:${priv.id}`])).toEqual({ ok: true });
    expect(await w.meta("prescription.status", vo)).toMatchObject({ to: "billing_ready", confirmedPrivateDocuments: [priv.number] });
    // danach noch ein privater Beleg am selben Tag: nur dieser wird beim Lauf abgefragt
    const later = await w.doc([{ serviceId: w.service }], { duplicateAck: vo });
    const run = await presc.createBillingBatch(w.auth, [vo], { partner: "manual" });
    expect(run).toMatchObject({ error: expect.stringContaining(later.number), confirm: [{ id: later.id }] });
    expect((run as { confirm: unknown[] }).confirm).toHaveLength(1);
    const ok = await presc.createBillingBatch(w.auth, [vo], { partner: "manual", privateAck: [`${vo}:${later.id}`] });
    expect(ok).toMatchObject({ count: 1 });
    expect(await w.meta("billing_batch.create", (ok as { id: string }).id)).toMatchObject({ confirmedPrivateDocuments: [{ prescriptionId: vo, documents: [later.number] }] });
    expect(await w.meta("prescription.private_documents_confirmed", vo)).toMatchObject({ batchId: (ok as { id: string }).id, documents: [later.number] });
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
    expect(await w.meta("prescription.create", s.id)).toMatchObject({ treatmentStart: { from: null, to: { on: "2026-12-15" } } });
    // Bearbeiten ohne das Feld oder mit leerem Feld (z. B. vorher geöffnetes Formular) lässt die Angabe stehen
    await presc.savePrescription(w.auth, form(w, { id: s.id, startedOnAsked: undefined }));
    expect((await w.due(s.id)).importData).toEqual({ treatmentStart: { on: "2026-12-15" } });
    const kept = await presc.savePrescription(w.auth, form(w, { id: s.id }));
    expect(kept).toMatchObject({ warnings: expect.arrayContaining([expect.stringMatching(/bleibt gespeichert/)]) });
    expect(await w.due(s.id)).toMatchObject({ copaymentCents: 2 * 519 + 1000, importData: { treatmentStart: { on: "2026-12-15" } } });
    // Datum ändern steht mit altem und neuem Wert im Protokoll; ein altes Formular mit altem Datum ändert nichts zurück
    await presc.savePrescription(w.auth, form(w, { id: s.id, startedOn: "2026-12-18", startedOnWas: "2026-12-15" }));
    expect(await w.meta("prescription.update", s.id)).toMatchObject({ treatmentStart: { from: { on: "2026-12-15" }, to: { on: "2026-12-18" } } });
    await presc.savePrescription(w.auth, form(w, { id: s.id, startedOn: "2026-12-15", startedOnWas: "2026-12-15" }));
    expect((await w.due(s.id)).importData).toEqual({ treatmentStart: { on: "2026-12-18" } });
    // entfernen geht nur ausdrücklich
    expect(await presc.setTreatmentStart(w.auth, { id: s.id, patientId: w.patient, startedOn: null })).toEqual({ ok: true });
    // Frist war nur durch den früheren Beginn gewahrt → ohne ihn verfallen, nichts mehr fällig
    expect(await w.due(s.id)).toMatchObject({ status: "expired", importData: { treatmentStart: { on: null } }, copaymentDue: { expectedCents: 0 } });
  });

  // ───────────── 7 fehlende Tests: Restquittung und Nachtrag ─────────────

  it("7: vorab mit 10 € geschätzt quittiert, erste Behandlung 2027 → Restquittung über 5 €; Nachtrag aus 2026 → 5 € überzahlt", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-10", rules: "import-tinana", importData: { treatmentStart: { on: null } } });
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

  // ───────────── Nachbesserung aus den Prüfungen ─────────────

  it("7: übernommene Verordnung mit leerem Beginn bearbeitet → Herkunft bleibt bekannt, Rückfrage bleibt", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-10", rules: "import-tinana", units: 2 });
    in2027();
    expect(await presc.savePrescription(w.auth, form(w, { id: vo }))).not.toHaveProperty("error");
    const d = await w.due(vo);
    expect(d.imported).toBe(true);
    expect(d.copaymentDue).toMatchObject({ startUnclear: true });
    expect(await copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" })).toEqual({ error: expect.stringMatching(/Behandlungsbeginn/) });
    // zweites Bearbeiten verliert die Herkunft auch nicht
    await presc.savePrescription(w.auth, form(w, { id: vo }));
    expect((await w.due(vo)).copaymentDue).toMatchObject({ startUnclear: true });
    // vor dieser Änderung bearbeitet: nur die Kennung des alten Programms ist geblieben
    await w.q("update prescriptions set import_data = null, external_ref = 'tinana:1' where id = $1", [vo]);
    expect((await w.due(vo)).copaymentDue).toMatchObject({ startUnclear: true });
  });

  it("7: Beginn nur bei übernommenen bzw. so gekennzeichneten Verordnungen setzbar", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-10" });
    in2027();
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: "2026-12-15" })).toEqual({ error: expect.stringMatching(/anderen Programm/) });
    expect((await w.due(vo)).importData).toBeNull();
  });

  it("7: verfallene Übernahme: Beginn eintragen, dann Quittung", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-10", status: "expired", rules: "import-tinana" });
    in2027();
    await treatedAt(w, vo, "2027-01-14");
    const receipt = () => copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" });
    expect(await receipt()).toEqual({ error: expect.stringMatching(/Behandlungsbeginn/) });
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: "2026-12-15" })).toEqual({ ok: true });
    expect(await receipt()).toMatchObject({ amountCents: 519 + 1000 });
  });

  it("7: schon abgerechnete Übernahme ohne Preisstand (Verordnung gesperrt): Beginn beim Quittieren angeben", async () => {
    for (const [startedOn, flat] of [["2026-12-15", 1000], ["2027-01-14", 1500]] as const) {
      const w = await world();
      const vo = await w.vo({ issuedAt: "2026-12-10", status: "billed", rules: "import-tinana" });
      in2027();
      await treatedAt(w, vo, "2027-01-14");
      const receipt = (on?: string) => copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer", startedOn: on });
      expect((await w.due(vo)).copaymentDue).toMatchObject({ startUnclear: true, startAtReceipt: true });
      expect(await receipt()).toEqual({ error: expect.stringMatching(/erste Behandlung/) });
      expect(await receipt("2027-01-15")).toHaveProperty("error");
      expect(await receipt(startedOn)).toMatchObject({ amountCents: 519 + flat });
      expect(await w.meta("prescription.copayment_receipt", vo)).toMatchObject({ startedOn });
      expect((await w.due(vo)).copaymentDue).toMatchObject({ openCents: 0, overpaidCents: 0 });
      vi.useRealTimers();
    }
  });

  it("7: „abrechnungsreif“ zurückgenommen und Beginn geändert → alter Preisstand zählt nicht mehr; abgerechnet bleibt er", async () => {
    const w = await world();
    const vo = await w.vo({ issuedAt: "2026-12-10", status: "active", rules: "import-tinana", units: 2 });
    in2027();
    await treatedAt(w, vo, "2027-01-14");
    await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: null });
    const to = (t: string) => presc.changePrescriptionStatus(w.auth, { id: vo, patientId: w.patient, to: t as never, interruptionNote: "abgebrochen" });
    expect(await to("completed")).toEqual({ ok: true });
    expect(await to("billing_ready")).toEqual({ ok: true });
    expect((await w.due(vo)).copaymentDue).toMatchObject({ expectedCents: 519 + 1500, estimated: false });
    expect(await to("completed")).toEqual({ ok: true });
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: "2026-12-15" })).toEqual({ ok: true });
    // nur die eine erbrachte Einheit, 10 € statt 15 €
    expect((await w.due(vo)).copaymentDue).toMatchObject({ expectedCents: 519 + 1000, estimated: true, snapshotStale: true });
    const { importData, priceSnapshot, ...row } = await w.due(vo);
    expect(priceSnapshot).toMatchObject({ flatFeeCents: 1500 });
    const due = (status: string) => copay.copaymentDue({ ...row, importData, priceSnapshot, status }, { birthDate: "1950-03-01", copaymentExemptions: [] }, row.dates, []);
    expect(due("correction_needed")).toMatchObject({ expectedCents: 519 + 1000, snapshotStale: true });
    expect(due("billed")).toMatchObject({ expectedCents: 519 + 1500, estimated: false, snapshotStale: false });
    expect(await to("billing_ready")).toEqual({ ok: true });
    expect((await w.due(vo)).copaymentDue).toMatchObject({ expectedCents: 519 + 1000, estimated: false });
    expect(await presc.setTreatmentStart(w.auth, { id: vo, patientId: w.patient, startedOn: null })).toHaveProperty("error");
  });

  it("1: ohne Recht auf Rechnungen nur ein neutraler Hinweis, bestätigen können nur Berechtigte", async () => {
    const w = await world();
    const vo = await w.vo();
    const rec = await w.treat({ prescriptionId: vo });
    await w.sign(rec.id, vo);
    const priv = await w.doc([{ treatmentRecordId: rec.id }], { duplicateAck: vo });
    const trainee = { ...(w.auth as object), role: "trainee", can: (p: string) => !p.startsWith("invoices.") } as never;
    for (const privateAck of [undefined, [`${vo}:${priv.id}`]]) {
      const res = (await presc.changePrescriptionStatus(trainee, { id: vo, patientId: w.patient, to: "billing_ready", privateAck })) as { error: string };
      expect(res).not.toHaveProperty("confirm");
      expect(res.error).toMatch(/Zugriff auf Rechnungen/);
      expect(res.error).not.toMatch(/Quittung|\d/);
    }
    expect((await w.due(vo)).status).toBe("completed");
  });

  it("1: zwei Verordnungen auf derselben Sammelrechnung → Bestätigung und Protokoll je Verordnung", async () => {
    const w = await world();
    const [v1, v2] = [await w.vo(), await w.vo()];
    const r1 = await w.treat({ prescriptionId: v1, treatedOn: berlinDay(-2) });
    const r2 = await w.treat({ prescriptionId: v2, treatedOn: berlinDay(-1) });
    await w.sign(r1.id, v1);
    await w.sign(r2.id, v2);
    // v1 abrechnungsreif und dort bestätigt, v2 vor dem Beleg
    expect(await w.ready(v2)).toEqual({ ok: true });
    const inv = await w.doc([{ treatmentRecordId: r1.id }, { treatmentRecordId: r2.id }], { kind: "collective", duplicateAck: [v1, v2].sort().join(",") });
    expect(await w.ready(v1, [`${v1}:${inv.id}`])).toEqual({ ok: true });
    const run = (privateAck?: string[]) => presc.createBillingBatch(w.auth, [v1, v2], { partner: "manual", privateAck });
    const asked = (await run()) as { confirm: { key: string }[] };
    expect(asked.confirm.map((c) => c.key)).toEqual([`${v2}:${inv.id}`]);
    expect(await run([`${v1}:${inv.id}`])).toHaveProperty("confirm");
    expect(await run([`${v2}:${inv.id}`])).toMatchObject({ count: 2 });
    expect(await w.meta("prescription.private_documents_confirmed", v2)).toMatchObject({ documents: [inv.number] });
    expect(await w.meta("prescription.private_documents_confirmed", v1)).toBeUndefined();
  });

  it("1: freie 0-%-Position über mehrere Tage → Rückfrage in beide Richtungen", async () => {
    const w = await world();
    const vo = await w.vo();
    const rec = await w.treat({ prescriptionId: vo, treatedOn: berlinDay(-2) });
    await w.sign(rec.id, vo);
    const range = { kind: "collective", serviceDate: berlinDay(-4), serviceDateTo: berlinDay(-2) };
    await expect(w.doc([{ serviceId: w.service }], range)).rejects.toMatchObject({ duplicate: { id: vo } });
    await expect(w.doc([{ serviceId: w.service }], { ...range, serviceDate: berlinDay(-1), serviceDateTo: berlinDay(0) })).resolves.toMatchObject({ status: "issued" });
    const inv = await w.doc([{ serviceId: w.service }], { ...range, duplicateAck: vo });
    expect(await w.ready(vo)).toMatchObject({ confirm: [{ id: inv.id, day: berlinDay(-2) }] });
  });

  it("3: ohne Behandlung verfallen, Zuzahlung quittiert → Erstattungshinweis; nichts mehr zu quittieren", async () => {
    const w = await world();
    const vo = await w.vo();
    await copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" });
    const res = await presc.changePrescriptionStatus(w.auth, { id: vo, patientId: w.patient, to: "expired" });
    expect(res).toMatchObject({ ok: true, warning: expect.stringMatching(/verfallen.*erstatten/) });
    const d = (await w.due(vo)).copaymentDue;
    expect(d).toMatchObject({ expectedCents: 0, openCents: 0, overpaidCents: 519 + copaymentFlatCents(berlinDay(0)) });
    expect(copay.overpaidText(d)).toMatch(/verfallen/);
    // im bisherigen Programm behandelt: Zuzahlung bleibt fällig, keine Erstattung
    const other = await w.vo({ importData: { treatmentStart: { on: berlinDay(-5) } }, rules: "import-tinana", status: "expired" });
    expect((await w.due(other)).copaymentDue.expectedCents).toBeGreaterThan(0);
  });

  // ───────────── Nachprüfung ─────────────

  const accepted = async (w: Awaited<ReturnType<typeof world>>, vo: string) => {
    const gb = await import("./gkv-billing");
    const ded = await gb.createDeduction(w.auth, gb.deductionInput.parse({ prescriptionId: vo, patientId: w.patient, amountCents: 500, reason: "Absetzung der Kasse", deductedOn: berlinDay(0) }));
    if ("error" in ded) throw new Error(ded.error);
    const c = await gb.markCorrectionNeeded(w.auth, { prescriptionId: vo, patientId: w.patient, reason: "Absetzung prüfen", deductionId: ded.id });
    if ("error" in c) throw new Error(c.error);
    return { accept: () => gb.updateDeduction(w.auth, gb.deductionUpdateInput.parse({ id: ded.id, status: "accepted", note: "Absetzung akzeptiert" })), close: () => gb.resolveCorrectionWithoutRebill(w.auth, { prescriptionId: vo, patientId: w.patient, note: "Absetzung akzeptiert" }) };
  };

  it("Korrektur: übernommene Verordnung unverändert gespeichert, Absetzung akzeptiert → Abschluss ohne Neuabrechnung", async () => {
    for (const importData of [undefined, { quelle: "alt" }, {}]) {
      const w = await world();
      const s = await presc.savePrescription(w.auth, form(w, { issuedAt: berlinDay(-10) }));
      if ("error" in s) throw new Error(s.error);
      await treatedAt(w, s.id, berlinDay(-3));
      await w.q("update prescriptions set rules_version = 'import-tinana', external_ref = 'tinana:7', import_data = $2, prescription_kind = '03', prescription_kind_confirmed_at = now(), status = 'completed', units = 2, interruption_note = 'abgebrochen' where id = $1", [s.id, importData ? JSON.stringify(importData) : null]);
      expect(await w.ready(s.id)).toEqual({ ok: true });
      expect(await presc.createBillingBatch(w.auth, [s.id], { partner: "manual" })).toMatchObject({ count: 1 });
      const ded = await accepted(w, s.id);
      expect(await ded.accept()).toEqual({ ok: true });
      expect(await presc.savePrescription(w.auth, form(w, { id: s.id, issuedAt: berlinDay(-10) }))).not.toHaveProperty("error");
      expect((await w.meta("prescription.update", s.id)).changedFields, JSON.stringify(importData)).toEqual([]);
      expect((await w.due(s.id)).imported).toBe(true);
      expect(await ded.close(), JSON.stringify(importData)).toEqual({ ok: true });
      expect((await w.due(s.id)).status).toBe("billed");
    }
  });

  it("7: 10 € quittiert, Beginn unbekannt → Hinweis auf möglichen Rest statt offenem Betrag; Rest quittierbar", async () => {
    const w = await world();
    // im Dezember quittiert (Beginn noch egal), erste Behandlung erst im Januar
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T10:00:00Z") });
    const vo = await w.vo({ issuedAt: "2026-12-10", status: "billed", rules: "import-tinana" });
    const receipt = (startedOn?: string, amountCents: number | null = null) => copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents, method: "transfer", startedOn });
    // ungeprüft mitgeschickter Beginn wird nicht protokolliert
    expect(await receipt("1999-01-01")).toMatchObject({ amountCents: 1519 });
    expect(await w.meta("prescription.copayment_receipt", vo)).not.toHaveProperty("startedOn");
    vi.useRealTimers();
    in2027();
    await treatedAt(w, vo, "2027-01-14");
    expect((await w.due(vo)).copaymentDue).toMatchObject({ openCents: 0, restIfLater: { cents: 500, startedOn: null } });
    expect(await receipt("2026-12-15")).toEqual({ error: expect.stringMatching(/vollständig quittiert/) });
    expect(await receipt("2027-01-14")).toMatchObject({ amountCents: 500 });
    expect((await w.due(vo)).copaymentDue).toMatchObject({ openCents: 0, overpaidCents: 0, restIfLater: null });
  });

  it("7: Beginn beim Quittieren protokolliert → 2026: kein Hinweis, aber korrigierbar; 2027 mit zu niedrigem Betrag: Rest offen", async () => {
    const setup = async () => {
      const w = await world();
      in2027();
      const vo = await w.vo({ issuedAt: "2026-12-10", status: "billed", rules: "import-tinana" });
      await treatedAt(w, vo, "2027-01-14");
      return { w, vo, receipt: (startedOn: string, amountCents: number | null = null) => copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents, method: "transfer", startedOn }) };
    };
    const a = await setup();
    expect(await a.receipt("2026-12-15")).toMatchObject({ amountCents: 1519 });
    expect((await a.w.due(a.vo)).copaymentDue).toMatchObject({ expectedCents: 1519, openCents: 0, restIfLater: { cents: 500, startedOn: "2026-12-15" } });
    // versehentlich 2026 angegeben → Rest mit richtigem Beginn
    expect(await a.receipt("2027-01-14")).toMatchObject({ amountCents: 500 });
    expect((await a.w.due(a.vo)).copaymentDue).toMatchObject({ expectedCents: 2019, openCents: 0, overpaidCents: 0, restIfLater: null });
    vi.useRealTimers();
    // Betrag von Hand zu niedrig: Beginn 2027 ist bekannt, also ist der Rest offen
    const b = await setup();
    expect(await b.receipt("2027-01-14", 1519)).toMatchObject({ amountCents: 1519 });
    expect((await b.w.due(b.vo)).copaymentDue).toMatchObject({ openCents: 500, restIfLater: null });
    expect(await b.receipt("2027-01-14")).toMatchObject({ amountCents: 500 });
    expect((await b.w.due(b.vo)).copaymentDue).toMatchObject({ openCents: 0 });
    // stornierte Quittung zählt mit ihrem Beginn nicht mehr
    vi.useRealTimers();
    const c = await setup();
    const r = (await c.receipt("2026-12-15")) as { id: string };
    expect(await copay.refundCopaymentReceipt(c.w.auth, { invoiceId: r.id, patientId: c.w.patient, method: "transfer", reason: "Beginn war falsch" })).not.toHaveProperty("error");
    expect((await c.w.due(c.vo)).copaymentDue).toMatchObject({ startUnclear: true, openCents: 2019, restIfLater: null });
  });

  it("7: Protokoll der Quittung (mit Behandlungsbeginn) in derselben Transaktion – scheitert es, gibt es keine Quittung", async () => {
    const w = await world();
    in2027();
    const vo = await w.vo({ issuedAt: "2026-12-10", status: "billed", rules: "import-tinana" });
    await treatedAt(w, vo, "2027-01-14");
    const receipt = () => copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer", startedOn: "2026-12-15" });
    const { audit } = await import("@/lib/audit");
    const real = vi.mocked(audit).getMockImplementation()!;
    vi.mocked(audit).mockImplementation(async (e, tx) => {
      if (e.action === "prescription.copayment_receipt") throw new Error("Protokoll nicht erreichbar");
      return real(e, tx);
    });
    try {
      await expect(receipt()).rejects.toThrow(/Protokoll nicht erreichbar/);
    } finally {
      vi.mocked(audit).mockImplementation(real);
    }
    expect(await w.q("select 1 from invoices where prescription_id = $1", [vo])).toHaveLength(0);
    expect(await receipt()).toMatchObject({ amountCents: 1519 });
    expect((await w.due(vo)).copaymentDue).toMatchObject({ openCents: 0, startedOn: "2026-12-15" });
  });

  describe("7: Befreiung wechselt zum Jahreswechsel (abgerechnete Übernahme, Beginn unbekannt)", () => {
    const setup = async (validFrom: string, validTo: string) => {
      const w = await world();
      in2027();
      const vo = await w.vo({ issuedAt: "2026-12-10", status: "billed", rules: "import-tinana" });
      await treatedAt(w, vo, "2027-01-14");
      await w.q("update patients set copayment_exemptions = $2 where id = $1", [w.patient, JSON.stringify([{ id: "e1", validFrom, validTo }])]);
      const receipt = (startedOn: string, amountCents: number | null = null, confirmOverpay = false) => copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents, method: "transfer", startedOn, confirmOverpay });
      return { w, vo, receipt, due: async () => (await w.due(vo)).copaymentDue };
    };

    it("ab 2027 befreit: bei Beginn 2026 sind 10 € fällig – sichtbar und quittierbar; bei Beginn 2027 nichts", async () => {
      const a = await setup("2027-01-01", "2027-12-31");
      expect(await a.due()).toMatchObject({ expectedCents: 0, openCents: 0, startAtReceipt: true, restIfLater: { cents: 1000, startedOn: null, exemption: true } });
      expect(await a.receipt("2027-01-14")).toEqual({ error: expect.stringMatching(/keine Zuzahlung fällig/) });
      expect(await a.receipt("2026-12-15")).toMatchObject({ amountCents: 1000 });
      expect(await a.due()).toMatchObject({ expectedCents: 1000, openCents: 0, overpaidCents: 0, restIfLater: null });
    });

    it("ab 2027 befreit, 15,19 € quittiert: auch ohne Angabe zum Beginn sind mindestens 5,19 € zu viel", async () => {
      const a = await setup("2027-01-01", "2027-12-31");
      await a.w.q("update patients set copayment_exemptions = '[]' where id = $1", [a.w.patient]);
      expect(await a.receipt("2026-12-15")).toMatchObject({ amountCents: 1519 });
      await a.w.q("update patients set copayment_exemptions = $2 where id = $1", [a.w.patient, JSON.stringify([{ id: "e1", validFrom: "2027-01-01", validTo: "2027-12-31" }])]);
      expect(await a.due()).toMatchObject({ expectedCents: 1000, overpaidCents: 519 });
      // Beginn nie protokolliert: sicher zu viel ist nur, was über jeder möglichen Zuzahlung liegt
      const { importData, ...row } = await a.w.due(a.vo);
      const due = copay.copaymentDue({ ...row, importData }, { birthDate: "1950-03-01", copaymentExemptions: [{ id: "e1", validFrom: "2027-01-01", validTo: "2027-12-31" }] }, row.dates, row.copaymentReceipts);
      expect(due).toMatchObject({ startUnclear: true, openCents: 0, overpaidCents: 519 });
      expect(copay.overpaidText(due)).toMatch(/neu quittieren/);
    });

    it("bis Ende 2026 befreit: bei Beginn 2026 nur der 10-%-Anteil, mehr ist überzahlt; bei Beginn 2027 15 € dazu", async () => {
      const a = await setup("2026-01-01", "2026-12-31");
      expect(await a.due()).toMatchObject({ openCents: 2019 });
      expect(await a.receipt("2026-12-15")).toMatchObject({ amountCents: 519 });
      expect(await a.due()).toMatchObject({ expectedCents: 519, openCents: 0, overpaidCents: 0, restIfLater: { cents: 1500, startedOn: "2026-12-15" } });
      vi.useRealTimers();
      const b = await setup("2026-01-01", "2026-12-31");
      expect(await b.receipt("2026-12-15", 1519, true)).toMatchObject({ amountCents: 1519 });
      expect(await b.due()).toMatchObject({ expectedCents: 519, openCents: 0, overpaidCents: 1000 });
    });

    it("Befreiung wechselt schon im Dezember: der höchste mögliche Betrag zählt für den Hinweis", async () => {
      const a = await setup("2026-12-20", "2027-12-31");
      expect(await a.due()).toMatchObject({ openCents: 0, restIfLater: { cents: 1000 } });
    });
  });

  describe("7: Behandlungsbeginn ohne Storno berichtigen (abgerechnete Übernahme)", () => {
    const setup = async () => {
      const w = await world();
      in2027();
      const vo = await w.vo({ issuedAt: "2026-12-10", status: "billed", rules: "import-tinana" });
      await treatedAt(w, vo, "2027-01-14");
      const receipt = (startedOn: string, amountCents: number | null = null) => copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents, method: "transfer", startedOn });
      const correct = (startedOn: string) => copay.correctCopaymentStart(w.auth, { prescriptionId: vo, patientId: w.patient, startedOn });
      return { w, vo, receipt, correct, due: async () => (await w.due(vo)).copaymentDue };
    };

    it("irrtümlich 2027 angegeben, 10 € kassiert → auf 2026 berichtigt: nichts mehr offen, alter und neuer Wert im Protokoll, keine neue Quittung", async () => {
      const a = await setup();
      expect(await a.receipt("2027-01-14", 1519)).toMatchObject({ amountCents: 1519 });
      expect(await a.due()).toMatchObject({ openCents: 500, startedOn: "2027-01-14" });
      expect(await a.correct("2026-12-01")).toEqual({ error: expect.stringMatching(/Ausstellungsdatum/) });
      expect(await a.correct("2027-01-14")).toEqual({ error: expect.stringMatching(/schon so/) });
      expect(await a.correct("2026-12-15")).toEqual({ ok: true });
      expect(await a.w.meta("prescription.copayment_start", a.vo)).toEqual({ startedOn: "2026-12-15", previousStartedOn: "2027-01-14" });
      expect(await a.due()).toMatchObject({ expectedCents: 1519, openCents: 0, overpaidCents: 0, startedOn: "2026-12-15" });
      expect((await a.w.due(a.vo)).copaymentReceipts).toHaveLength(1);
    });

    it("bleibt danach etwas offen, geht es nur über eine Quittung; zu viel Gezahltes wird angezeigt", async () => {
      const a = await setup();
      expect(await a.receipt("2026-12-15")).toMatchObject({ amountCents: 1519 });
      expect(await a.correct("2027-01-14")).toEqual({ error: expect.stringMatching(/5,00 € offen/) });
      expect(await a.due()).toMatchObject({ openCents: 0, startedOn: "2026-12-15" });
      // eine spätere Quittung mit anderem Beginn gilt wieder
      expect(await a.receipt("2027-01-14")).toMatchObject({ amountCents: 500 });
      expect(await a.due()).toMatchObject({ startedOn: "2027-01-14", overpaidCents: 0 });
      expect(await a.correct("2026-12-15")).toEqual({ ok: true });
      expect(await a.due()).toMatchObject({ startedOn: "2026-12-15", openCents: 0, overpaidCents: 500 });
    });

    it("bar kassiert und Tag abgeschlossen: Berichtigung ändert weder Beleg, Zahlung, Kassenvorgang noch Tagesabschluss", async () => {
      const a = await setup();
      const r = await copay.createCopaymentReceipt(a.w.auth, { prescriptionId: a.vo, patientId: a.w.patient, amountCents: 1519, method: "cash", startedOn: "2027-01-14" });
      expect(r).toMatchObject({ amountCents: 1519 });
      const kasse = await import("./kasse");
      await kasse.closeDay(a.w.auth, { businessDate: "2027-01-20", denominations: { "1": 1519 }, openingCents: 0 });
      const id = (r as { id: string }).id;
      const books = async () => ({
        invoice: await a.w.q("select * from invoices where id = $1", [id]),
        lines: await a.w.q("select * from invoice_lines where invoice_id = $1 order by position", [id]),
        payments: await a.w.q("select * from payments order by id"),
        fiscal: await a.w.q("select * from fiscal_transactions order by id"),
        closings: await a.w.q("select * from cash_closings order by id"),
      });
      const before = await books();
      expect(before.payments).toMatchObject([{ method: "cash", amount_cents: 1519, cash_closing_id: expect.any(String) }]);
      expect(await a.correct("2026-12-15")).toEqual({ ok: true });
      expect(await books()).toEqual(before);
      expect(await a.due()).toMatchObject({ openCents: 0, overpaidCents: 0, startedOn: "2026-12-15" });
    });

    it("stornierte Verordnung: nichts offen gemeldet, Beginn nicht berichtigbar", async () => {
      const w = await world();
      in2027();
      // abgerechnete sind unveränderbar, stornieren lässt sich nur vorher (abrechnungsreif)
      const vo = await w.vo({ issuedAt: "2026-12-10", status: "billing_ready", rules: "import-tinana" });
      await treatedAt(w, vo, "2027-01-15");
      const input = { prescriptionId: vo, patientId: w.patient, startedOn: "2026-12-15" };
      expect(await copay.createCopaymentReceipt(w.auth, { ...input, amountCents: 1000, method: "transfer" })).toMatchObject({ amountCents: 1000 });
      expect((await w.due(vo)).copaymentDue).toMatchObject({ openCents: 519, startAtReceipt: true });
      await w.q("update prescriptions set status = 'cancelled' where id = $1", [vo]);
      expect((await w.due(vo)).copaymentDue).toMatchObject({ openCents: 0, restIfLater: null });
      expect(await copay.correctCopaymentStart(w.auth, { ...input, startedOn: "2026-12-20" })).toEqual({ error: expect.stringMatching(/storniert/) });
    });

    describe("Leistungen je Tag nicht bestätigt bzw. storniert", () => {
      const undecided = async () => {
        const w = await world();
        in2027();
        const vo = await w.vo({ issuedAt: "2026-12-10", status: "billing_ready", rules: "import-tinana", units: 6 });
        await treatedAt(w, vo, "2027-01-15");
        await w.q("update patients set copayment_exemptions = $2 where id = $1", [w.patient, JSON.stringify([{ id: "e1", validFrom: "2027-01-01", validTo: "2027-12-31" }])]);
        const input = { prescriptionId: vo, patientId: w.patient, startedOn: "2026-12-15" };
        expect(await copay.createCopaymentReceipt(w.auth, { ...input, amountCents: 500, method: "transfer" })).toMatchObject({ amountCents: 500 });
        // eindeutige Verteilung: Rest wird genannt
        expect(copay.copaymentDue({ ...(await w.due(vo)) }, { birthDate: "1950-03-01", copaymentExemptions: [{ id: "e1", validFrom: "2027-01-01", validTo: "2027-12-31" }] } as never, ["2027-01-15"], (await w.due(vo)).copaymentReceipts)).toMatchObject({ distributionOpen: false, restIfLater: { cents: 500 } });
        await w.q("update prescriptions set positions = $2 where id = $1", [vo, JSON.stringify([{ position: "78010", label: "klein", units: 3 }, { position: "78020", label: "groß", units: 3 }])]);
        return { w, vo, input };
      };

      it("nicht bestätigt: nichts offen, überzahlt oder „käme dazu“; Beginn nicht berichtigbar", async () => {
        const { w, vo, input } = await undecided();
        expect((await w.due(vo)).copaymentDue).toMatchObject({ distributionOpen: true, openCents: 0, overpaidCents: 0, restIfLater: null });
        expect(await copay.correctCopaymentStart(w.auth, { ...input, startedOn: "2026-12-20" })).toEqual({ error: copay.DISTRIBUTION_OPEN });
      });

      it("storniert: 0 € fällig, alles zu erstatten, kein „käme dazu“; Beginn nicht berichtigbar", async () => {
        const { w, vo, input } = await undecided();
        await w.q("update prescriptions set status = 'cancelled' where id = $1", [vo]);
        expect((await w.due(vo)).copaymentDue).toMatchObject({ expectedCents: 0, openCents: 0, overpaidCents: 500, restIfLater: null });
        expect(await copay.correctCopaymentStart(w.auth, { ...input, startedOn: "2026-12-20" })).toEqual({ error: expect.stringMatching(/storniert/) });
      });
    });

    it("nur für abgerechnete Übernahmen, nur mit Recht auf Rechnungen und in der eigenen Praxis", async () => {
      const a = await setup();
      const active = await a.w.vo({ issuedAt: "2026-12-10", status: "active", rules: "import-tinana" });
      expect(await copay.correctCopaymentStart(a.w.auth, { prescriptionId: active, patientId: a.w.patient, startedOn: "2026-12-15" })).toHaveProperty("error");
      const b = await world();
      expect(await copay.correctCopaymentStart(b.auth, { prescriptionId: a.vo, patientId: a.w.patient, startedOn: "2026-12-15" })).toEqual({ error: "Verordnung nicht gefunden." });
      await expect(copay.correctCopaymentStart({ ...(a.w.auth as object), can: () => false } as never, { prescriptionId: a.vo, patientId: a.w.patient, startedOn: "2026-12-15" })).rejects.toThrow();
    });
  });

  it("3: Hinweis auf Nachtragen nur, wenn Nachtragen möglich ist (automatisch abgelaufen, nicht von Hand)", async () => {
    const w = await world();
    const vo = await w.vo();
    await copay.createCopaymentReceipt(w.auth, { prescriptionId: vo, patientId: w.patient, amountCents: null, method: "transfer" });
    const res = (await presc.changePrescriptionStatus(w.auth, { id: vo, patientId: w.patient, to: "expired" })) as { warning: string };
    expect(res.warning).not.toMatch(/nachgetragen/);
    expect(copay.overpaidText((await w.due(vo)).copaymentDue)).not.toMatch(/nachgetragen/);
    await w.q("update prescriptions set expired_reason = 'start_missed' where id = $1", [vo]);
    expect(copay.overpaidText((await w.due(vo)).copaymentDue)).toMatch(/nachgetragen/);
  });
});
