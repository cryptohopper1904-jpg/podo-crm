/**
 * Übergabe an die Buchhaltung: nie doppelt, Storno nur zum übertragenen Original, Einzweckgutscheine nur einmal.
 * lexoffice ist hier immer eine Attrappe – kein Aufruf nach außen.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const lex = vi.hoisted(() => ({ calls: [] as { body: Record<string, unknown> }[], reply: (() => new Response("{}")) as () => Response | Promise<Response> }));
vi.mock("@/integrations/registry", async (orig) => {
  const m = await orig<typeof import("@/integrations/registry")>();
  const { LexofficeAdapter } = await import("@/integrations/lexoffice/lexoffice");
  const { RateLimiter } = await import("@/integrations/http");
  return {
    ...m,
    getAdapter: () =>
      new LexofficeAdapter({
        apiKey: "attrappe",
        limiter: new RateLimiter(0),
        sleep: async () => undefined,
        fetch: async (_u, i) => {
          lex.calls.push({ body: JSON.parse(String(i?.body)) });
          return lex.reply();
        },
      }),
  };
});

import { berlinDateIso } from "@/lib/format";
import { addDaysIso } from "@/lib/invoice-math";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

const okReply = () => new Response(JSON.stringify({ id: `lx-${lex.calls.length}` }), { status: 200 });

describe.skipIf(!TEST_DB)("Übergabe an die Buchhaltung (DB, Attrappe)", () => {
  const f = fixtures(TEST_DB!);
  let inv: typeof import("./invoices"), acc: typeof import("./accounting"), vou: typeof import("./vouchers");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    [inv, acc, vou] = await Promise.all([import("./invoices"), import("./accounting"), import("./vouchers")]);
  });
  beforeEach(() => {
    lex.calls = [];
    lex.reply = okReply;
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  const setup = async () => {
    const org = await f.org();
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: await f.user(org), name: "Test" }, can: () => true } as never;
    const patient = await f.patient(org);
    const invoice = (lines: [number, number][], payments: object[] = []) =>
      inv.createInvoice(auth, { kind: "invoice", patientId: patient, therapeuticConfirmed: true, lines: lines.map(([c, vatRate], i) => ({ description: `Leistung ${i}`, quantity: 1, factor: 1, unitPriceCents: c, vatRate })), payments } as never);
    const row = (id: string) => f.asOrg(org, async (c) => (await c.query("select external_ref, external_synced_at is not null synced, accounting_state from invoices where id = $1", [id])).rows[0]);
    const reasons = async () => (await acc.accountingChecks(auth)).map((r) => [r.reason, r.id]);
    return { org, auth, patient, invoice, row, reasons };
  };
  const push = (a: { auth: never }, id: string) => acc.pushInvoiceToAccounting(a.auth, id);

  it("Abbruch nach dem Senden: Ausgang unklar, kein stilles Neusenden, Klärung durch die Praxis", async () => {
    const a = await setup();
    const i = await a.invoice([[5000, 0]]);
    lex.reply = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); };
    expect(await push(a, i.id)).toMatchObject({ ok: false, message: expect.stringMatching(/unklar/) });
    expect(await a.row(i.id)).toMatchObject({ synced: false, accounting_state: "unknown" });
    lex.reply = okReply;
    await expect(push(a, i.id)).rejects.toThrow(/unklar/);
    expect(lex.calls).toHaveLength(1);
    expect(await a.reasons()).toEqual([["unknown", i.id]]);

    await acc.resolveAccounting(a.auth, i.id, false);
    await expect(acc.resolveAccounting(a.auth, i.id, true)).rejects.toThrow(/nichts mehr zu klären/);
    expect((await push(a, i.id)).ok).toBe(true);
    expect(await a.row(i.id)).toMatchObject({ synced: true, accounting_state: null, external_ref: "lx-2" });

    const j = await a.invoice([[4000, 0]]);
    lex.reply = () => new Response("", { status: 504 });
    await push(a, j.id);
    await acc.resolveAccounting(a.auth, j.id, true);
    expect(await a.row(j.id)).toMatchObject({ synced: true });
    await expect(push(a, j.id)).rejects.toThrow(/bereits am/);
    expect(lex.calls).toHaveLength(3);
  });

  it("abgelehnt (4xx) bleibt frei; Absturz während des Sendens gilt nach 10 Minuten als unklar", async () => {
    const a = await setup();
    const i = await a.invoice([[5000, 0]]);
    lex.reply = () => new Response("{}", { status: 406 });
    expect(await push(a, i.id)).toMatchObject({ ok: false, message: expect.stringMatching(/fehlgeschlagen/) });
    expect(await a.row(i.id)).toMatchObject({ accounting_state: null });
    await f.asOrg(a.org, (c) => c.query("update invoices set accounting_state='sending', accounting_started_at = now() where id=$1", [i.id]));
    await expect(push(a, i.id)).rejects.toThrow(/wird gerade/);
    await f.asOrg(a.org, (c) => c.query("update invoices set accounting_started_at = now() - interval '11 minutes' where id=$1", [i.id]));
    await expect(push(a, i.id)).rejects.toThrow(/unklar/);
    expect(await a.reasons()).toEqual([["unknown", i.id]]);
    expect(lex.calls).toHaveLength(1);
  });

  it("zwei gleichzeitige Klicks senden genau einmal", async () => {
    const a = await setup();
    const i = await a.invoice([[5000, 0]]);
    lex.reply = async () => { await new Promise((r) => setTimeout(r, 200)); return okReply(); };
    const r = await Promise.allSettled([push(a, i.id), push(a, i.id)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(lex.calls).toHaveLength(1);
  });

  it("Storno nur zum übertragenen Original; fehlendes Storno wird gemeldet", async () => {
    const a = await setup();
    const i = await a.invoice([[5000, 0], [1190, 19]]);
    const c = await inv.cancelInvoice(a.auth, i.id, "Test");
    await expect(push(a, c.id)).rejects.toThrow(/wurde nicht an lexoffice übertragen/);
    expect(await a.reasons()).toEqual([]);
    expect(await push(a, i.id)).toMatchObject({ ok: true, message: expect.stringMatching(/jetzt auch das Storno/) });
    expect(await a.reasons()).toEqual([["storno", c.id]]);
    expect((await push(a, c.id)).ok).toBe(true);
    expect(lex.calls.map((x) => [x.body.type, x.body.totalGrossAmount, x.body.totalTaxAmount])).toEqual([["salesinvoice", 61.9, 1.9], ["salescreditnote", -61.9, -1.9]]);
    expect(await a.reasons()).toEqual([]);
  });

  it("Einzweckgutschein zählt in der Buchhaltung genau einmal, Mehrzweckverkauf gar nicht", async () => {
    const a = await setup();
    const until = addDaysIso(berlinDateIso(), 300);
    const single = await vou.createVoucher(a.auth, { origin: "sold", amountCents: 2380, validUntil: until, purpose: "single", serviceText: "Pflege", vatRate: 19, method: "cash" } as never);
    const multi = await vou.createVoucher(a.auth, { origin: "sold", amountCents: 5000, validUntil: until, purpose: "multi", method: "cash" } as never);
    const sale = async (id: string) => (await f.asOrg(a.org, async (c) => (await c.query("select sold_invoice_id id from vouchers where id=$1", [id])).rows[0])).id as string;
    await expect(push(a, await sale(multi.id))).rejects.toThrow(/Mehrzweckgutscheins/);
    await push(a, await sale(single.id));
    const i = await a.invoice([[2380, 19], [6000, 0]], [{ method: "voucher", amountCents: 1000, voucherCode: single.code }, { method: "voucher", amountCents: 5000, voucherCode: multi.code }]);
    await push(a, i.id);
    const sum = lex.calls.reduce((s, x) => ({ g: s.g + Number(x.body.totalGrossAmount), t: s.t + Number(x.body.totalTaxAmount) }), { g: 0, t: 0 });
    // Gutscheinverkauf 23,80 € + Rechnung 83,80 € − eingelöste 10,00 €
    expect(Math.round(sum.g * 100)).toBe(2380 + 8380 - 1000);
    expect(await a.reasons()).toEqual([]);
    // nach der Übertragung eingelöst: der Anteil steht doppelt → sichtbar
    await inv.addPayments(a.auth, i.id, [{ method: "voucher", amountCents: 400, voucherCode: single.code }] as never);
    expect(await a.reasons()).toEqual([["voucher", i.id]]);
  });

  const sellSingle = (a: Awaited<ReturnType<typeof setup>>) =>
    vou.createVoucher(a.auth, { origin: "sold", amountCents: 2380, validUntil: addDaysIso(berlinDateIso(), 300), purpose: "single", serviceText: "Pflege", vatRate: 19, method: "cash" } as never);

  it("Einzweckgutschein eingelöst, Verkauf nie übertragen: Hinweis in der Meldung und auf der Prüfliste", async () => {
    const a = await setup();
    const v = await sellSingle(a);
    const i = await a.invoice([[2380, 19], [5000, 0]], [{ method: "voucher", amountCents: 2380, voucherCode: v.code }]);
    expect(await a.reasons()).toEqual([]); // noch nichts übertragen, nichts zu prüfen
    expect(await push(a, i.id)).toMatchObject({ ok: true, message: expect.stringMatching(new RegExp(`Verkauf des eingelösten.*${v.saleNumber}.*auch den Verkaufsbeleg übertragen`)) });
    expect(lex.calls[0].body.totalGrossAmount).toBe(50);
    expect(await a.reasons()).toEqual([["voucher_sale", v.soldInvoiceId]]);
    // ganz mit Gutschein bezahlt: nichts zu übertragen, der Verkauf fehlt trotzdem
    const w = await sellSingle(a);
    const full = await a.invoice([[2380, 19]], [{ method: "voucher", amountCents: 2380, voucherCode: w.code }]);
    expect((await push(a, full.id)).message).toMatch(/nichts zu übertragen.*Verkaufsbeleg übertragen/);
    expect((await a.reasons()).map((r) => r[1]).sort()).toEqual([v.soldInvoiceId, w.soldInvoiceId].sort());
    for (const s of [v, w]) await push(a, s.soldInvoiceId!);
    expect(await a.reasons()).toEqual([]);
    expect(lex.calls.reduce((s, x) => s + Math.round(Number(x.body.totalGrossAmount) * 100), 0)).toBe(5000 + 2 * 2380);
  });

  it("Storno eines mit Einzweckgutschein bezahlten Belegs: erst nach der Erstattung, und nur was vom Original drüben steht", async () => {
    const a = await setup();
    const v = await sellSingle(a);
    const refund = (id: string, list: object[]) => inv.addPayments(a.auth, id, list as never);
    // voll mit Gutschein bezahlt: Das Original wurde nie übertragen, also auch das Storno nicht
    const full = await a.invoice([[2380, 19]], [{ method: "voucher", amountCents: 2380, voucherCode: v.code }]);
    const c1 = await inv.cancelInvoice(a.auth, full.id, "Test");
    await expect(push(a, c1.id)).rejects.toThrow(/zuerst die Erstattung auf Gutschein .*23,80/);
    await refund(c1.id, [{ method: "voucher", amountCents: -2380, voucherCode: v.code }]);
    expect(await push(a, c1.id)).toMatchObject({ ok: true, message: expect.stringMatching(/nichts zu übertragen/) });
    expect(lex.calls).toHaveLength(0);
    // teilweise mit Gutschein: übertragen wurde nur der Rest – genau der geht zurück
    const part = await a.invoice([[2380, 19], [5000, 0]], [{ method: "voucher", amountCents: 2380, voucherCode: v.code }]);
    await push(a, part.id);
    const c2 = await inv.cancelInvoice(a.auth, part.id, "Test");
    await expect(push(a, c2.id)).rejects.toThrow(/zuerst die Erstattung/);
    await refund(c2.id, [{ method: "voucher", amountCents: -2380, voucherCode: v.code }]);
    await push(a, c2.id);
    expect(lex.calls.map((x) => [x.body.totalGrossAmount, x.body.totalTaxAmount])).toEqual([[50, 0], [-50, 0]]);
    // erst nach der Übertragung eingelöst: Drüben steht der volle Betrag, also geht er auch voll zurück
    const late = await a.invoice([[2380, 19]]);
    await push(a, late.id);
    await refund(late.id, [{ method: "voucher", amountCents: 2380, voucherCode: v.code }]);
    expect((await a.reasons()).filter((r) => r[0] === "voucher")).toEqual([["voucher", late.id]]);
    const c3 = await inv.cancelInvoice(a.auth, late.id, "Test");
    await refund(c3.id, [{ method: "voucher", amountCents: -2380, voucherCode: v.code }]);
    expect(await push(a, c3.id)).toMatchObject({ ok: true, message: expect.stringMatching(/23,80.*nach der Übertragung/) });
    expect(lex.calls.slice(2).map((x) => x.body.totalGrossAmount)).toEqual([23.8, -23.8]);
    expect((await a.reasons()).filter((r) => r[0] === "voucher")).toEqual([]);
  });

  it("Ausgang unklar, danach Gutschein eingelöst, dann „vorhanden“: Es zählt der gesendete Betrag, nicht der Tag der Klärung", async () => {
    const a = await setup();
    const v = await sellSingle(a);
    const i = await a.invoice([[2380, 19], [5000, 0]]);
    lex.reply = () => new Response("", { status: 504 });
    await push(a, i.id); // gesendet: 73,80
    lex.reply = okReply;
    await inv.addPayments(a.auth, i.id, [{ method: "voucher", amountCents: 2380, voucherCode: v.code }] as never);
    await acc.resolveAccounting(a.auth, i.id, true);
    expect((await a.reasons()).filter((r) => r[0] === "voucher")).toEqual([["voucher", i.id]]);
    const c = await inv.cancelInvoice(a.auth, i.id, "Test");
    await inv.addPayments(a.auth, c.id, [{ method: "voucher", amountCents: -2380, voucherCode: v.code }] as never);
    await push(a, c.id);
    expect(lex.calls.map((x) => x.body.totalGrossAmount)).toEqual([73.8, -73.8]);
  });

  it("nie angerechnete Anzahlung aus einem früheren Monat wird mit ihrer USt gezeigt", async () => {
    const a = await setup();
    const id = await f.asOrg(a.org, async (c) => {
      const r = (await c.query("insert into invoices (organization_id, patient_id, status, kind) values ($1,$2,'draft','deposit') returning id", [a.org, a.patient])).rows[0].id;
      await c.query("insert into invoice_lines (organization_id, invoice_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1,$2,'Anzahlung',11900,11900,19,1)", [a.org, r]);
      await c.query("update invoices set status='paid', number='AZ-TEST', issued_at='2026-01-15', total_cents=11900, net_cents=10000, vat_cents=1900, paid_cents=11900 where id=$1", [r]);
      return r as string;
    });
    expect(await acc.accountingChecks(a.auth)).toEqual([expect.objectContaining({ id, reason: "deposit", vatCents: 1900 })]);
    await expect(push(a, id)).rejects.toThrow(/Anzahlungen werden nicht einzeln/);
    expect(lex.calls).toHaveLength(0);
  });
});
