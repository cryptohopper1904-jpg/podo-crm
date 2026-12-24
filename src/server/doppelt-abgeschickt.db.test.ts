/**
 * Verbindungsabbruch beim Buchen: Das Formular wird mit derselben Kennung noch einmal abgeschickt (src/server/form-request.ts).
 * Je Vorgang: zweiter und gleichzeitiger Versuch buchen nichts und liefern das erste Ergebnis, geänderte Angaben ergeben eine
 * klare Meldung, der Nummernkreis bleibt lückenlos, ein gescheiterter erster Versuch blockiert den zweiten nicht.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { berlinDateIso } from "@/lib/format";
import { RULES_VERSION } from "@/lib/rules/prescription";
import { addDaysIso } from "@/lib/invoice-math";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

const today = berlinDateIso();
const year = today.slice(0, 4);
const ID = "formular-0001-abcdef";

describe.skipIf(!TEST_DB)("doppelt abgeschickte Formulare", () => {
  const f = fixtures(TEST_DB!);
  let inv: typeof import("./invoices"), kasse: typeof import("./kasse"), copay: typeof import("./copayments");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    delete process.env.TSE_PROVIDER;
    [inv, kasse, copay] = await Promise.all([import("./invoices"), import("./kasse"), import("./copayments")]);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  const world = async () => {
    const org = await f.org({});
    const user = await f.user(org);
    const patient = await f.patient(org);
    await f.asOrg(org, (c) => c.query("update patients set birth_date = '1950-03-01', insurance_type = 'gkv' where id = $1", [patient]));
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false, state: "BB", billingMode: "with_gkv" }, user: { id: user, name: "Test" }, role: "owner", can: () => true } as never;
    const q = <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => f.asOrg(org, async (c) => (await c.query(sql, p)).rows as T[]);
    const count = async (table: string, where = "true") => (await q<{ n: number }>(`select count(*)::int n from ${table} where ${where}`))[0].n;
    const invoice = (o: object = {}, payments: object[] = []) =>
      inv.createInvoice(auth, { kind: "invoice", patientId: patient, therapeuticConfirmed: true, lines: [{ description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: 5000, vatRate: 0 }], payments, ...o } as never);
    const numbers = async (prefix: string) => (await q<{ number: string }>("select number from invoices where number like $1 order by number", [`${prefix}%`])).map((r) => r.number);
    return { org, user, patient, auth, q, count, invoice, numbers };
  };
  /** zwei gleichzeitige und ein späterer Versuch: überall dasselbe Ergebnis */
  const thrice = async <T>(run: () => Promise<T>) => {
    const [a, b] = await Promise.all([run(), run()]);
    const c = await run();
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    return a;
  };

  it("Prüfsumme hängt am Serverschlüssel: Stornogrund lässt sich aus dem Protokoll nicht erraten", async () => {
    const { formRequest } = await import("./form-request");
    const { createHash } = await import("node:crypto");
    const content = { reason: "Tippfehler" };
    const first = formRequest(ID, content)!.fingerprint;
    expect(formRequest(ID, { leer: null, ...content })!.fingerprint).toBe(first);
    expect(first).not.toBe(createHash("sha256").update(JSON.stringify(Object.entries(content))).digest("hex"));
    vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
    expect(formRequest(ID, content)!.fingerprint).not.toBe(first);
    vi.unstubAllEnvs();
  });

  it("Rechnung mit Barzahlung: ein Beleg, eine Zahlung, eine Signatur, keine Lücke im Nummernkreis", async () => {
    const w = await world();
    const run = (o: object = {}) => w.invoice({ requestId: ID, ...o }, [{ method: "cash", amountCents: 5000 }]);
    const r = await thrice(run);
    expect(r).toMatchObject({ totalCents: 5000, paidCents: 5000, status: "paid" });
    expect(await w.count("invoices")).toBe(1);
    expect(await w.count("payments")).toBe(1);
    expect(await w.count("fiscal_transactions")).toBe(1);
    expect(await w.count("audit_log", "action = 'invoice.create'")).toBe(1);
    // „Trotzdem erstellen“ nachgereicht: gleicher Beleg
    expect((await run({ duplicateAck: r.id })).id).toBe(r.id);
    for (const change of [{ notes: "anders" }, { kind: "receipt" }, { lines: [{ description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: 6000, vatRate: 0 }] }])
      await expect(run(change)).rejects.toThrow(new RegExp(`schon der Beleg ${r.number} ausgestellt, mit anderen Angaben`));
    const next = await w.invoice({ requestId: "formular-0002-abcdef" });
    const [n1, n2] = [r.number, next.number].map((n) => Number(n.split("-")[1]));
    expect(n2).toBe(n1 + 1);
  });

  it("gescheiterter erster Versuch: nichts gespeichert, derselbe Versuch gelingt danach", async () => {
    const w = await world();
    await expect(w.invoice({ requestId: ID }, [{ method: "cash", amountCents: 6000 }])).rejects.toThrow();
    const r = await w.invoice({ requestId: ID }, [{ method: "cash", amountCents: 5000 }]);
    expect(r.number.endsWith("-0001")).toBe(true);
  });

  it("Kennung gilt nur in der eigenen Praxis; ohne Kennung bleibt alles wie bisher", async () => {
    const [a, b] = [await world(), await world()];
    const x = await a.invoice({ requestId: ID });
    const y = await b.invoice({ requestId: ID });
    expect(y.id).not.toBe(x.id);
    await a.invoice();
    await a.invoice();
    expect(await a.count("invoices")).toBe(3);
    await expect(a.invoice({ requestId: "kurz" })).rejects.toThrow();
  });

  it("Sammelrechnung mit angerechneter Quittung: zweiter Versuch liefert denselben Beleg", async () => {
    const w = await world();
    const quittung = await w.invoice({ kind: "receipt" }, [{ method: "cash", amountCents: 5000 }]);
    const open = await inv.openReceiptsForPatient(w.auth, w.patient, Number(year));
    expect(open.map((r) => r.id)).toEqual([quittung.id]);
    const lines = open[0].lines.map((l: { description: string; unitPriceCents: number }) => ({ description: l.description, quantity: 1, factor: 1, unitPriceCents: l.unitPriceCents ?? 5000, vatRate: 0 }));
    const r = await thrice(() => w.invoice({ kind: "collective", receiptIds: [quittung.id], lines, requestId: ID }));
    expect(r.receiptCents).toBe(5000);
    expect(await w.count("invoices", "kind = 'collective'")).toBe(1);
  });

  it("Anzahlung ohne Termin: eine Quittung, eine Zahlung", async () => {
    const w = await world();
    const run = (o: object = {}) => inv.createDeposit(w.auth, { patientId: w.patient, description: "Nagelspange", amountCents: 3000, vatRate: 0, method: "cash", requestId: ID, ...o } as never);
    const r = await thrice(run);
    expect(await w.numbers("AZ")).toEqual([r.number]);
    expect(await w.count("payments")).toBe(1);
    await expect(run({ method: "card" })).rejects.toThrow(/mit anderen Angaben/);
  });

  it("Teilzahlung: einmal gebucht, Zahlungsbeleg wieder angeboten; andere Rechnung oder anderer Betrag wird abgelehnt", async () => {
    const w = await world();
    const i = await w.invoice();
    const other = await w.invoice();
    const pay = (cents = 2000, id = i.id, requestId = ID) => inv.addPayments(w.auth, id, [{ method: "cash", amountCents: cents }] as never, { requestId });
    const r = await thrice(pay);
    expect(r).toMatchObject({ paidCents: 2000, status: "partially_paid" });
    expect(r.receipts).toHaveLength(1);
    expect(await w.count("payments")).toBe(1);
    expect(await w.count("payment_receipts")).toBe(1);
    expect(await w.count("fiscal_transactions")).toBe(1);
    await expect(pay(2500)).rejects.toThrow(/schon eine Zahlung gebucht, mit anderen Angaben/);
    await expect(pay(2000, other.id)).rejects.toThrow(/mit anderen Angaben/);
    // nächste Teilzahlung aus einem neuen Formular zählt
    expect((await pay(2000, i.id, "formular-0002-abcdef")).paidCents).toBe(4000);
    // volle Zahlung: der zweite Versuch meldet nicht „kann keine Zahlung erfasst werden“
    expect((await thrice(() => pay(1000, i.id, "formular-0003-abcdef"))).status).toBe("paid");
  });

  it("Storno und Erstattung: ein Stornobeleg, eine Erstattung", async () => {
    const w = await world();
    const i = await w.invoice({}, [{ method: "cash", amountCents: 5000 }]);
    const cancel = (reason = "Test") => inv.cancelInvoice(w.auth, i.id, reason, { requestId: ID });
    const c = await thrice(cancel);
    expect(c).toMatchObject({ originalNumber: i.number, refundCents: 5000 });
    expect(await w.count("invoices", "kind = 'credit_note'")).toBe(1);
    await expect(cancel("anderer Grund")).rejects.toThrow(new RegExp(`Stornobeleg ${c.number}`));
    await expect(inv.cancelInvoice(w.auth, i.id, "Test", { requestId: "formular-0002-abcdef" })).rejects.toThrow(/kann nicht storniert werden/);
    const refund = () => inv.addPayments(w.auth, c.id, [{ method: "cash", amountCents: -2000 }] as never, { requestId: ID });
    await thrice(refund);
    expect((await w.q<{ s: number }>("select sum(amount_cents)::int s from payments"))[0].s).toBe(3000);
  });

  it("Einlage und Entnahme: einmal im Kassenbuch", async () => {
    const w = await world();
    const move = (o: object = {}) => kasse.addCashMovement(w.auth, { kind: "payout", amountCents: 2000, reason: "Briefmarken", requestId: ID, ...o } as never);
    const r = await thrice(move);
    expect(r.amountCents).toBe(-2000);
    expect(await w.count("cash_movements")).toBe(1);
    await expect(move({ kind: "payin" })).rejects.toThrow(/schon 20,00.*im Kassenbuch erfasst, mit anderen Angaben/);
    await move({ requestId: "formular-0002-abcdef" });
    expect(await w.count("cash_movements")).toBe(2);
  });

  it("Tagesabschluss: der zweite Versuch führt zum selben Z-Bon statt zu „bereits abgeschlossen“", async () => {
    const w = await world();
    await w.invoice({}, [{ method: "cash", amountCents: 5000 }]);
    const close = (o: object = {}) => kasse.closeDay(w.auth, { businessDate: today, denominations: { "5000": 1 }, openingCents: 0, shown: { day: today, cents: 5000, entries: 1 }, requestId: ID, ...o } as never);
    const z = await thrice(close);
    expect(z.number).toBe(1);
    expect(await w.count("cash_closings")).toBe(1);
    await expect(close({ denominations: { "1000": 5 } })).rejects.toThrow(/Z-Bon Nr\. 1.*mit anderen Angaben/);
    await expect(close({ requestId: "formular-0002-abcdef" })).rejects.toThrow(/bereits abgeschlossen/);
  });

  describe("Zuzahlung", () => {
    const vo = async (w: Awaited<ReturnType<typeof world>>) =>
      (
        await w.q<{ id: string }>(
          `insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units, status, start_by, positions, frequency_per_week, rules_version, icd10, insurer_ik, insurance_number, insured_status, doctor_lanr, doctor_bsnr, doctor_signed, leitsymptomatik, doctor_name, prescription_kind, prescription_kind_confirmed_at)
           values ($1,$2,$3,'DF',2,'open',($3::date + 28),$4,'1x alle 4-6 Wochen',$5,'E11.74','109911114','A000500015','1','123456601','123456789',true,'c','Dr. Beispiel','03',now()) returning id`,
          [w.org, w.patient, addDaysIso(today, -3), JSON.stringify([{ position: "78020", label: "Podologische Behandlung (groß)", units: 2 }]), RULES_VERSION],
        )
      )[0].id;

    it("Teilbetrag erhalten: eine Quittung; Erstattung: ein Storno, eine Rückzahlung, ein Protokolleintrag", async () => {
      const w = await world();
      const prescriptionId = await vo(w);
      const receipt = (o: object = {}) => copay.createCopaymentReceipt(w.auth, { prescriptionId, patientId: w.patient, amountCents: 500, method: "cash", requestId: ID, ...o } as never);
      const r = await thrice(receipt);
      if ("error" in r) throw new Error(r.error);
      expect(await w.numbers("ZZ")).toEqual([r.number]);
      expect(await receipt({ confirmOverpay: true })).toEqual(r);
      expect(await receipt({ amountCents: 600 })).toEqual({ error: expect.stringMatching(new RegExp(`Zuzahlungsquittung ${r.number} erstellt, mit anderen Angaben`)) });

      const refund = (o: object = {}) => copay.refundCopaymentReceipt(w.auth, { invoiceId: r.id, patientId: w.patient, method: "cash", reason: "Überzahlung", requestId: "formular-0002-abcdef", ...o } as never);
      const back = await thrice(refund);
      expect(back).toMatchObject({ refundedCents: 500, refundError: null });
      expect(await w.count("invoices", "kind = 'credit_note'")).toBe(1);
      expect(await w.count("payments", "amount_cents < 0")).toBe(1);
      expect(await w.count("audit_log", "action = 'prescription.copayment_refund'")).toBe(1);
      expect(await refund({ method: "card" })).toEqual({ error: expect.stringContaining("mit anderen Angaben") });
      expect(await refund({ requestId: "formular-0003-abcdef" })).toEqual({ error: "Die Quittung ist bereits storniert." });
    });

    it("Abbruch zwischen Storno und Erstattung: der zweite Versuch holt die Erstattung nach", async () => {
      const w = await world();
      const prescriptionId = await vo(w);
      const r = await copay.createCopaymentReceipt(w.auth, { prescriptionId, patientId: w.patient, amountCents: 500, method: "cash" } as never);
      if ("error" in r) throw new Error(r.error);
      // Stand nach dem ersten Schritt von refundCopaymentReceipt
      await inv.cancelInvoice(w.auth, r.id, "Erstattung der Zuzahlung: Überzahlung", { requestId: ID, requestContent: { method: "cash", registerReceiptNo: null } });
      const back = await copay.refundCopaymentReceipt(w.auth, { invoiceId: r.id, patientId: w.patient, method: "cash", reason: "Überzahlung", requestId: ID } as never);
      expect(back).toMatchObject({ refundedCents: 500, refundError: null });
      expect(await w.count("payments", "amount_cents < 0")).toBe(1);
    });
  });

  it("die Suche nach der Kennung liest nur Einträge mit Kennung (Teilindex)", async () => {
    const w = await world();
    await w.invoice({ requestId: ID });
    const plan = await f.asOrg(w.org, async (c) => {
      await c.query("set local enable_seqscan = off");
      return (await c.query("explain select entity_id, meta from audit_log where organization_id = $1::uuid and action = 'invoice.create' and at > now() - interval '30 days' and meta ->> 'requestId' = 'x' order by at desc limit 1", [w.org])).rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("audit_org_request");
  });
});
