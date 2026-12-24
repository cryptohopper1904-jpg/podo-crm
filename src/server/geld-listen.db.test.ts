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
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: await f.user(org), name: "Test" }, can: () => true } as never;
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
    expect((await pts.listPatients(a.auth))[0].openCents).toBe(11000);
    expect(await pts.getPatient(a.auth, a.patient)).toMatchObject({ openCents: 11000, refundCents: 3000, revenueCents: 4000 });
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
    const status = (await pts.listPatients(auth)).find((p) => p.id === late)!.status;
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2, now() - interval '3 years', now() - interval '3 years' + interval '30 minutes', 'done')", [org, late]));
    const moved = (await pts.listPatients(auth)).find((p) => p.id === late)!.status;
    expect(moved).not.toBe(status);
    expect((await pts.patientList(auth, { status: moved, limit: 1 })).rows.map((p) => p.id)).toEqual([late]);
    const cut = await pts.patientList(auth, { limit: 2 });
    expect([cut.rows.length, cut.total]).toEqual([2, 3]);
  });
});
