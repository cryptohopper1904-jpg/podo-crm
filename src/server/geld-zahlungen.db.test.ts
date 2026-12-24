/**
 * Zahlungen je Steuersatz (Migration 0077): Alle Teilzahlungen zusammen ergeben auf den Cent die USt des Belegs, eine
 * Erstattung hebt die Zahlungen auf den Cent auf, und Kasse, Z-Bon und DSFinV-K verwenden dieselben Werte.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { berlinDateIso } from "@/lib/format";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

const f = fixtures(TEST_DB!);
let inv: typeof import("./invoices"), kasse: typeof import("./kasse"), hooks: typeof import("./webhooks");
const today = berlinDateIso();

describe.skipIf(!TEST_DB)("Zahlungen je Steuersatz", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    [inv, kasse, hooks] = await Promise.all([import("./invoices"), import("./kasse"), import("./webhooks")]);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  const setup = async () => {
    const org = await f.org();
    const user = await f.user(org);
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: user, name: "Test" }, can: () => true } as never;
    return { org, auth, patient: await f.patient(org) };
  };
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const invoice = (a: Ctx, lines: [number, number][], extra: object = {}) =>
    inv.createInvoice(a.auth, {
      kind: "invoice",
      patientId: a.patient,
      issuedAt: today,
      therapeuticConfirmed: true,
      lines: lines.map(([cents, vatRate], i) => ({ description: `Leistung ${i + 1}`, quantity: 1, factor: 1, unitPriceCents: cents, vatRate })),
      payments: [],
      ...extra,
    } as never);
  const pay = (a: Ctx, id: string, cents: number, method = "cash") => inv.addPayments(a.auth, id, [{ method, amountCents: cents }] as never);
  const vatOf = (org: string, id: string) => f.asOrg(org, async (c) => (await c.query("select vat_cents::int v from invoices where id = $1", [id])).rows[0].v as number);
  const partsVat = (org: string, ids: string[]) =>
    f.asOrg(org, async (c) => (await c.query("select coalesce(sum((e->>'vatCents')::int), 0)::int v from payments, jsonb_array_elements(vat_parts) e where invoice_id = any($1)", [ids])).rows[0].v as number);

  it("drei Teilzahlungen ergeben zusammen genau die USt der Rechnung – auch im Tagesabschluss", async () => {
    const a = await setup();
    const r = await invoice(a, [[4000, 0], [1999, 19]]);
    for (const c of [1111, 1777, 3111]) await pay(a, r.id, c);
    const vat = await vatOf(a.org, r.id);
    expect(await partsVat(a.org, [r.id])).toBe(vat);
    const o = await kasse.kasseOverview(a.auth);
    expect(o.calc.totals.byVat).toEqual([
      { rate: 19, grossCents: 1999, netCents: 1999 - vat, vatCents: vat },
      { rate: 0, grossCents: 4000, netCents: 4000, vatCents: 0 },
    ]);
  });

  it("viele kleine Teilzahlungen: kein Aufsummieren von Rundungsresten", async () => {
    const a = await setup();
    const r = await invoice(a, [[10_00, 19]]);
    for (let i = 0; i < 9; i++) await pay(a, r.id, 111);
    await pay(a, r.id, 1);
    expect(await partsVat(a.org, [r.id])).toBe(await vatOf(a.org, r.id));
  });

  it("Erstattung nach Storno hebt die USt der Zahlungen genau auf – auch bei Teilzahlung", async () => {
    const a = await setup();
    const r = await invoice(a, [[3333, 19], [2222, 0]]);
    await pay(a, r.id, 1001);
    await pay(a, r.id, 777, "card");
    const cn = await inv.cancelInvoice(a.auth, r.id, "Test");
    await pay(a, cn.id, -500);
    await pay(a, cn.id, -1278);
    expect(await partsVat(a.org, [r.id, cn.id])).toBe(0);
    const o = await kasse.kasseOverview(a.auth);
    expect(o.calc.totals.byVat.every((v) => v.grossCents === 0 && v.vatCents === 0)).toBe(true);
  });

  it("Restzahlung nach Anzahlung: Anzahlung und Rest ergeben zusammen die USt der Rechnung", async () => {
    const a = await setup();
    const d = await inv.createDeposit(a.auth, { patientId: a.patient, description: "Anzahlung", amountCents: 1003, vatRate: 19, method: "cash" } as never);
    const r = await invoice(a, [[2999, 19]], { depositIds: [d.id] });
    await pay(a, r.id, 1996);
    expect(await partsVat(a.org, [d.id, r.id])).toBe(await vatOf(a.org, r.id));
  });

  it("Kartenzahlung über SumUp bekommt denselben Rest", async () => {
    const a = await setup();
    const r = await invoice(a, [[1999, 19], [4000, 0]]);
    await pay(a, r.id, 1111);
    await pay(a, r.id, 1777);
    await hooks.recordProviderPayment(a.org, { invoiceId: r.id, externalRef: `sumup:${r.id}`, amountCents: 3111, method: "card" });
    expect(await partsVat(a.org, [r.id])).toBe(await vatOf(a.org, r.id));
  });

  it("Aufteilung ist nach dem Buchen unveränderlich", async () => {
    const a = await setup();
    const r = await invoice(a, [[1190, 19]]);
    await pay(a, r.id, 1190);
    await expect(f.asOrg(a.org, (c) => c.query("update payments set vat_parts = '[]' where invoice_id = $1", [r.id]))).rejects.toThrow(/unveränderlich/);
  });
});
