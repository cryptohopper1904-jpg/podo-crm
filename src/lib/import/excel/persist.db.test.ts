/** Echter Datenbanktest des Excel-Imports (nur mit TEST_DATABASE_URL; erfundene Daten). */
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as s from "@/db/schema";
import { parseWorkbook } from "./parse";
import { FUTURE_PAYMENT_WARNING, persistImport } from "./persist";
import ExcelJS from "exceljs";
import { buildUnlinked, buildWorkbook, UNLINKED } from "./excel-import.test";

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)("Excel-Import gegen PostgreSQL (RLS, Trigger)", () => {
  it("importiert Patienten, Leistungen, Gutscheine, Rechnungen und Fixkosten", async () => {
    const pool = new Pool({ connectionString: url });
    const db = drizzle(pool, { schema: s });
    const [org] = await db.insert(s.organizations).values({ name: "Import-Test", slug: `imp-${Date.now()}` }).returning();
    const [user] = await db.insert(s.users).values({ email: `imp-${Date.now()}@example.org`, name: "T", passwordHash: "x" }).returning();
    await db.insert(s.memberships).values({ organizationId: org.id, userId: user.id, role: "owner" });
    const parsed = await parseWorkbook(await buildWorkbook(), { today: "2026-11-07" });
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${org.id}, true)`);
      await persistImport(tx as never, org.id, parsed, user.id);
    });
    const counts = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${org.id}, true)`);
      const n = async (t: typeof s.patients | typeof s.services | typeof s.invoices | typeof s.vouchers | typeof s.fixedCosts) =>
        (await tx.select().from(t as typeof s.patients).where(eq((t as typeof s.patients).organizationId, org.id))).length;
      return { p: await n(s.patients), sv: await n(s.services), inv: await n(s.invoices), v: await n(s.vouchers), fc: await n(s.fixedCosts) };
    });
    expect(counts.p).toBe(parsed.patients.length);
    expect(counts.sv).toBeGreaterThan(0);
    expect(counts.inv).toBe(parsed.invoices.length);
    expect(counts.v).toBe(parsed.vouchers.length);
    expect(counts.fc).toBe(parsed.fixedCosts.length);
    // Migration 0077: übernommene Gutscheine sind Altbestand ohne Verkaufsbeleg, ihre Zahlungen ohne Steueraufteilung
    const [voucher] = parsed.vouchers;
    const geld = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${org.id}, true)`);
      return {
        vouchers: await tx.select().from(s.vouchers).where(eq(s.vouchers.organizationId, org.id)),
        payments: await tx.select().from(s.payments).where(eq(s.payments.organizationId, org.id)),
      };
    });
    expect(geld.vouchers[0]).toMatchObject({
      code: voucher.code,
      origin: "legacy",
      soldInvoiceId: null,
      vatRate: null,
      cancelledAt: null,
      openingRedeemedCents: voucher.amountCents - voucher.remainingCents!,
    });
    expect(geld.payments.filter((p) => p.voucherId === geld.vouchers[0].id).length).toBe(1);
    expect(geld.payments.every((p) => p.vatParts === null)).toBe(true);
    await pool.end();
  });

  it("ordnet nur aktiven Leistungen zu – archivierte (Altbestand mit gleichem Kürzel) bleiben unverändert", async () => {
    const pool = new Pool({ connectionString: url });
    const db = drizzle(pool, { schema: s });
    const [org] = await db.insert(s.organizations).values({ name: "Import-Archiv", slug: `imp-arch-${Date.now()}` }).returning();
    const [user] = await db.insert(s.users).values({ email: `imp-arch-${Date.now()}@example.org`, name: "T", passwordHash: "x" }).returning();
    await db.insert(s.memberships).values({ organizationId: org.id, userId: user.id, role: "owner" });
    const parsed = await parseWorkbook(await buildWorkbook(), { today: "2026-11-07" });
    const usedCodes = new Set(parsed.invoices.flatMap((i) => i.lines.map((l) => l.serviceCode)));
    const code = parsed.services.find((sv) => usedCodes.has(sv.code))?.code ?? parsed.services[0].code;
    const inOrg = <T,>(fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.org_id', ${org.id}, true)`);
        return fn(tx);
      });
    const [old] = await inOrg((tx) =>
      tx.insert(s.services).values({ organizationId: org.id, code, name: "Archiviert alt", priceCents: 1, active: false }).returning({ id: s.services.id }),
    );
    await inOrg((tx) => persistImport(tx as never, org.id, parsed, user.id));
    const after = await inOrg(async (tx) => ({
      svc: (await tx.select().from(s.services).where(eq(s.services.id, old.id)))[0],
      lines: await tx.select({ id: s.invoiceLines.id }).from(s.invoiceLines).where(eq(s.invoiceLines.serviceId, old.id)),
    }));
    expect(after.svc).toMatchObject({ name: "Archiviert alt", priceCents: 1, active: false });
    expect(after.lines).toEqual([]);
    await pool.end();
  });
  async function freshOrg(tag: string) {
    const pool = new Pool({ connectionString: url });
    const db = drizzle(pool, { schema: s });
    const [org] = await db.insert(s.organizations).values({ name: `Import-${tag}`, slug: `imp-${tag}-${Date.now()}` }).returning();
    const [user] = await db.insert(s.users).values({ email: `imp-${tag}-${Date.now()}@example.org`, name: "T", passwordHash: "x" }).returning();
    await db.insert(s.memberships).values({ organizationId: org.id, userId: user.id, role: "owner" });
    const inOrg = <T,>(fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.org_id', ${org.id}, true)`);
        return fn(tx);
      });
    return { pool, org, user, inOrg };
  }

  it("Sammelrechnungen ohne SR-ID: angerechnet statt doppelt bezahlt; Behandlungstage werden Termine, kein zweites Mal", async () => {
    const { pool, org, user, inOrg } = await freshOrg("sr");
    const parsed = await parseWorkbook(await buildUnlinked(UNLINKED), { today: "2027-01-02" });
    const sum = await inOrg((tx) => persistImport(tx as never, org.id, parsed, user.id, { today: "2027-01-02" }));
    const res = await inOrg(async (tx) => ({
      inv: await tx.select().from(s.invoices).where(eq(s.invoices.organizationId, org.id)),
      pay: await tx.select().from(s.payments).where(eq(s.payments.organizationId, org.id)),
      credits: await tx.select().from(s.invoiceCredits).where(eq(s.invoiceCredits.organizationId, org.id)),
      appt: await tx.select().from(s.appointments).where(eq(s.appointments.organizationId, org.id)),
    }));
    const by = new Map(res.inv.map((i) => [i.number, i]));
    expect(by.get("Q2026-3")!.collectiveInvoiceId).toBe(by.get("R2026-3")!.id);
    expect(by.get("Q2026-4")!.collectiveInvoiceId).toBe(by.get("R2026-3")!.id);
    expect(by.get("R2026-3")).toMatchObject({ status: "paid", paidCents: 15000 });
    expect(by.get("R2026-4")).toMatchObject({ status: "issued", paidCents: 0 });
    expect(res.credits.reduce((a, c) => a + c.amountCents, 0)).toBe(28000);
    // 65 + 65 + 65 + 85 + 65 (Q2026-7) + 99 (nicht zuordenbar) + 65 (Gutschein)
    expect(res.pay.reduce((a, x) => a + x.amountCents, 0)).toBe(50900);
    expect(sum.appointments).toBe(7);
    expect(res.appt.every((a) => a.status === "done" && a.source === "import" && a.therapistId === user.id)).toBe(true);
    const again = await inOrg((tx) => persistImport(tx as never, org.id, parsed, user.id, { today: "2027-01-02", skipExisting: true }));
    expect(again).toMatchObject({ invoices: 0, payments: 0, appointments: 0, patients: 0 });
    await pool.end();
  });

  it("Quittungen schon vorhanden, Sammelrechnung neu: Gruppe wird gemeldet, nichts zählt doppelt", async () => {
    const { pool, org, user, inOrg } = await freshOrg("sr2");
    const early = await parseWorkbook(await buildUnlinked(UNLINKED.filter((r) => r[3] !== "SR")), { today: "2026-12-30" });
    await inOrg((tx) => persistImport(tx as never, org.id, early, user.id, { today: "2026-12-30" }));
    const full = await parseWorkbook(await buildUnlinked(UNLINKED), { today: "2027-01-02" });
    const sum = await inOrg((tx) => persistImport(tx as never, org.id, full, user.id, { today: "2027-01-02", skipExisting: true }));
    // nur die nicht zuordenbare R2026-5 kommt dazu (mit Hinweis aus der Prüfung)
    expect(sum).toMatchObject({ invoices: 1, appointments: 0 });
    expect(sum.warnings.filter((w) => /nur teilweise vorhanden/.test(w.message))).toHaveLength(4);
    await pool.end();
  });

  it("Person mit gelöschten Kontaktdaten: neuer Beleg, aber kein neuer Termin", async () => {
    const { pool, org, user, inOrg } = await freshOrg("sr3");
    const first = await parseWorkbook(await buildUnlinked([[1, "Q2026-1", "2026-02-20", "Q", 1, "Bar (bezahlt)", 65, ["PK"]]]), { today: "2026-03-01" });
    await inOrg((tx) => persistImport(tx as never, org.id, first, user.id, { today: "2026-03-01" }));
    await inOrg((tx) => tx.update(s.patients).set({ contactErasedAt: new Date() }).where(eq(s.patients.organizationId, org.id)));
    const next = await parseWorkbook(await buildUnlinked([[2, "Q2026-2", "2026-04-16", "Q", 1, "Bar (bezahlt)", 65, ["PK"]]]), { today: "2026-05-01" });
    const sum = await inOrg((tx) => persistImport(tx as never, org.id, next, user.id, { today: "2026-05-01", skipExisting: true }));
    expect(sum).toMatchObject({ invoices: 1, appointments: 0 });
    await pool.end();
  });

  it("Runde 4 R2: Rechnung zu Patient mit 8-stelliger Legacy-ID behält den Patientenbezug (nur die Nummer wird neu vergeben)", async () => {
    const { pool, org, user, inOrg } = await freshOrg("r2");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildWorkbook()) as never);
    wb.getWorksheet("Patienten")!.getCell("A3").value = 12_345_678;
    const r = wb.getWorksheet("Rechnungen")!;
    for (const row of [4, 5, 6, 7]) r.getCell(`F${row}`).value = 12_345_678;
    const parsed = await parseWorkbook(new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer), { today: "2026-11-07" });
    const sum = await inOrg((tx) => persistImport(tx as never, org.id, parsed, user.id));
    expect(sum.warnings.some((w) => /nicht gefunden/.test(w.message))).toBe(false);
    const res = await inOrg(async (tx) => {
      const [p] = await tx.select().from(s.patients).where(sql`${s.patients.organizationId} = ${org.id} and ${s.patients.lastName} = 'Mustermann'`);
      const invs = await tx.select({ number: s.invoices.number, patientId: s.invoices.patientId }).from(s.invoices).where(eq(s.invoices.organizationId, org.id));
      const max = await tx.execute<{ n: number }>(sql`select max(number)::int as n from patients where organization_id = ${org.id}`);
      return { p, invs, max: max.rows[0].n };
    });
    expect(res.p.externalIds).toEqual({ legacyExcel: 12_345_678 });
    expect(res.p.number).toBeLessThan(10);
    // Nummernvergabe nicht hinter die große ID verschoben
    expect(res.max).toBeLessThan(10);
    expect(res.invs.filter((i) => i.number === "R2026-0003" || i.number === "SR2026-0001").map((i) => i.patientId)).toEqual([res.p.id, res.p.id]);
    await pool.end();
  });

  it("Runde 4 R5: Zahlungen mit Datum heute oder in der Zukunft (Berliner Import-Tag) werden nicht als Zahlungszeile übernommen", async () => {
    const { pool, org, user, inOrg } = await freshOrg("r5");
    const parsed = await parseWorkbook(await buildWorkbook(), { today: "2026-11-07" });
    // Import-Tag 09.03.2026: R2026-0001 (02.03.) vorher → Zahlung; Q2026-0002 (09.03.) heute, SR2026-0001 (30.04.) Zukunft → keine
    const sum = await inOrg((tx) => persistImport(tx as never, org.id, parsed, user.id, { today: "2026-03-09" }));
    const res = await inOrg(async (tx) => {
      const invs = await tx.select({ id: s.invoices.id, number: s.invoices.number, paidCents: s.invoices.paidCents, status: s.invoices.status }).from(s.invoices).where(eq(s.invoices.organizationId, org.id));
      const pays = await tx.select({ invoiceId: s.payments.invoiceId, paidAt: s.payments.paidAt }).from(s.payments).where(eq(s.payments.organizationId, org.id));
      return { invs, pays };
    });
    const byNumber = new Map(res.invs.map((i) => [i.number, i]));
    const paidInvoices = new Set(res.pays.map((p) => p.invoiceId));
    expect(paidInvoices.has(byNumber.get("R2026-0001")!.id)).toBe(true);
    expect(paidInvoices.has(byNumber.get("Q2026-0002")!.id)).toBe(false);
    expect(paidInvoices.has(byNumber.get("SR2026-0001")!.id)).toBe(false);
    expect(res.pays.every((p) => p.paidAt.getTime() < new Date("2026-03-09T00:00:00+01:00").getTime())).toBe(true);
    // Betrag/Status bleiben an der Rechnung
    expect(byNumber.get("Q2026-0002")).toMatchObject({ paidCents: 6500, status: "partially_paid" });
    expect(byNumber.get("SR2026-0001")).toMatchObject({ paidCents: 13000, status: "paid" });
    const futureWarnings = sum.warnings.filter((w) => w.message === FUTURE_PAYMENT_WARNING);
    expect(futureWarnings.map((w) => w.row).sort()).toEqual([3, 7]);
    expect(FUTURE_PAYMENT_WARNING).toBe("Zahlungsdatum heute oder in der Zukunft – Betrag nur an der Rechnung als bezahlt vermerkt, ohne Zahlungsbuchung und ohne Kasse. Bei Zahlung per Gutschein bitte den Gutscheinstand prüfen.");
    await pool.end();
  });
});
