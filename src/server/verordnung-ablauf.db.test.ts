/**
 * Ablauf einer Verordnung nach der ersten Behandlung gegen PostgreSQL (App-Rolle, RLS aktiv, erfundene Daten): Zuzahlung
 * nur für Erbrachtes, Leistungen je Behandlungstag bestätigen, Höchstmenge, Korrektur der Abrechnungsangaben, Storno mit
 * Rückweg, „Erbrachtes abrechnen“ nach Fristablauf.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
import { berlinToUtc } from "@/lib/format";
import { addDaysIso } from "@/lib/calendar-grid";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

type Position = { position?: string; label: string; units: number };

(TEST_DB ? describe : describe.skip)("Ablauf der Verordnung nach der ersten Behandlung (DB)", () => {
  const fx = fixtures(TEST_DB ?? "");
  let presc: typeof import("./prescriptions");
  let cop: typeof import("./copayments");
  let gb: typeof import("./gkv-billing");
  let dbm: typeof import("@/db");
  let today: string;

  // fester Tag: Preisstand 01.07.2026, Pauschale 10 € (vor dem 01.01.2027)
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
    presc = await import("./prescriptions");
    cop = await import("./copayments");
    gb = await import("./gkv-billing");
    dbm = await import("@/db");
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

    it("vorab 41,14 € quittiert: nach Ablauf 20,76 € überzahlt; ebenso nach Abbruch („abgeschlossen“) und Storno", async () => {
      const w = await world();
      for (const status of ["expired", "completed", "cancelled"]) {
        const id = await w.vo({ days: [-40, -5], issuedAt: addDaysIso(today, -50) });
        expect(await w.receipt(id)).toMatchObject({ amountCents: 4114 });
        await w.q("update prescriptions set status = $2, expired_reason = 'manual' where id = $1", [id, status]);
        expect((await w.listed(id)).copaymentDue, status).toMatchObject({ expectedCents: 2038, openCents: 0, overpaidCents: 2076 });
      }
    });

    it("Storno nach zwei Behandlungen meldet die Überzahlung mit Alter und Befreiung der Person", async () => {
      const w = await world();
      const id = await w.vo({ days: [-40, -5], issuedAt: addDaysIso(today, -50) });
      await w.receipt(id);
      expect(await w.to(id, "cancelled", { interruptionNote: "Doppelt erfasst", confirmDelivered: true })).toMatchObject({ ok: true, warning: expect.stringMatching(/Überzahlt: 20,76/) });
    });
  });
});
