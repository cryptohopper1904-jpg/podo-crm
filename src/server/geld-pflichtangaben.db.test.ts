/** Belege nur mit den Pflichtangaben der Praxis; Zuzahlungsquittung und Storno bleiben möglich (echte DB, erfundene Daten). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

describe.skipIf(!TEST_DB)("Pflichtangaben vor dem Ausstellen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let inv: typeof import("./invoices"), vou: typeof import("./vouchers");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    [inv, vou] = await Promise.all([import("./invoices"), import("./vouchers")]);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  it("ohne Anschrift kein Beleg, ohne Steuernummer keiner über 250 €; nichts wird angelegt, Storno geht immer", async () => {
    const org = await f.org();
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: await f.user(org), name: "Test" }, can: () => true } as never;
    const patient = await f.patient(org);
    const set = (sql: string) => f.asOrg(org, (c) => c.query(`update organizations set ${sql} where id = $1`, [org]));
    const count = () => f.asOrg(org, async (c) => (await c.query("select count(*)::int n from invoices")).rows[0].n);
    const invoice = (cents: number) =>
      inv.createInvoice(auth, { kind: "invoice", patientId: patient, therapeuticConfirmed: true, lines: [{ description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: cents, vatRate: 0 }], payments: [] } as never);

    await set("tax_number = null");
    const small = await invoice(25000);
    const e = await invoice(25001).catch((x) => x);
    expect(e).toBeInstanceOf(inv.PracticeDataError);
    expect(e.message).toMatch(/Steuernummer oder USt-IdNr\./);
    expect(e.link).toEqual({ href: "/einstellungen/praxis#bankverbindung", label: "Praxisdaten ergänzen" });
    // ohne Einstellungsrecht: kein Link in eine gesperrte Seite, sondern an wen man sich wendet
    const staff = { ...(auth as object), can: (p: string) => p !== "settings.manage" } as never;
    const s = await inv.createInvoice(staff, { kind: "invoice", patientId: patient, therapeuticConfirmed: true, lines: [{ description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: 25001, vatRate: 0 }], payments: [] } as never).catch((x) => x);
    expect(s.message).toMatch(/Steuernummer oder USt-IdNr\.\).*Bitte Inhaber:in informieren/);
    expect(s.link).toBeUndefined();

    await set("street = '', zip = null");
    await expect(invoice(1000)).rejects.toMatchObject({ message: expect.stringMatching(/Straße, PLZ/), link: { href: "/einstellungen/praxis#anschrift" } });
    await expect(inv.createDeposit(auth, { patientId: patient, description: "Anzahlung", amountCents: 1000, vatRate: 0, method: "cash" } as never)).rejects.toThrow(/Straße, PLZ/);
    await expect(vou.createVoucher(auth, { origin: "sold", amountCents: 1000, validUntil: "2099-12-31", purpose: "multi", method: "cash" } as never)).rejects.toThrow(/Straße, PLZ/);
    expect(await count()).toBe(1);
    await inv.cancelInvoice(auth, small.id, "Test");
    expect(await count()).toBe(2);
  });
});
