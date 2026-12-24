/**
 * Gutscheinverkauf als Beleg (Migration 0077) und der Abgleich eines gemischten Tages: Belege = Zahlungen = Z-Bon =
 * Auswertung = DSFinV-K, jeweils mit Umsatzsteuer – jeder Gutschein zählt genau einmal.
 */
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { berlinDateIso } from "@/lib/format";
import { addDaysIso } from "@/lib/invoice-math";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

const f = fixtures(TEST_DB!);
let inv: typeof import("./invoices"), kasse: typeof import("./kasse"), vou: typeof import("./vouchers"), fin: typeof import("./finance"), stats: typeof import("./stats");
const today = berlinDateIso();
const year = Number(today.slice(0, 4));
const until = addDaysIso(today, 365);

/** einfache CSV (;-getrennt, optional in Anführungszeichen) */
const csv = (text: string) => {
  const rows = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => l.split(";").map((c) => c.replace(/^"|"$/g, "")));
  return rows.slice(1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i]])));
};
const cents = (s: string) => Math.round(Number(s.replace(",", ".")) * 100);

describe.skipIf(!TEST_DB)("Gutscheine und Tagesabgleich", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    [inv, kasse, vou, fin, stats] = await Promise.all([import("./invoices"), import("./kasse"), import("./vouchers"), import("./finance"), import("./stats")]);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  const setup = async (settings: object = {}) => {
    const org = await f.org({ settings });
    const user = await f.user(org);
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: user, name: "Test" }, role: "owner", can: () => true } as never;
    return { org, auth, patient: await f.patient(org) };
  };
  type Ctx = Awaited<ReturnType<typeof setup>>;
  type Pay = { method: string; amountCents: number; voucherCode?: string };
  const invoice = (a: Ctx, lines: [number, number][], payments: Pay[] = [], extra: object = {}) =>
    inv.createInvoice(a.auth, {
      kind: "invoice", patientId: a.patient, issuedAt: today, therapeuticConfirmed: true,
      lines: lines.map(([c, vatRate], i) => ({ description: `Leistung ${i + 1}`, quantity: 1, factor: 1, unitPriceCents: c, vatRate })),
      payments, ...extra,
    } as never);
  const sell = (a: Ctx, amountCents: number, o: object = {}) => vou.createVoucher(a.auth, { origin: "sold", amountCents, validUntil: until, purpose: "multi", method: "cash", ...o } as never);
  const q = <T>(a: Ctx, sql: string, p: unknown[] = []) => f.asOrg(a.org, async (c) => (await c.query(sql, p)).rows as T[]);
  const doc = async (a: Ctx, id: string) => (await q<{ number: string; kind: string; status: string; total: number; vat: number; paid: number }>(a, "select number, kind::text, status::text, total_cents::int total, vat_cents::int vat, paid_cents::int paid from invoices where id = $1", [id]))[0];
  const calc = async (a: Ctx) => (await kasse.kasseOverview(a.auth)).calc.totals;
  const revenue = async (a: Ctx) => (await fin.financeOverview(a.auth, year)).revenueYear;

  it("Mehrzweck: Verkauf mit Beleg ohne USt, Umsatz und USt erst bei der Einlösung", async () => {
    const a = await setup();
    const v = await sell(a, 5000);
    expect(v).toMatchObject({ origin: "sold", purpose: "multi", vatRate: null, issuedAt: today });
    expect(await doc(a, v.soldInvoiceId!)).toMatchObject({ number: `GV${year}-0001`, kind: "voucher_sale", status: "paid", total: 5000, vat: 0, paid: 5000 });
    expect(await q(a, "select 1 from fiscal_transactions")).toHaveLength(1);
    expect(await q(a, "select 1 from document_archive")).toHaveLength(1);
    let t = await calc(a);
    expect(t.byMethod.cash).toBe(5000);
    expect(t.byVat).toEqual([]);
    expect(t.businessCases.filter((b) => b.gvTyp !== "DifferenzSollIst")).toEqual([{ gvTyp: "MehrzweckgutscheinKauf", ustKey: 5, grossCents: 5000, netCents: 5000, vatCents: 0 }]);
    expect(await revenue(a)).toBe(0);
    expect((await fin.financeOverview(a.auth, year)).voucherSalesYear).toBe(5000);

    await invoice(a, [[2380, 19]], [{ method: "voucher", amountCents: 2380, voucherCode: v.code }]);
    t = await calc(a);
    expect(t.byVat).toEqual([{ rate: 19, grossCents: 2380, netCents: 2000, vatCents: 380 }]);
    expect(await revenue(a)).toBe(2380);
    expect((await vou.getVoucher(a.auth, v.id))?.balanceCents).toBe(2620);
  });

  it("Einzweck: USt beim Verkauf, bei der Einlösung nicht noch einmal; nur für den passenden Steuersatz", async () => {
    const a = await setup();
    const v = await sell(a, 2380, { purpose: "single", serviceText: "Kosmetische Fußpflege", vatRate: 19 });
    expect(await doc(a, v.soldInvoiceId!)).toMatchObject({ total: 2380, vat: 380 });
    expect((await calc(a)).byVat).toEqual([{ rate: 19, grossCents: 2380, netCents: 2000, vatCents: 380 }]);
    expect(await revenue(a)).toBe(2380);
    await expect(invoice(a, [[2380, 0]], [{ method: "voucher", amountCents: 2380, voucherCode: v.code }])).rejects.toThrow(/nur für Leistungen mit 19 % USt/);
    // gemischte Rechnung: der Gutschein deckt genau die 19-%-Position, der Rest wird bar bezahlt
    const r = await invoice(a, [[4000, 0], [2380, 19]], [{ method: "cash", amountCents: 4000 }, { method: "voucher", amountCents: 2380, voucherCode: v.code }]);
    expect((await calc(a)).byVat).toEqual([
      { rate: 19, grossCents: 2380, netCents: 2000, vatCents: 380 },
      { rate: 0, grossCents: 4000, netCents: 4000, vatCents: 0 },
    ]);
    expect(await revenue(a)).toBe(6380);
    const b = await inv.getInvoice(a.auth, r.id);
    expect(b?.payments.find((p) => p.voucherCode)?.singleVoucherSale).toBe(`GV${year}-0001`);
  });

  it("verschenkt und Altbestand: kein Beleg, Umsatz und USt bei der Einlösung; vor der Übernahme Eingelöstes zählt nicht zum Guthaben", async () => {
    const a = await setup();
    const g = await vou.createVoucher(a.auth, { origin: "gift", amountCents: 2380, validUntil: until, purpose: "single", serviceText: "Pflege" } as never);
    const l = await vou.createVoucher(a.auth, { origin: "legacy", amountCents: 5000, issuedAt: "2025-05-01", validUntil: until, purpose: "multi" } as never);
    expect([g.soldInvoiceId, l.soldInvoiceId, l.issuedAt]).toEqual([null, null, "2025-05-01"]);
    expect(await q(a, "select 1 from invoices")).toHaveLength(0);
    await invoice(a, [[2380, 19]], [{ method: "voucher", amountCents: 2380, voucherCode: g.code }]);
    const t = await calc(a);
    expect(t.byVat).toEqual([{ rate: 19, grossCents: 2380, netCents: 2000, vatCents: 380 }]);
    // auch in den Geschäftsvorfällen bleibt die USt der Leistung stehen
    expect(t.businessCases.reduce((s, b) => s + b.vatCents, 0)).toBe(380);
    expect(await revenue(a)).toBe(2380);
    await q(a, "update vouchers set opening_redeemed_cents = 3000 where id = $1", [l.id]);
    await expect(invoice(a, [[2500, 0]], [{ method: "voucher", amountCents: 2500, voucherCode: l.code }])).rejects.toThrow(/Restguthaben/);
    expect((await vou.listVouchers(a.auth)).totals.outstandingCents).toBe(2000);
  });

  it("Storno des Verkaufs: nur ohne Einlösung, Gutschein danach ungültig, Erstattung hebt alles auf", async () => {
    const a = await setup();
    const v = await sell(a, 5000);
    const r = await invoice(a, [[1190, 19]], [{ method: "voucher", amountCents: 1190, voucherCode: v.code }]);
    await expect(inv.cancelInvoice(a.auth, v.soldInvoiceId!, "Test")).rejects.toThrow(/bereits 11,90.*eingelöst/);
    const c1 = await inv.cancelInvoice(a.auth, r.id, "Test");
    await inv.addPayments(a.auth, c1.id, [{ method: "voucher", amountCents: -1190, voucherCode: v.code }] as never);
    const c2 = await inv.cancelInvoice(a.auth, v.soldInvoiceId!, "Rückgabe");
    expect(c2.refundCents).toBe(5000);
    await expect(inv.addPayments(a.auth, c2.id, [{ method: "voucher", amountCents: -5000, voucherCode: v.code }] as never)).rejects.toThrow(/nicht mit einem Gutschein/);
    await inv.addPayments(a.auth, c2.id, [{ method: "cash", amountCents: -5000 }] as never);
    await expect(invoice(a, [[1000, 0]], [{ method: "voucher", amountCents: 1000, voucherCode: v.code }])).rejects.toThrow(/storniert/);
    const t = await calc(a);
    expect(t.byMethod).toEqual({ cash: 0, voucher: 0 });
    expect(t.businessCases.filter((b) => b.gvTyp !== "DifferenzSollIst").every((b) => b.grossCents === 0 && b.vatCents === 0)).toBe(true);
    expect((await fin.financeOverview(a.auth, year)).voucherSalesYear).toBe(0);
    expect((await vou.listVouchers(a.auth)).totals.outstandingCents).toBe(0);
  });

  it("mit Gutschein Bezahltes geht nur auf denselben Gutschein zurück – nie bar, auch nicht in Teilen", async () => {
    const a = await setup();
    const g = await vou.createVoucher(a.auth, { origin: "gift", amountCents: 5000, validUntil: until, purpose: "multi" } as never);
    const other = await sell(a, 5000);
    const r = await invoice(a, [[7000, 0]], [{ method: "voucher", amountCents: 5000, voucherCode: g.code }, { method: "cash", amountCents: 2000 }]);
    const c = await inv.cancelInvoice(a.auth, r.id, "Test");
    const refund = (list: object[]) => inv.addPayments(a.auth, c.id, list as never);
    const signed = async () => (await q(a, "select 1 from fiscal_transactions")).length;
    const before = await signed();
    for (const method of ["cash", "card", "transfer"]) await expect(refund([{ method, amountCents: -7000 }])).rejects.toThrow(/nur auf diesen Gutschein zurück.*höchstens 20,00/);
    await expect(refund([{ method: "cash", amountCents: -2001 }])).rejects.toThrow(/höchstens 20,00/);
    await expect(refund([{ method: "voucher", amountCents: -5001, voucherCode: g.code }])).rejects.toThrow(/höchstens 50,00/);
    await expect(refund([{ method: "voucher", amountCents: -100, voucherCode: other.code }])).rejects.toThrow(/keine Beträge zurück/);
    expect(await signed()).toBe(before);
    const { voucherRefundsFor } = await import("./voucher-refund");
    expect(await voucherRefundsFor(a.auth, c.id)).toEqual([{ code: g.code, cents: 5000, expired: false }]);
    expect(await voucherRefundsFor(a.auth, r.id)).toEqual([]);
    await refund([{ method: "cash", amountCents: -2000 }]);
    await expect(refund([{ method: "cash", amountCents: -1 }])).rejects.toThrow(/nichts zu erstatten/);
    await refund([{ method: "voucher", amountCents: -5000, voucherCode: g.code }]);
    expect((await vou.getVoucher(a.auth, g.id))?.balanceCents).toBe(5000);
    expect(await doc(a, c.id)).toMatchObject({ status: "paid" });
  });

  it("Einzweck: Bar-Erstattung zuerst blockiert den Gutschein-Anteil nicht, USt hebt sich auf", async () => {
    const a = await setup();
    const v = await sell(a, 2380, { purpose: "single", serviceText: "Pflege", vatRate: 19 });
    const r = await invoice(a, [[4000, 0], [2380, 19]], [{ method: "cash", amountCents: 4000 }, { method: "voucher", amountCents: 2380, voucherCode: v.code }]);
    const c = await inv.cancelInvoice(a.auth, r.id, "Test");
    await inv.addPayments(a.auth, c.id, [{ method: "cash", amountCents: -1500 }] as never);
    await inv.addPayments(a.auth, c.id, [{ method: "cash", amountCents: -2500 }] as never);
    await inv.addPayments(a.auth, c.id, [{ method: "voucher", amountCents: -2380, voucherCode: v.code }] as never);
    expect((await calc(a)).byVat.filter((x) => x.grossCents || x.vatCents)).toEqual([{ rate: 19, grossCents: 2380, netCents: 2000, vatCents: 380 }]);
  });

  it("verschenkt und Altbestand stellt nur die Inhaber:in aus", async () => {
    const a = await setup();
    const staff = { ...(a.auth as object), role: "reception" } as never;
    for (const origin of ["gift", "legacy"]) {
      await expect(vou.createVoucher(staff, { origin, amountCents: 2000, issuedAt: "2025-05-01", validUntil: until, purpose: "multi" } as never)).rejects.toThrow(/nur die Inhaberin/);
    }
    await expect(vou.createVoucher({ ...(a.auth as object), support: {} } as never, { origin: "gift", amountCents: 2000, validUntil: until, purpose: "multi" } as never)).rejects.toThrow(/nur die Inhaberin/);
    expect(await vou.createVoucher(staff, { origin: "sold", amountCents: 2000, validUntil: until, purpose: "multi", method: "cash" } as never)).toMatchObject({ origin: "sold" });
  });

  it("dasselbe Formular doppelt abgeschickt verkauft nur einmal", async () => {
    const a = await setup();
    const requestId = "formular-0001-abcdef";
    const [x, y] = await Promise.all([sell(a, 5000, { requestId }), sell(a, 5000, { requestId })]);
    expect(y).toMatchObject({ id: x.id, code: x.code, saleNumber: x.saleNumber });
    expect(await q(a, "select 1 from payments")).toHaveLength(1);
    expect(await q(a, "select 1 from invoices")).toHaveLength(1);
    expect(await q(a, "select 1 from audit_log where action = 'voucher.create'")).toHaveLength(1);
    const buyer = await f.patient(a.org);
    for (const [cents, change] of [[6000, {}], [5000, { method: "card" }], [5000, { patientId: buyer }], [5000, { validUntil: "2099-12-31" }], [5000, { purpose: "single", serviceText: "Pflege", vatRate: 19 }]] as const)
      await expect(sell(a, cents, { requestId, ...change })).rejects.toThrow(/schon Gutschein .* ausgestellt, mit anderen Angaben/);
    const single = { purpose: "single", serviceText: "Pflege", vatRate: 19, requestId: "formular-0003-abcdef" };
    await sell(a, 1000, single);
    await expect(sell(a, 1000, { ...single, vatRate: 0 })).rejects.toThrow(/mit anderen Angaben/);
    expect(await q(a, "select 1 from payments")).toHaveLength(2);
    expect((await sell(a, 5000, { requestId: "formular-0002-abcdef" })).id).not.toBe(x.id);
  });

  it("Mehrzweck-Beleg: bei Kleinunternehmern kein Hinweis auf spätere Umsatzsteuer", async () => {
    const a = await setup();
    const note = async (id: string) => (await q<{ notes: string }>(a, "select notes from invoices where id = $1", [id]))[0].notes;
    expect(await note((await sell(a, 5000)).soldInvoiceId!)).toMatch(/gegebenenfalls erst bei der Einlösung/);
    await q(a, "update organizations set small_business = true where id = $1", [a.org]);
    const small = await note((await sell(a, 5000)).soldInvoiceId!);
    expect(small).toMatch(/Umsatzsteuer wird nicht ausgewiesen/);
    expect(small).not.toMatch(/gegebenenfalls/);
  });

  it("verkaufte Gutscheine sind in der Datenbank unveränderlich", async () => {
    const a = await setup();
    const v = await sell(a, 5000);
    for (const sql of ["update vouchers set amount_cents = 9900 where id = $1", "update vouchers set purpose = 'single' where id = $1", "update vouchers set valid_until = '2099-12-31' where id = $1", "update vouchers set opening_redeemed_cents = 100 where id = $1", "delete from vouchers where id = $1"])
      await expect(q(a, sql, [v.id])).rejects.toThrow(/Verkaufte Gutscheine/);
    await q(a, "update vouchers set note = 'neu' where id = $1", [v.id]);
    const g = await vou.createVoucher(a.auth, { origin: "gift", amountCents: 2000, validUntil: until, purpose: "multi" } as never);
    await expect(q(a, "update vouchers set opening_redeemed_cents = -100 where id = $1", [g.id])).rejects.toThrow(/vouchers_opening_redeemed_nonneg/);
  });

  it("Einzweck über 250 € nur mit Käufer:in; Zahlart Pflicht; eigene Praxiskasse nur Vermerk", async () => {
    const a = await setup({ externalCashRegister: true });
    await expect(sell(a, 30000, { purpose: "single", serviceText: "Fußpflege", vatRate: 19 })).rejects.toThrow(/Über 250 €/);
    await expect(sell(a, 3000, { method: undefined })).rejects.toThrow(/Zahlart/);
    await sell(a, 30000, { purpose: "single", serviceText: "Fußpflege", vatRate: 19, patientId: a.patient, registerReceiptNo: "4711" });
    expect(await q(a, "select register, external_ref from payments")).toEqual([{ register: "external", external_ref: "praxiskasse:4711" }]);
    expect((await calc(a)).byMethod).toEqual({});
  });

  it("gemischter Tag: Belege = Zahlungen = Z-Bon = Auswertung = Statistik = DSFinV-K inklusive USt", async () => {
    const a = await setup();
    await invoice(a, [[6500, 0], [3333, 19]], [{ method: "cash", amountCents: 9833 }]);
    const parts = await invoice(a, [[4000, 0], [1999, 19], [1070, 7]]);
    for (const [method, amountCents] of [["cash", 1111], ["card", 1777], ["cash", 4181]] as const) await inv.addPayments(a.auth, parts.id, [{ method, amountCents }] as never);
    // Storno einer teilbezahlten Rechnung mit Erstattung in zwei Schritten
    const gone = await invoice(a, [[3333, 19], [2222, 0]], [{ method: "cash", amountCents: 1001 }, { method: "card", amountCents: 777 }]);
    const storno = await inv.cancelInvoice(a.auth, gone.id, "Test");
    await inv.addPayments(a.auth, storno.id, [{ method: "cash", amountCents: -500 }] as never);
    await inv.addPayments(a.auth, storno.id, [{ method: "card", amountCents: -1278 }] as never);
    // Gutscheine: Mehrzweck verkauft und teilweise eingelöst, Einzweck verkauft und eingelöst, verschenkt, storniert
    const multi = await sell(a, 5000);
    await invoice(a, [[2999, 19]], [{ method: "voucher", amountCents: 1501, voucherCode: multi.code }, { method: "cash", amountCents: 1498 }]);
    const single = await sell(a, 2380, { purpose: "single", serviceText: "Kosmetik", vatRate: 19, method: "card" });
    await invoice(a, [[3000, 0], [2380, 19]], [{ method: "cash", amountCents: 3000 }, { method: "voucher", amountCents: 2380, voucherCode: single.code }]);
    const gift = await vou.createVoucher(a.auth, { origin: "gift", amountCents: 1000, validUntil: until, purpose: "multi" } as never);
    await invoice(a, [[1000, 19]], [{ method: "voucher", amountCents: 1000, voucherCode: gift.code }]);
    const back = await sell(a, 3000);
    await inv.addPayments(a.auth, (await inv.cancelInvoice(a.auth, back.soldInvoiceId!, "Rückgabe")).id, [{ method: "cash", amountCents: -3000 }] as never);
    // Anzahlung und Schlussrechnung
    const dep = await inv.createDeposit(a.auth, { patientId: a.patient, description: "Anzahlung Kosmetik", amountCents: 1111, vatRate: 19, method: "cash" } as never);
    await invoice(a, [[5950, 19]], [{ method: "cash", amountCents: 4839 }], { depositIds: [dep.id] });

    // 1) Belege: alle Positionen je Steuersatz (Storno negativ), ohne Mehrzweckverkauf; Anzahlung nur einmal; der mit dem
    //    verkauften Einzweckgutschein bezahlte Teil steht schon auf dem Verkaufsbeleg
    const docs = await q<{ rate: number; gross: number; vat: number }>(
      a,
      `select l.vat_rate::int rate, sum(l.total_cents)::int gross from invoice_lines l join invoices i on i.id = l.invoice_id
       where not exists (select 1 from vouchers v where v.purpose = 'multi' and v.sold_invoice_id in (i.id, i.cancels_invoice_id)) group by 1`,
    );
    const docVat = (await q<{ v: number }>(a, "select sum(vat_cents)::int v from invoices"))[0].v;
    const depVat = (await doc(a, dep.id)).vat;
    const singleVat = (await doc(a, single.soldInvoiceId!)).vat;
    const want = {
      gross: docs.reduce((s, d) => s + d.gross, 0) - 1111 - 2380,
      vat: docVat - depVat - singleVat,
      byRate: Object.fromEntries(docs.map((d) => [d.rate, d.gross - (d.rate === 19 ? 1111 + 2380 : 0)])),
    };

    // 2) Zahlungen mit festgeschriebener Steueraufteilung
    const [pay] = await q<{ gross: number; vat: number }>(
      a,
      `select sum((e->>'grossCents')::int)::int gross, sum((e->>'vatCents')::int)::int vat from payments p, jsonb_array_elements(p.vat_parts) e
       where not exists (select 1 from invoices i join vouchers v on v.sold_invoice_id in (i.id, i.cancels_invoice_id) where i.id = p.invoice_id and v.purpose = 'multi')
         and not exists (select 1 from vouchers v where v.id = p.voucher_id and v.origin = 'sold' and v.purpose = 'single')`,
    );
    expect(pay).toEqual({ gross: want.gross, vat: want.vat });

    // 3) Z-Bon
    const soll = await kasse.expectedCash(a.auth, today);
    const z = await kasse.closeDay(a.auth, { businessDate: today, denominations: { "1": soll.expectedWithoutOpeningCents }, openingCents: 0 } as never);
    expect(z.differenceCents).toBe(0);
    expect(Object.fromEntries(z.totals.byVat.map((v) => [v.rate, v.grossCents]))).toEqual(want.byRate);
    expect(z.totals.byVat.reduce((s, v) => s + v.vatCents, 0)).toBe(want.vat);
    const [cash] = await q<{ c: number; k: number }>(a, "select sum(amount_cents) filter (where method = 'cash')::int c, sum(amount_cents) filter (where method = 'card')::int k from payments");
    expect([z.countedCashCents, z.totals.byMethod.card]).toEqual([cash.c, cash.k]);

    // 4) Auswertung und Statistik
    const o = await fin.financeOverview(a.auth, year);
    expect(o.revenueYear).toBe(want.gross);
    expect(o.voucherSalesYear).toBe(5000);
    const s = await stats.salesStats(a.auth, { from: `${year}-01-01`, to: `${year}-12-31`, until: `${year}-12-31`, days: 365 } as never);
    expect(s.revenueTotal).toBe(want.gross);

    // 5) DSFinV-K: Geschäftsvorfälle ohne Einlösungs-Gegenposition = Umsatz; Zahlwege = Zahlungen; USt gleich
    const ex = await kasse.buildDsfinvkExport(a.auth, today, today);
    const zip = await JSZip.loadAsync(Object.values(ex).find((v) => v instanceof Uint8Array) as Uint8Array);
    const cases = csv(await zip.file("businesscases.csv")!.async("string"));
    const sum = (types: string[], col: string) => cases.filter((c) => types.includes(c.GV_TYP)).reduce((x, c) => x + cents(c[col]), 0);
    const col = { gross: "Z_UMS_BRUTTO", vat: "Z_UST" };
    const taxed = ["Umsatz", "AnzahlungEinstellung", "EinzweckgutscheinKauf", "EinzweckgutscheinEinloesung"];
    expect(sum(taxed, col.gross)).toBe(want.gross);
    expect(sum(taxed, col.vat)).toBe(want.vat);
    expect(cases.reduce((x, c) => x + cents(c[col.vat]), 0)).toBe(want.vat);
    expect(sum(["MehrzweckgutscheinKauf"], col.gross)).toBe(5000);
    expect(sum(["MehrzweckgutscheinEinloesung"], col.gross)).toBe(-2501);
    const means = csv(await zip.file("payment.csv")!.async("string"));
    expect(means.reduce((x, m) => x + cents(m.Z_ZAHLART_BETRAG), 0)).toBe(cash.c + cash.k);
    // jeder Bon geht auf: Positionen = Zahlwege
    expect(cases.reduce((x, c) => x + cents(c[col.gross]), 0)).toBe(cash.c + cash.k);
  }, 60_000);
});
