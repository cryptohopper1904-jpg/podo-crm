/**
 * Ablauf einer Verordnung nach der ersten Behandlung gegen PostgreSQL (App-Rolle, RLS aktiv, erfundene Daten): Zuzahlung
 * nur für Erbrachtes, Leistungen je Behandlungstag bestätigen, Höchstmenge, Korrektur der Abrechnungsangaben, Storno mit
 * Rückweg, „Erbrachtes abrechnen“ nach Fristablauf.
 */
import { legacyReopen } from "@/lib/rules/prescription-history";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); } }));
const session = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/session")>()), requireAuth: async () => session.auth }));
import { berlinToUtc } from "@/lib/format";
import { addDaysIso } from "@/lib/calendar-grid";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

type Position = { position?: string; label: string; units: number };

(TEST_DB ? describe : describe.skip)("Ablauf der Verordnung nach der ersten Behandlung (DB)", () => {
  const fx = fixtures(TEST_DB ?? "");
  let presc: typeof import("./prescriptions");
  let cop: typeof import("./copayments");
  let dbm: typeof import("@/db");
  let rec: typeof import("./records");
  let links: typeof import("./record-prescription");
  let today: string;
  const invoice = async (w: { auth: never; patient: string }, recordId: string) =>
    (await import("./invoices")).createInvoice(w.auth, { kind: "invoice", patientId: w.patient, billingContactId: null, issuedAt: today, dueDays: 14, therapeuticConfirmed: true, notes: null, payments: [],
      lines: [{ serviceId: null, treatmentRecordId: recordId, appointmentId: null, description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: 6500, vatRate: 0 }] } as never);

  // fester Tag: Preisstand 01.07.2026, Pauschale 10 € (vor dem 01.01.2027)
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
    presc = await import("./prescriptions");
    cop = await import("./copayments");
    dbm = await import("@/db");
    rec = await import("./records");
    links = await import("./record-prescription");
    today = (await import("@/lib/format")).berlinDateIso();
  });
  afterAll(async () => {
    vi.useRealTimers();
    await fx.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  const world = async () => {
    const org = await fx.org();
    const user = await fx.user(org);
    const patient = await fx.patient(org, { lastName: "Musterfrau", firstName: "Erika" });
    await fx.asOrg(org, (c) => c.query("update patients set birth_date = '1950-03-01', insurance_type = 'gkv' where id = $1", [patient]));
    await fx.pool.query("update organizations set ik = '109911114' where id = $1", [org]);
    const auth = {
      organization: { id: org, name: "Testpraxis", slug: "t", smallBusiness: false, state: "BB", billingMode: "with_gkv" },
      user: { id: user, name: "Anna Test" }, role: "owner", readOnly: false, support: null, can: () => true,
    } as never;
    const q = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => fx.asOrg(org, async (c) => (await c.query(text, params)).rows as T[]);
    const input = (o: Record<string, unknown> & { positions?: Position[] } = {}) => {
      const units = Number(o.units ?? 6);
      return presc.prescriptionInput.parse({
        patientId: patient, issuedAt: addDaysIso(today, -140), diagnosisGroup: "DF", icd10: "E11.74", doctorLanr: "123456601", doctorBsnr: "123456789", insurerIk: "109911114",
        insuranceNumber: "A000500015", insuredStatus: "1", leitsymptomatik: "c", doctorSigned: "on", frequencyPerWeek: "1x alle 4-6 Wochen", doctorName: "Dr. Beispiel",
        ...o,
        units: String(units),
        positions: JSON.stringify(o.positions ?? [{ position: "78020", label: "groß", units }]),
      });
    };
    let n = 0;
    /** Verordnung mit Behandlungen (Tage relativ zu heute, Papier-Unterschrift) und bestätigter Verordnungsart */
    const vo = async (o: { days?: number[]; status?: string; kind?: string; expiredReason?: string } & Record<string, unknown> = {}) => {
      const { days = [], status, kind = "03", expiredReason, ...fields } = o;
      const s = await presc.savePrescription(auth, input(fields));
      if ("error" in s) throw new Error(s.error);
      for (const d of days) {
        const [r] = await q<{ id: string }>("insert into treatment_records (organization_id, patient_id, author_id, treated_at, prescription_id, hash, prev_hash) values ($1,$2,$3,$4,$5,$6,$7) returning id", [
          org, patient, user, berlinToUtc(addDaysIso(today, d), "10:00"), s.id, `h-${Math.random()}`, `p-${++n}-${Math.random()}`,
        ]);
        await q("insert into treatment_signatures (organization_id, record_id, patient_id, prescription_id, kind, created_by) values ($1,$2,$3,$4,'paper',$5)", [org, r.id, patient, s.id, user]);
      }
      await q("update prescriptions set status = $2, expired_reason = $3, prescription_kind = $4, prescription_kind_confirmed_at = now() where id = $1", [s.id, status ?? (days.length ? "active" : "open"), expiredReason ?? null, kind]);
      return s.id;
    };
    const row = async (id: string) => (await q<Record<string, unknown>>("select * from prescriptions where id = $1", [id]))[0];
    const listed = async (id: string) => (await presc.listPatientPrescriptions(auth, patient))!.prescriptions.find((x) => x.id === id)!;
    const receipt = (id: string, amountCents: number | null = null) => cop.createCopaymentReceipt(auth, { prescriptionId: id, patientId: patient, amountCents, method: "transfer", registerReceiptNo: null, confirmOverpay: true } as never);
    const to = (id: string, status: string, extra: Record<string, unknown> = {}) => presc.changePrescriptionStatus(auth, { id, patientId: patient, to: status as never, ...extra });
    const lastAudit = async (id: string, action: string) =>
      (await q<{ meta: Record<string, unknown> }>("select meta from audit_log where entity_id = $1 and action = $2 order by at desc, id desc limit 1", [id, action]))[0]?.meta;
    return { org, user, patient, auth, q, input, vo, row, listed, receipt, to, lastAudit };
  };

  describe("Zuzahlung nur für erbrachte Behandlungen", () => {
    it("6 × 78020, 2 erbracht, dann 12 Wochen Pause: 2 × 5,19 € + 10 € = 20,38 € statt 41,14 €", async () => {
      const w = await world();
      const id = await w.vo({ days: [-130, -95] });
      const running = await w.vo({ days: [-40, -5], issuedAt: addDaysIso(today, -50) });
      const seen = await w.listed(id);
      expect(seen.status).toBe("expired");
      expect(seen.copaymentDue).toMatchObject({ expectedCents: 2038, openCents: 2038 });
      // laufende Verordnung: weiter die ganze Verordnung (Zuzahlung wird oft vorab kassiert)
      expect((await w.listed(running)).copaymentDue.expectedCents).toBe(4114);
      expect(await w.receipt(id)).toMatchObject({ amountCents: 2038 });
    });

    it("vorab 41,14 € quittiert: nach Ablauf 20,76 € überzahlt; ebenso nach Abbruch („abgeschlossen“)", async () => {
      const w = await world();
      for (const status of ["expired", "completed"]) {
        const id = await w.vo({ days: [-40, -5], issuedAt: addDaysIso(today, -50) });
        expect(await w.receipt(id)).toMatchObject({ amountCents: 4114 });
        await w.q("update prescriptions set status = $2, expired_reason = 'manual' where id = $1", [id, status]);
        expect((await w.listed(id)).copaymentDue, status).toMatchObject({ expectedCents: 2038, openCents: 0, overpaidCents: 2076 });
      }
    });

    it("Storno nach zwei Behandlungen: keine Kassenabrechnung, also 0 € fällig und 41,14 € ganz zu erstatten", async () => {
      const w = await world();
      const id = await w.vo({ days: [-40, -5], issuedAt: addDaysIso(today, -50) });
      await w.receipt(id);
      expect(await w.to(id, "cancelled", { interruptionNote: "Doppelt erfasst", confirmDelivered: true })).toMatchObject({ ok: true, warning: expect.stringMatching(/storniert: 41,14 € Zuzahlung sind vollständig zu erstatten.*nicht neu quittieren/) });
      const due = (await w.listed(id)).copaymentDue;
      expect(due).toMatchObject({ expectedCents: 0, openCents: 0, overpaidCents: 4114, distributionOpen: false });
      expect(cop.overpaidText(due)).toMatch(/41,14 € .*vollständig zu erstatten/);
    });
  });

  describe("Leistungen je Behandlungstag", () => {
    const UI = { diagnosisGroup: "UI1", icd10: "L60.0", units: 4, leitsymptomatik: "a", frequencyPerWeek: "", positions: [["78100", 1], ["78610", 4], ["78510", 2], ["78520", 1]].map(([position, units]) => ({ position: String(position), label: String(position), units: Number(units) })) };

    it("Abbruch nach einem Termin: Rückfrage; angesetzt wird nur Bestätigtes (114,72 € statt 158,95 €)", async () => {
      const w = await world();
      const id = await w.vo({ ...UI, days: [-10], issuedAt: addDaysIso(today, -20) });
      const note = { interruptionNote: "Umzug der Patientin" };
      const day = addDaysIso(today, -10);
      const ask = await w.to(id, "billing_ready", note);
      expect(ask).toMatchObject({ error: expect.stringMatching(/Welche Leistungen/), distribution: { days: [day], early: true, suggested: [] } });
      expect((await w.row(id)).status).toBe("active");
      expect(await w.to(id, "billing_ready", { ...note, distribution: [{ date: day, position: "78100", units: 2 }] })).toMatchObject({ error: expect.stringMatching(/höchstens 1/) });
      const distribution = [{ date: day, position: "78100", units: 1 }, { date: day, position: "78610", units: 1 }];
      expect(await w.to(id, "billing_ready", { ...note, distribution })).toEqual({ ok: true });
      const r = await w.row(id);
      // 57,52 € + 57,20 €; Zuzahlung 5,75 € + 5,72 € + 10 €
      expect(r).toMatchObject({ status: "billing_ready", remedy_cost_cents: 11472, copayment_cents: 2147 });
      expect((await w.lastAudit(id, "prescription.status")).confirmedDistribution).toEqual([`${day} 78100 × 1`, `${day} 78610 × 1`]);
      // zurücknehmen und erneut: die Bestätigung ist vorbelegt
      await w.to(id, "completed");
      expect(await w.to(id, "billing_ready")).toMatchObject({ distribution: { suggested: distribution } });
    });

    it("Storno mit unklarer Verteilung: ebenfalls 0 € fällig, alles Quittierte zu erstatten", async () => {
      const w = await world();
      const id = await w.vo({ ...UI, days: [-10], issuedAt: addDaysIso(today, -20) });
      const paid = await w.receipt(id);
      if ("error" in paid) throw new Error(paid.error);
      expect(await w.to(id, "cancelled", { interruptionNote: "Doppelt erfasst", confirmDelivered: true })).toMatchObject({ warning: expect.stringMatching(/vollständig zu erstatten/) });
      expect((await w.listed(id)).copaymentDue).toMatchObject({ expectedCents: 0, openCents: 0, overpaidCents: paid.amountCents, distributionOpen: false });
    });

    it("3 × 78010 + 3 × 78020, Abbruch nach drei Terminen: 3 statt 6 Leistungen; bis dahin steht die Zuzahlung nicht fest", async () => {
      const w = await world();
      const positions = [{ position: "78010", label: "klein", units: 3 }, { position: "78020", label: "groß", units: 3 }];
      const id = await w.vo({ positions, days: [-90, -60, -30], issuedAt: addDaysIso(today, -100), status: "completed" });
      await w.q("update prescriptions set interruption_note = 'Umzug' where id = $1", [id]);
      expect((await w.listed(id)).copaymentDue).toMatchObject({ distributionOpen: true, openCents: 0, overpaidCents: 0 });
      expect(await w.receipt(id)).toMatchObject({ error: expect.stringMatching(/steht fest, sobald/) });
      const [a, b, c] = [-90, -60, -30].map((d) => addDaysIso(today, d));
      expect(await w.to(id, "billing_ready", { distribution: [{ date: a, position: "78010", units: 1 }, { date: b, position: "78020", units: 1 }, { date: c, position: "78020", units: 1 }] })).toEqual({ ok: true });
      // 36,10 € + 2 × 51,92 € = 139,94 € (vorher 264,06 €); Zuzahlung 3,61 € + 2 × 5,19 € + 10 € = 23,99 €
      expect(await w.row(id)).toMatchObject({ remedy_cost_cents: 13994, copayment_cents: 2399 });
      expect((await w.listed(id)).copaymentDue).toMatchObject({ distributionOpen: false, expectedCents: 2399, openCents: 2399 });
    });

    it("eindeutig: ohne Rückfrage abrechnungsreif; Abrechnungslauf lehnt unbestätigten Altbestand ab", async () => {
      const w = await world();
      const full = await w.vo({ units: 3, days: [-60, -30, -1], issuedAt: addDaysIso(today, -70), status: "completed" });
      expect(await w.to(full, "billing_ready")).toEqual({ ok: true });
      const old = await w.vo({ ...UI, days: [-10], issuedAt: addDaysIso(today, -20) });
      const day = addDaysIso(today, -10);
      expect(await w.to(old, "billing_ready", { interruptionNote: "Umzug", distribution: [{ date: day, position: "78100", units: 1 }] })).toEqual({ ok: true });
      await w.q("update prescriptions set price_snapshot = price_snapshot - 'confirmedDistribution' where id = $1", [old]);
      expect(await presc.createBillingBatch(w.auth, [old], { partner: "manual" })).toMatchObject({ error: expect.stringMatching(/bestätigten Leistungen je Behandlungstag/) });
      expect(await presc.createBillingBatch(w.auth, [full], { partner: "manual" })).toMatchObject({ count: 1 });
    });
  });

  describe("Höchstmenge", () => {
    const days = Array.from({ length: 10 }, (_, i) => -100 + i * 10);
    const ten = (kind: string) => ({ kind, units: 10, days, issuedAt: addDaysIso(today, -110), status: "completed" });

    it("10 × 78020 bei Verordnungsart 03: bewusste Bestätigung, nicht gekürzt (519,20 €)", async () => {
      const w = await world();
      const id = await w.vo(ten("03"));
      expect(await w.to(id, "billing_ready")).toMatchObject({ error: expect.stringMatching(/Höchstmenge je Verordnung ist 6/), unitsMax: { units: 10, max: 6 } });
      expect(await w.to(id, "billing_ready", { confirmUnitsMax: true })).toEqual({ ok: true });
      expect(await w.row(id)).toMatchObject({ remedy_cost_cents: 51920 });
      expect((await w.lastAudit(id, "prescription.status")).confirmedUnitsMax).toEqual({ units: 10, max: 6 });
      expect(await presc.createBillingBatch(w.auth, [id], { partner: "manual" })).toMatchObject({ count: 1 });
    });

    it("Verordnungsart 04: kein Hinweis, keine Rückfrage; später auf 03 geändert → der Abrechnungslauf fragt nach", async () => {
      const w = await world();
      const id = await w.vo(ten("04"));
      expect((await w.listed(id)).findings.map((x) => x.code)).not.toContain("units_max");
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      await w.q("update prescriptions set prescription_kind = '03' where id = $1", [id]);
      expect(await presc.createBillingBatch(w.auth, [id], { partner: "manual" })).toMatchObject({ error: expect.stringMatching(/Höchstmenge/) });
    });
  });

  describe("Storno und Rückweg", () => {
    it("mit Behandlungen: Rückfrage und Begründung; zurück „in Behandlung“, Zuzahlung wie vorher", async () => {
      const w = await world();
      const id = await w.vo({ days: [-40, -5], issuedAt: addDaysIso(today, -50) });
      expect(await w.to(id, "cancelled")).toMatchObject({ error: expect.stringMatching(/2 Behandlungen/), cancelDelivered: 2 });
      expect(await w.to(id, "cancelled", { interruptionNote: "Doppelt erfasst" })).toMatchObject({ cancelDelivered: 2 });
      expect(await w.to(id, "cancelled", { confirmDelivered: true })).toMatchObject({ cancelDelivered: 2 });
      expect((await w.row(id)).status).toBe("active");
      expect(await w.to(id, "cancelled", { interruptionNote: "Doppelt erfasst", confirmDelivered: true })).toEqual({ ok: true });
      expect(await w.row(id)).toMatchObject({ status: "cancelled", interruption_note: null });
      // Begründung an der Verordnung, nicht im Protokoll
      expect(JSON.stringify(await w.lastAudit(id, "prescription.status"))).not.toMatch(/Doppelt/);
      expect(await w.to(id, "active")).toMatchObject({ error: expect.stringMatching(/Begründung/) });
      expect(await w.to(id, "active", { interruptionNote: "War doch richtig" })).toEqual({ ok: true });
      const vo = await w.listed(id);
      expect(vo.status).toBe("active");
      expect(vo.history.map((h) => [h.kind, h.note])).toEqual([["cancel", "Doppelt erfasst"], ["restore", "War doch richtig"]]);
      expect(vo.copaymentDue.expectedCents).toBe(4114);
      // die Rücknahme setzt keine neue Frist
      expect((await w.row(id)).reopened_at).toBeNull();
    });

    it("zweimal wieder aufgenommen: beide Begründungen in der Akte, keine im Protokoll", async () => {
      const w = await world();
      const id = await w.vo({ status: "expired", expiredReason: "manual", issuedAt: addDaysIso(today, -5) });
      const expire = () => w.q("update prescriptions set status = 'expired', expired_reason = 'manual' where id = $1", [id]);
      expect(await w.to(id, "open")).toMatchObject({ error: expect.stringMatching(/egründ/) });
      expect((await w.listed(id)).history).toEqual([]);
      expect(await w.to(id, "open", { interruptionNote: "Krankenhaus wegen Fußwunde" })).toMatchObject({ ok: true });
      expect(await w.lastAudit(id, "prescription.status")).toEqual({ from: "expired", to: "open", reopen: true, noted: true, expiredReason: "manual" });
      await expire();
      expect(await w.to(id, "open", { interruptionNote: "Kasse hat zugestimmt" })).toMatchObject({ ok: true });
      const vo = await w.listed(id);
      expect(vo.history.map((h) => [h.kind, h.note])).toEqual([["reopen", "Krankenhaus wegen Fußwunde"], ["reopen", "Kasse hat zugestimmt"]]);
      expect(vo.reopenedAt).toBe(today);
      expect(legacyReopen(vo)).toBeNull(); // nicht doppelt
      const logs = await w.q("select meta from audit_log where entity_id = $1", [id]);
      expect(JSON.stringify(logs)).not.toMatch(/Krankenhaus|zugestimmt/);
      // Rollen ohne Gesundheitsangaben sehen auch den alten Vermerk nicht
      expect(presc.redact({ ...vo, reopenNote: "alt" })).toMatchObject({ reopenNote: null });
    });

    it("Begründung von früher (nur an der Verordnung) bleibt nach erneuter Wiederaufnahme sichtbar", async () => {
      const w = await world();
      const id = await w.vo({ status: "expired", expiredReason: "manual", issuedAt: addDaysIso(today, -5) });
      await w.q("update prescriptions set reopened_at = '2026-12-01', reopen_note = 'Alter Vermerk' where id = $1", [id]);
      expect(legacyReopen(await w.listed(id))).toEqual({ on: "2026-12-01", note: "Alter Vermerk" });
      expect(await w.to(id, "open", { interruptionNote: "Neuer Vermerk" })).toMatchObject({ ok: true });
      const vo = await w.listed(id);
      expect(vo.history.map((h) => h.note)).toEqual(["Neuer Vermerk"]);
      // reopened_at gehört jetzt zur neuen Wiederaufnahme – der alte Vermerk steht ohne Datum
      expect(legacyReopen(vo)).toEqual({ on: null, note: "Alter Vermerk" });
    });

    it("ohne Behandlung: stornieren und mit Begründung zurück auf „offen“; abgelaufene Frist bleibt abgelaufen", async () => {
      const w = await world();
      const id = await w.vo({ issuedAt: addDaysIso(today, -5) });
      expect(await w.to(id, "cancelled")).toEqual({ ok: true });
      expect(await w.to(id, "open", { interruptionNote: "Falsche Person gewählt" })).toEqual({ ok: true });
      expect((await w.listed(id)).status).toBe("open");
      const late = await w.vo({ status: "cancelled" });
      await w.to(late, "open", { interruptionNote: "Versehentlich storniert" });
      expect((await w.listed(late)).status).toBe("expired");
    });
  });

  describe("Erbrachtes abrechnen nach Fristablauf", () => {
    it("2 von 6 erbracht: abrechnungsreif mit Vermerk, 103,84 € und 20,38 € Zuzahlung; Zurücknehmen → wieder abgelaufen", async () => {
      const w = await world();
      const id = await w.vo({ days: [-130, -95] });
      expect((await w.listed(id)).status).toBe("expired");
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      expect(await w.row(id)).toMatchObject({ status: "billing_ready", remedy_cost_cents: 10384, copayment_cents: 2038, interruption_note: "Frist überschritten – nur erbrachte Behandlungen abgerechnet" });
      expect(await w.to(id, "completed")).toEqual({ ok: true });
      expect(await w.row(id)).toMatchObject({ status: "expired", expired_reason: "interrupted", interruption_note: null });
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      expect(await presc.createBillingBatch(w.auth, [id], { partner: "manual" })).toMatchObject({ count: 1 });
      const none = await w.vo({ status: "expired", expiredReason: "start_missed" });
      expect(await w.to(none, "billing_ready")).toMatchObject({ error: expect.stringMatching(/Ohne erbrachte Einheit/) });
    });
  });

  describe("Angaben nach der ersten Behandlung berichtigen", () => {
    const base = { units: 2, days: [-40, -5], issuedAt: "2026-10-26", status: "completed" };

    it("falsches Kassen-IK: war Sackgasse, jetzt mit Begründung änderbar und danach abrechnungsreif", async () => {
      const w = await world();
      const wrong = { ...base, insurerIk: "109911115" };
      const id = await w.vo(wrong);
      expect(await w.to(id, "billing_ready")).toMatchObject({ error: expect.stringMatching(/Noch nicht abrechnungsreif/) });
      const fix = (o: Record<string, unknown>) => presc.savePrescription(w.auth, w.input({ id, units: 2, issuedAt: base.issuedAt, ...o }));
      expect(await fix({})).toMatchObject({ error: expect.stringMatching(/begründen/) });
      expect(await fix({ correctionNote: "IK falsch abgetippt" })).toMatchObject({ error: expect.stringMatching(/IK der Krankenkasse: Das darf .* nur die Ärztin/) });
      expect(await fix({ correctionNote: "IK falsch abgetippt", correctionBasis: "doctor", doctorChangedOn: addDaysIso(today, 1) })).toMatchObject({ error: expect.stringMatching(/zwischen Ausstellung und heute/) });
      expect(await fix({ correctionNote: "IK falsch abgetippt", correctionBasis: "typo" })).toMatchObject({ id });
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      expect((await w.listed(id)).history).toEqual([expect.objectContaining({ kind: "correction", note: "IK falsch abgetippt", values: [{ key: "insurerIk", label: "IK der Krankenkasse", old: "109911115", new: "109911114" }], typo: true })]);
      // Protokoll: Feldnamen, weder Werte noch Begründung
      const log = await w.lastAudit(id, "prescription.update");
      expect(log).toMatchObject({ correction: true, changedFields: ["insurerIk"], typo: true });
      expect(JSON.stringify(log)).not.toMatch(/abgetippt|1099111/);
      // abrechnungsreif bzw. abgerechnet: gesperrt
      expect(await fix({ correctionNote: "Noch einmal", icd10: "E11.75", correctionBasis: "typo" })).toMatchObject({ error: expect.stringMatching(/zurücknehmen/) });
      await presc.createBillingBatch(w.auth, [id], { partner: "manual" });
      expect(await fix({ correctionNote: "Noch einmal", icd10: "E11.75", correctionBasis: "typo" })).toMatchObject({ error: expect.stringMatching(/nicht mehr änderbar/) });
    });

    it("Position 78020 → 78010 ärztlich geändert: Preisstand entfällt, quittierte 20,38 € sind 3,16 € zu viel", async () => {
      const w = await world();
      const id = await w.vo(base);
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      expect(await w.receipt(id)).toMatchObject({ amountCents: 2038 });
      await w.to(id, "completed");
      const on = addDaysIso(today, -2);
      const res = await presc.savePrescription(w.auth, w.input({ id, units: 2, issuedAt: base.issuedAt, positions: [{ position: "78010", label: "klein", units: 2 }], correctionNote: "Ärztin hat geändert", correctionBasis: "doctor", doctorChangedOn: on }));
      // 2 × 3,61 € + 10 € = 17,22 €
      expect(res).toMatchObject({ warnings: expect.arrayContaining([expect.stringMatching(/Überzahlt: 3,16/)]) });
      expect(await w.row(id)).toMatchObject({ price_snapshot: null, remedy_cost_cents: null, copayment_cents: 1722, status: "completed" });
      expect(await w.lastAudit(id, "prescription.update")).toMatchObject({ doctorChangedOn: on, previousSnapshot: { copaymentCents: 2038 } });
      expect((await w.listed(id)).copaymentDue).toMatchObject({ expectedCents: 1722, overpaidCents: 316 });
    });

    it("Einheiten: nicht unter erbrachte; mehr Einheiten → läuft weiter; ohne Behandlung bleibt es beim normalen Bearbeiten", async () => {
      const w = await world();
      const id = await w.vo(base);
      const fix = (units: number) => presc.savePrescription(w.auth, w.input({ id, units, issuedAt: base.issuedAt, correctionNote: "Einheiten falsch", correctionBasis: "typo" }));
      expect(await fix(1)).toMatchObject({ error: expect.stringMatching(/schon 2 Einheiten/) });
      expect(await fix(6)).toMatchObject({ id });
      expect((await w.row(id)).status).toBe("active");
      expect(await fix(2)).toMatchObject({ id });
      expect((await w.row(id)).status).toBe("completed");
      const open = await w.vo({ issuedAt: addDaysIso(today, -5) });
      expect(await presc.savePrescription(w.auth, w.input({ id: open, issuedAt: addDaysIso(today, -5), icd10: "E11.75" }))).toMatchObject({ id: open });
    });
  });

  describe("Berichtigung: alter und neuer Wert bleiben erhalten", () => {
    const base = { units: 2, days: [-40, -5], issuedAt: "2026-10-26", status: "completed" };
    const changes = (w: Awaited<ReturnType<typeof world>>, id: string) =>
      w.q<{ id: string; kind: string; note: string | null; values: { key: string; old: unknown; new: unknown }[]; created_by: string; created_at: Date }>("select * from prescription_changes where prescription_id = $1 order by created_at, id", [id]);

    it("Diagnose berichtigt: alt, neu, Person, Zeit und Grund in eigener Tabelle, unveränderbar, nicht im Protokoll", async () => {
      const w = await world();
      const id = await w.vo(base);
      expect(await presc.savePrescription(w.auth, w.input({ id, units: 2, issuedAt: base.issuedAt, icd10: "E11.75", correctionNote: "Code falsch abgetippt", correctionBasis: "typo" }))).toMatchObject({ id });
      const [c, ...more] = await changes(w, id);
      expect(more).toEqual([]);
      expect(c).toMatchObject({ kind: "correction", note: "Code falsch abgetippt", typo: true, created_by: w.user, values: [{ key: "icd10", old: "E11.74", new: "E11.75" }] });
      expect(c.created_at).toBeInstanceOf(Date);
      expect(JSON.stringify(await w.q("select meta from audit_log"))).not.toMatch(/E11\.7|abgetippt/);
      expect((await w.listed(id)).history).toEqual([expect.objectContaining({ kind: "correction", by: "Test", note: "Code falsch abgetippt", values: [expect.objectContaining({ label: "ICD-10", old: "E11.74", new: "E11.75" })] })]);
      // Praxis-Rolle: weder ändern noch löschen; andere Praxis sieht nichts
      for (const sql of ["update prescription_changes set note = 'anders'", "delete from prescription_changes", "truncate prescription_changes"]) await expect(w.q(sql), sql).rejects.toThrow();
      const other = await world();
      expect(await other.q("select 1 from prescription_changes")).toEqual([]);
      const insert = "insert into prescription_changes (organization_id, prescription_id, patient_id, kind, note, created_by) values ($1,$2,$3,'cancel','direkt eingetragen',$4)";
      await expect(other.q(insert, [other.org, id, other.patient, other.user])).rejects.toThrow();
      const patient2 = await fx.patient(w.org, { lastName: "Andere", firstName: "Person" });
      await expect(w.q(insert, [w.org, id, patient2, w.user])).rejects.toThrow(/passt nicht/);
    });

    it("nach „Korrektur nötig“: alt und neu mit der Begründung des Korrekturvermerks, auch bei der Verordnungsart", async () => {
      const w = await world();
      const gkv = await import("./gkv-billing");
      const id = await w.vo(base);
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      await presc.createBillingBatch(w.auth, [id], { partner: "manual" });
      expect(await gkv.markCorrectionNeeded(w.auth, { prescriptionId: id, patientId: w.patient, reason: "Diagnose von der Kasse beanstandet" })).toHaveProperty("id");
      expect(await presc.savePrescription(w.auth, w.input({ id, units: 2, issuedAt: base.issuedAt, icd10: "E11.75" }))).toMatchObject({ id });
      expect(await gkv.saveBillingDetails(w.auth, gkv.billingDetailsInput.parse({ id, patientId: w.patient, prescriptionKind: "04" }))).toEqual({ ok: true });
      expect((await changes(w, id)).map((c) => [c.kind, c.note, c.values.map((v) => [v.key, v.old, v.new])])).toEqual([
        ["correction", "Diagnose von der Kasse beanstandet", [["icd10", "E11.74", "E11.75"]]],
        ["billing_details", "Diagnose von der Kasse beanstandet", [["prescriptionKind", "03", "04"]]],
      ]);
      // vorgesehener Weg: erneut abrechnungsreif, neuer Lauf
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      expect(await presc.createBillingBatch(w.auth, [id], { partner: "manual" })).toMatchObject({ count: 1 });
      expect((await w.row(id)).status).toBe("billed");
    });

    it("Foto der Verordnung getauscht: zählt als Änderung, altes Foto bleibt nachvollziehbar", async () => {
      const w = await world();
      const id = await w.vo(base);
      const photo = async (n: string) => (await w.q<{ id: string }>("insert into media (organization_id, patient_id, kind, purpose, storage_key, mime, size_bytes, sha256, uploaded_by) values ($1,$2,'photo','prescription',$3,'image/jpeg',3,'x',$4) returning id", [w.org, w.patient, `${w.org}/${n}`, w.user]))[0].id;
      const [a, b] = [await photo("a"), await photo("b")];
      const save = (o: Record<string, unknown>) => presc.savePrescription(w.auth, w.input({ id, units: 2, issuedAt: base.issuedAt, ...o }));
      expect(await save({ scanMediaId: a })).toMatchObject({ error: expect.stringMatching(/begründen/) });
      expect(await save({ scanMediaId: a, correctionNote: "Foto fehlte" })).toMatchObject({ id });
      expect(await save({ scanMediaId: b, correctionNote: "Besser lesbar" })).toMatchObject({ id });
      expect((await changes(w, id)).map((c) => c.values)).toEqual([[expect.objectContaining({ key: "scanMediaId", old: null, new: a })], [expect.objectContaining({ key: "scanMediaId", old: a, new: b })]]);
      expect(await save({ scanMediaId: b, correctionNote: "Noch einmal" })).toMatchObject({ error: expect.stringMatching(/nichts geändert/) });
    });

    it("Storno und Rücknahme stehen mit Grund in der Tabelle; ohne Behandlung bleibt die Person löschbar", async () => {
      const w = await world();
      const id = await w.vo({ issuedAt: addDaysIso(today, -5) });
      expect(await w.to(id, "cancelled")).toEqual({ ok: true });
      expect(await w.to(id, "open", { interruptionNote: "Falsche Person gewählt" })).toEqual({ ok: true });
      expect((await changes(w, id)).map((c) => [c.kind, c.note, c.created_by])).toEqual([["cancel", null, w.user], ["restore", "Falsche Person gewählt", w.user]]);
      expect(JSON.stringify((await w.row(id)).import_data ?? null)).not.toMatch(/Falsche Person/);
      expect(await w.q("select podo_delete_patient($1) as ok", [w.patient])).toEqual([{ ok: true }]);
      expect(await w.q("select 1 from prescription_changes")).toEqual([]);
    });
  });

  describe("Schon abgerechnet: nur über „Korrektur nötig“", () => {
    it("billed → Korrektur nötig → abrechnungsreif → weder zurücknehmen, stornieren noch berichtigen (auch an der App vorbei)", async () => {
      const w = await world();
      const gkv = await import("./gkv-billing");
      const id = await w.vo({ units: 2, days: [-40, -5], issuedAt: "2026-10-26", status: "completed" });
      await w.to(id, "billing_ready");
      await presc.createBillingBatch(w.auth, [id], { partner: "manual" });
      await gkv.markCorrectionNeeded(w.auth, { prescriptionId: id, patientId: w.patient, reason: "Absetzung geprüft" });
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      for (const to of ["completed", "expired", "active", "open", "cancelled"]) {
        expect(await w.to(id, to, { interruptionNote: "Versuch über Umweg", confirmDelivered: true }), to).toHaveProperty("error");
        await expect(w.q("update prescriptions set status = $2 where id = $1", [id, to]), to).rejects.toThrow(/schon abgerechnet/);
      }
      await expect(w.q("update prescriptions set billed_at = null where id = $1", [id])).rejects.toThrow(/schon abgerechnet/);
      await expect(w.q("update prescriptions set icd10 = 'E11.75' where id = $1", [id])).rejects.toThrow(/schon abgerechnet/);
      expect((await w.row(id)).status).toBe("billing_ready");
      // Rückweg und Abschluss ohne Neuabrechnung bleiben möglich
      expect(await w.to(id, "correction_needed")).toEqual({ ok: true });
      expect(await gkv.resolveCorrectionWithoutRebill(w.auth, { prescriptionId: id, patientId: w.patient, note: "Absetzung akzeptiert" })).toEqual({ ok: true });
      expect((await w.row(id)).status).toBe("billed");
    });
  });

  describe("Wiederaufnahme: alter Preisstand gilt nicht mehr", () => {
    const days = { days: [-60, -30], issuedAt: addDaysIso("2026-12-15", -70), status: "expired", expiredReason: "interrupted" };

    it("„Erbrachtes abrechnen“, zurück, wieder aufnehmen: 41,14 € statt 20,38 €, bis zur Quittung", async () => {
      const w = await world();
      const id = await w.vo(days);
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      expect((await w.row(id)).copayment_cents).toBe(2038);
      expect(await w.to(id, "completed")).toEqual({ ok: true });
      expect(await w.to(id, "active", { interruptionNote: "Behandlung geht weiter" })).toEqual({ ok: true });
      expect(await w.row(id)).toMatchObject({ status: "active", price_snapshot: null, remedy_cost_cents: null, copayment_cents: 4114 });
      expect((await w.listed(id)).copaymentDue).toMatchObject({ expectedCents: 4114, openCents: 4114, estimated: true });
      expect(await w.receipt(id)).toMatchObject({ amountCents: 4114 });
    });

    it("ebenso, wenn eine nachgetragene Behandlung die Verordnung weiterlaufen lässt", async () => {
      const w = await world();
      const id = await w.vo(days);
      await w.to(id, "billing_ready");
      await w.to(id, "completed");
      await dbm.withOrg(w.org, (tx) => rec.insertTreatmentRecord(tx, { org: w.org, userId: w.user, role: "owner" as never }, { patientId: w.patient, prescriptionId: id, treatedOn: addDaysIso(today, -1), findings: "Hyperkeratose", servicesText: "Komplexbehandlung" } as never));
      expect(await w.row(id)).toMatchObject({ status: "active", price_snapshot: null, remedy_cost_cents: null, copayment_cents: 4114 });
      expect(await w.receipt(id)).toMatchObject({ amountCents: 4114 });
    });
  });

  describe("Abrechnungsliste: Stand der Zuzahlung", () => {
    it("offen → teilweise → voll quittiert → nach Storno der Quittung wieder offen", async () => {
      const w = await world();
      const id = await w.vo({ units: 2, days: [-40, -5], issuedAt: addDaysIso(today, -50), status: "completed" });
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      const state = async () => (await presc.listRunningPrescriptions(w.auth, ["billing_ready"])).find((r) => r.vo.id === id)!.copaymentState!.replace(/\u00a0/g, " ");
      expect(await state()).toBe("20,38 € (offen)");
      await w.receipt(id, 1000);
      expect(await state()).toBe("20,38 € (noch 10,38 € offen)");
      const rest = await w.receipt(id);
      expect(await state()).toBe("20,38 € ✓");
      if ("error" in rest) throw new Error(rest.error);
      await cop.refundCopaymentReceipt(w.auth, { invoiceId: rest.id, patientId: w.patient, method: "transfer", registerReceiptNo: null, reason: "Falsch gebucht" } as never);
      expect(await state()).toBe("20,38 € (noch 10,38 € offen)");
    });
  });

  describe("Doku ohne Verordnung", () => {
    const doc = (w: Awaited<ReturnType<typeof world>>, o: Record<string, unknown>) =>
      dbm.withOrg(w.org, (tx) => rec.insertTreatmentRecord(tx, { org: w.org, userId: w.user, role: "owner" as never }, { patientId: w.patient, findings: "Hyperkeratose", servicesText: "Komplexbehandlung", ...o } as never));

    it("Behandlungsdatum vor Ausstellungsdatum: Server lehnt mit Grund ab, statt ohne Verordnung zu speichern", async () => {
      const w = await world();
      const id = await w.vo({ issuedAt: addDaysIso(today, -5) });
      await expect(doc(w, { prescriptionId: id, treatedOn: addDaysIso(today, -6) })).rejects.toThrow(/vor dem Ausstellungsdatum/);
      expect(await w.q("select 1 from treatment_records")).toHaveLength(0);
    });

    it("nachträglich zuordnen: zählt überall, Eintrag und Hash unverändert, einmalig, protokolliert ohne Begründung", async () => {
      const w = await world();
      const id = await w.vo({ units: 2, days: [-40], issuedAt: addDaysIso(today, -50) });
      const { id: recordId } = await doc(w, { treatedOn: addDaysIso(today, -5) });
      const before = (await w.q("select * from treatment_records where id = $1", [recordId]))[0];
      const link = (o: Record<string, unknown> = {}) => links.linkRecordToPrescription(w.auth, { recordId, patientId: w.patient, prescriptionId: id, note: "Verordnung vergessen", ...o });
      expect(await link({ note: "x" })).toMatchObject({ error: expect.stringMatching(/begründen/) });
      expect(await link()).toEqual({ ok: true });
      expect((await w.q("select * from treatment_records where id = $1", [recordId]))[0]).toEqual(before);
      const vo = await w.listed(id);
      expect(vo).toMatchObject({ status: "completed", dates: [addDaysIso(today, -40), addDaysIso(today, -5)], signatures: { total: 2, missing: 1 } });
      expect(JSON.stringify(await w.lastAudit(recordId, "record.prescription_link"))).not.toMatch(/vergessen/);
      expect(await link()).toMatchObject({ error: expect.stringMatching(/schon auf eine Verordnung/) });
      await expect(w.q("update record_prescription_links set note = 'anders'")).rejects.toThrow();
      await expect(w.q("delete from record_prescription_links")).rejects.toThrow();
      // Unterschrift nachholen und abrechnen: 2 × 51,92 €
      const sig = await import("./signatures");
      expect(await sig.addSignature(w.auth, { recordId, patientId: w.patient, paperSigned: "on" } as never)).not.toHaveProperty("error");
      expect(await w.to(id, "billing_ready")).toEqual({ ok: true });
      expect((await w.row(id)).remedy_cost_cents).toBe(10384);
      // private Rechnung zur zugeordneten Behandlung: Rückfrage wie bei jeder Verordnungsbehandlung
      await expect(invoice(w, recordId)).rejects.toThrow(/Krankenkasse bezahlt/);
    });

    it("private Zusatzleistung: Zuordnung nach bewusster Bestätigung; 19 % und Belege ohne Leistungstag werden gemeldet", async () => {
      const inv = await import("./invoices");
      for (const o of [{ vatRate: 0, date: true }, { vatRate: 19, date: true }, { vatRate: 0, date: false }]) {
        const w = await world();
        const id = await w.vo({ issuedAt: addDaysIso(today, -20) });
        const day = addDaysIso(today, -5);
        const { id: recordId } = await doc(w, { treatedOn: day });
        const made = (await inv.createInvoice(w.auth, { kind: "invoice", patientId: w.patient, billingContactId: null, issuedAt: today, dueDays: 14, therapeuticConfirmed: true, notes: null, payments: [], ...(o.date ? { serviceDate: day } : {}),
          lines: [{ serviceId: null, treatmentRecordId: null, appointmentId: null, description: "Fußpflege", quantity: 1, factor: 1, unitPriceCents: 3500, vatRate: o.vatRate }] } as never)) as { id: string };
        const link = (privateAck?: string[]) => links.linkRecordToPrescription(w.auth, { recordId, patientId: w.patient, prescriptionId: id, note: "Verordnung vergessen", privateAck });
        const ask = await link();
        expect(ask, JSON.stringify(o)).toMatchObject({ error: expect.stringMatching(/privaten Beleg/), confirm: [{ id: made.id }] });
        expect(await w.q("select 1 from record_prescription_links")).toHaveLength(0);
        expect(await link([`${id}:${made.id}`])).toEqual({ ok: true });
        expect(await w.lastAudit(recordId, "record.prescription_link")).toHaveProperty("confirmedPrivateDocuments");
      }
    });

    it("Pflegeheim-Sammelrechnung und Rechnung aus der Behandlung: zugeordnete Behandlung wird nicht mit 65 € privat vorgeschlagen", async () => {
      const delivery = await import("./invoice-delivery");
      const billing = await import("./appointment-billing");
      const w = await world();
      await w.q("insert into services (organization_id, code, name, price_cents, vat_rate, requires_therapeutic_purpose) values ($1,'PKB','Komplexbehandlung',6500,0,true)", [w.org]);
      const [home] = await w.q<{ id: string }>("insert into billing_contacts (organization_id, kind, name) values ($1,'care_home','Haus Beispiel') returning id", [w.org]);
      await w.q("update patients set care_home_id = $2 where id = $1", [w.patient, home.id]);
      const id = await w.vo({ issuedAt: addDaysIso(today, -20) });
      const day = addDaysIso(today, -5);
      const { id: recordId } = await doc(w, { treatedOn: day });
      const home_ = async () => (await delivery.collectiveSuggestion(w.auth, home.id, day.slice(0, 7)))!;
      const single = async () => (await billing.billingFromSource(w.auth, { recordId })) as unknown as { lines: { unitPriceCents: number }[]; hasPrescription?: boolean };
      expect((await home_()).lines).toMatchObject([{ treatmentRecordId: recordId, unitPriceCents: 6500 }]);
      expect((await single()).lines).toMatchObject([{ unitPriceCents: 6500 }]);
      expect(await links.linkRecordToPrescription(w.auth, { recordId, patientId: w.patient, prescriptionId: id, note: "Verordnung vergessen" })).toEqual({ ok: true });
      expect(await home_()).toMatchObject({ lines: [], insured: 1 });
      expect(JSON.stringify((await single()).lines)).not.toContain("6500");
    });

    it("Speichern nach Verbindungsabbruch wiederholt: Einheit zählt einmal, auch als letzte; Zuordnung bleibt, sonst Hinweis", async () => {
      const { saveTreatmentAction } = await import("@/app/(app)/kunden/[id]/doku/actions");
      const w = await world();
      session.auth = w.auth;
      const send = async (recordId: string, o: Record<string, string>) => {
        const f = new FormData();
        for (const [k, v] of Object.entries({ recordId, patientId: w.patient, findings: "Hyperkeratose", servicesText: "Komplexbehandlung", withoutAppointment: "1", confirm: "on", treatedOn: today, ...o })) f.set(k, v);
        return saveTreatmentAction(undefined, f).catch((e: Error) => e.message);
      };
      const one = await w.vo({ units: 1, issuedAt: addDaysIso(today, -20) });
      const a = crypto.randomUUID();
      const url = expect.stringContaining(`REDIRECT /kunden/${w.patient}/doku/${a}?gespeichert=1`);
      // beide Male gleichzeitig und danach noch einmal, obwohl die Verordnung inzwischen vollständig erbracht ist
      expect(await Promise.all([send(a, { prescriptionId: one, paperSigned: "on" }), send(a, { prescriptionId: one, paperSigned: "on" })])).toEqual([url, url]);
      expect(await send(a, { prescriptionId: one, paperSigned: "on" })).toEqual(url);
      expect(await w.listed(one)).toMatchObject({ status: "completed", dates: [today], signatures: { total: 1, missing: 0 } });
      // anderer Eintrag auf dieselbe Verordnung: weiter gesperrt, nichts gespeichert
      expect(await send(crypto.randomUUID(), { prescriptionId: one })).toMatchObject({ error: expect.any(String) });
      expect(await w.q("select 1 from treatment_records")).toHaveLength(1);

      // zuerst ohne Verordnung gespeichert, zweiter Versuch mit: nicht still verlieren, sondern den Weg nennen
      const two = await w.vo({ units: 2, issuedAt: addDaysIso(today, -20) });
      const b = crypto.randomUUID();
      const day = addDaysIso(today, -3);
      expect(await send(b, { treatedOn: day })).toMatch(/REDIRECT/);
      expect(await send(b, { treatedOn: day, prescriptionId: two })).toEqual({ error: expect.stringMatching(/schon gespeichert.*nachträglich einer Verordnung zuordnen/) });
      expect((await w.listed(two)).dates).toEqual([]);
      const link = () => links.linkRecordToPrescription(w.auth, { recordId: b, patientId: w.patient, prescriptionId: two, note: "Verordnung vergessen" });
      expect(await link()).toEqual({ ok: true });
      expect(await send(b, { treatedOn: day })).toMatch(/REDIRECT/);
      expect(await send(b, { treatedOn: day, prescriptionId: two })).toEqual({ error: expect.not.stringContaining("noch nicht zugeordnet") });
      expect(await link()).toHaveProperty("error");
      expect((await w.listed(two)).dates).toEqual([day]);
    });

    it("privat abgerechnet: Rückfrage; nach Storno des Belegs ohne Rückfrage", async () => {
      const w = await world();
      const id = await w.vo({ issuedAt: addDaysIso(today, -20) });
      const { id: recordId } = await doc(w, { treatedOn: addDaysIso(today, -5) });
      const inv = (await invoice(w, recordId)) as { id: string };
      const link = () => links.linkRecordToPrescription(w.auth, { recordId, patientId: w.patient, prescriptionId: id, note: "Verordnung vergessen" });
      expect(await link()).toMatchObject({ error: expect.stringMatching(/privaten Beleg.*stornieren/) });
      expect(await w.q("select 1 from record_prescription_links")).toHaveLength(0);
      expect((await w.row(id)).status).toBe("open");
      await w.q("update invoices set status = 'cancelled' where id = $1", [inv.id]);
      expect(await link()).toEqual({ ok: true });
      expect((await w.row(id)).status).toBe("active");
    });

    it("nicht möglich: vor Ausstellung, andere Person, abrechnungsreif (auch an der App vorbei)", async () => {
      const w = await world();
      const { id: recordId } = await doc(w, { treatedOn: addDaysIso(today, -10) });
      const late = await w.vo({ issuedAt: addDaysIso(today, -5) });
      const link = (prescriptionId: string, patientId = w.patient) => links.linkRecordToPrescription(w.auth, { recordId, patientId, prescriptionId, note: "Verordnung vergessen" });
      expect(await link(late)).toMatchObject({ error: expect.stringMatching(/vor dem Ausstellungsdatum/) });
      const other = await fx.patient(w.org, { lastName: "Andere", firstName: "Person" });
      expect(await link(late, other)).toMatchObject({ error: expect.stringMatching(/nicht gefunden/) });
      const ready = await w.vo({ units: 2, days: [-40, -5], issuedAt: addDaysIso(today, -50), status: "completed" });
      expect(await w.to(ready, "billing_ready")).toEqual({ ok: true });
      expect(await link(ready)).toHaveProperty("error");
      await expect(w.q("insert into record_prescription_links (organization_id, record_id, patient_id, prescription_id, note, created_by) values ($1,$2,$3,$4,'direkt',$5)", [w.org, recordId, w.patient, ready, w.user])).rejects.toThrow(/keine Behandlung mehr/);
      const options = await dbm.withOrg(w.org, (tx) => links.linkablePrescriptions(tx, w.org, w.patient, addDaysIso(today, -10)));
      expect(options).toEqual([expect.objectContaining({ id: late, reason: expect.stringMatching(/vor dem Ausstellungsdatum/) })]);
    });
  });
});
