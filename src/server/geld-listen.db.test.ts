/** Summen von Listen rechnen über alle Treffer; offene Erstattungen mindern keine Forderungen (echte DB, erfundene Daten). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { berlinDateIso } from "@/lib/format";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

describe.skipIf(!TEST_DB)("Listen und Summen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let inv: typeof import("./invoices"), pts: typeof import("./patients"), vou: typeof import("./vouchers");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    [inv, pts, vou] = await Promise.all([import("./invoices"), import("./patients"), import("./vouchers")]);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });
  const setup = async () => {
    const org = await f.org();
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: await f.user(org), name: "Test" }, role: "owner", can: () => true } as never;
    return { org, auth, patient: await f.patient(org) };
  };
  const invoice = (a: Awaited<ReturnType<typeof setup>>, cents: number, payments: object[] = []) =>
    inv.createInvoice(a.auth, { kind: "invoice", patientId: a.patient, therapeuticConfirmed: true, lines: [{ description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: cents, vatRate: 0 }], payments } as never);

  it("Rechnungsliste: gekürzte Anzeige, volle Summen; offen und zu erstatten getrennt", async () => {
    const a = await setup();
    await invoice(a, 5000);
    await invoice(a, 7000, [{ method: "cash", amountCents: 1000 }]);
    const paid = await invoice(a, 3000, [{ method: "cash", amountCents: 3000 }]);
    await inv.cancelInvoice(a.auth, paid.id, "Test"); // 30 € noch zu erstatten
    const want = { count: 4, totalCents: 12000, paidCents: 4000, openCents: 11000, refundCents: 3000 };
    const all = await inv.listInvoices(a.auth, { filter: "all" });
    expect(all).toMatchObject({ truncated: false, totals: want });
    const cut = await inv.listInvoices(a.auth, { filter: "all", limit: 2 });
    expect(cut.rows).toHaveLength(2);
    expect(cut).toMatchObject({ truncated: true, totals: want });
    expect((await inv.listInvoices(a.auth, { filter: "open" })).totals).toMatchObject({ openCents: 11000, refundCents: 3000 });
    // Patientenliste und Akte rechnen gleich
    expect((await pts.listPatients(a.auth)).rows[0].openCents).toBe(11000);
    expect(await pts.getPatient(a.auth, a.patient)).toMatchObject({ openCents: 11000, refundCents: 3000, revenueCents: 4000 });
  });

  it("Summen der Rechnungsliste lesen jede Zahlung nur einmal – auch ohne aktuelle Tabellenstatistik", async () => {
    const a = await setup();
    const n = 1500;
    await f.asOrg(a.org, async (c) => {
      await c.query("insert into invoices (organization_id, patient_id, status, kind, total_cents, paid_cents, number, issued_at) select $1, $2, 'paid', 'invoice', 5000, 5000, 'L' || g, '2026-05-01' from generate_series(1, $3::int) g", [a.org, a.patient, n]);
      await c.query("insert into payments (organization_id, invoice_id, method, amount_cents, vat_parts) select $1, id, 'transfer', 5000, '[]' from invoices where organization_id = $1", [a.org]);
    });
    const { Client } = await import("pg");
    const spy = vi.spyOn(Client.prototype, "query");
    const r = await inv.listInvoices(a.auth, { filter: "all" });
    const seen = spy.mock.calls.map((c) => c as unknown as [string | { text: string }, unknown[]?]).map(([q, v]) => ({ text: typeof q === "string" ? q : q.text, values: v ?? [] }));
    spy.mockRestore();
    expect(r.totals).toMatchObject({ count: n, totalCents: n * 5000, paidCents: n * 5000 });
    type Node = { "Actual Rows": number; "Actual Loops": number; "Rows Removed by Filter"?: number; "Rows Removed by Join Filter"?: number; Plans?: Node[] };
    // größte Zahl gelesener Zeilen in einem Schritt (Zeilen × Durchläufe, samt verworfener)
    const read = (x: Node): number =>
      Math.max(x["Actual Loops"] * (x["Actual Rows"] + (x["Rows Removed by Filter"] ?? 0) + (x["Rows Removed by Join Filter"] ?? 0)), ...(x.Plans ?? []).map(read));
    const sums = seen.filter((q) => /^select/.test(q.text) && q.text.includes("sum("));
    expect(sums.some((q) => q.text.includes("payments"))).toBe(true);
    for (const q of sums) {
      const plan = await f.asOrg(a.org, async (c) => (await c.query(`explain (analyze, format json) ${q.text}`, q.values)).rows[0]["QUERY PLAN"][0].Plan as Node);
      expect(read(plan)).toBeLessThan(n * 10);
    }
  });

  it("Gutscheine: Verkauf ist Geldeingang, die Einlösung nicht noch einmal; der Verkauf zählt nicht als Rechnungsbetrag", async () => {
    const a = await setup();
    const v = await vou.createVoucher(a.auth, { origin: "sold", amountCents: 5000, validUntil: `${Number(berlinDateIso().slice(0, 4)) + 2}-12-31`, purpose: "multi", method: "cash", patientId: a.patient } as never);
    await invoice(a, 4000, [{ method: "voucher", amountCents: 4000, voucherCode: v.code }]);
    expect((await inv.listInvoices(a.auth, { filter: "all" })).totals).toEqual({ count: 2, totalCents: 4000, paidCents: 5000, openCents: 0, refundCents: 0 });
    expect((await pts.getPatient(a.auth, a.patient))!.revenueCents).toBe(4000);
    await vou.createVoucher(a.auth, { origin: "gift", amountCents: 2000, validUntil: "2099-12-31", purpose: "multi" } as never);
    expect(await vou.listVouchers(a.auth, { limit: 1 })).toMatchObject({ truncated: true, totals: { outstandingCents: 3000, count: 2, matches: 2 } });
  });

  it("Patientenliste: Statusfilter findet auch Personen hinter der Anzeigegrenze; Gesamtzahl stimmt", async () => {
    const org = await f.org();
    const auth = { organization: { id: org }, user: { id: await f.user(org) }, can: () => true } as never;
    for (const n of ["Aal", "Bär"]) await f.patient(org, { lastName: n });
    const late = await f.patient(org, { lastName: "Zander" });
    const status = (await pts.listPatients(auth)).rows.find((p) => p.id === late)!.status;
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2, now() - interval '3 years', now() - interval '3 years' + interval '30 minutes', 'done')", [org, late]));
    const moved = (await pts.listPatients(auth)).rows.find((p) => p.id === late)!.status;
    expect(moved).not.toBe(status);
    expect((await pts.listPatients(auth, { status: moved, perPage: 1 })).rows.map((p) => p.id)).toEqual([late]);
    const cut = await pts.listPatients(auth, { perPage: 2 });
    expect([cut.rows.length, cut.total]).toEqual([2, 3]);
  });
});
