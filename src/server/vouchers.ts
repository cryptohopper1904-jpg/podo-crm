import "server-only";
import { and, desc, eq, ilike, sql } from "drizzle-orm";
import { z } from "zod";
import { withOrg } from "@/db";
import { invoiceLines, invoices, organizations, patients, payments, vouchers } from "@/db/schema";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso } from "@/lib/format";
import { DEPOSIT_METHODS, NOTE_VAT_EXEMPT, NOTE_VOUCHER_MULTI, NOTE_VOUCHER_SINGLE } from "@/lib/invoice-labels";
import { computeTotals, defaultVoucherValidUntil, effectiveVatRate, isVatRate, voucherBalance } from "@/lib/invoice-math";
import { SMALL_INVOICE_CENTS } from "@/lib/invoice-required";
import { nextNumber } from "@/lib/numbering";
import { withArchiveCleanup } from "./document-archive";
import { applyPayments, archiveIssued, assertPracticeData, InvoiceError, issuedSnapshot, loadOrg, reportInvoiceArchivePending } from "./invoices";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum ungültig");
const optText = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().optional());

export const voucherInput = z
  .object({
    /** sold = jetzt verkauft (mit Beleg und Zahlung) · gift = verschenkt · legacy = früher außerhalb von PodoHero verkauft */
    origin: z.enum(["sold", "gift", "legacy"], { message: "Bitte angeben, ob der Gutschein verkauft oder verschenkt wird." }),
    amountCents: z.number().int().min(100, "Mindestens 1,00 €").max(100_000, "Höchstens 1.000 €"),
    /** nur Altbestand: Tag der damaligen Ausstellung – sonst gilt immer der heutige Tag */
    issuedAt: z.preprocess((v) => (v === "" || v === null ? undefined : v), isoDate.optional()),
    validUntil: isoDate,
    purpose: z.enum(["single", "multi"]).default("multi"),
    note: optText(300),
    /** Einzweck: Leistung und Steuersatz stehen beim Verkauf fest (§ 3 Abs. 14 UStG) */
    serviceText: optText(200),
    vatRate: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.number().int().optional()),
    /** Käufer:in (optional; Pflicht bei Einzweck über 250 €) */
    patientId: z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable().optional()),
    method: z.enum(DEPOSIT_METHODS, { message: "Bitte die Zahlart wählen." }).optional(),
    /** Bon-Nr. der eigenen Praxiskasse (Prüfung in applyPayments) */
    registerReceiptNo: optText(40),
  })
  .superRefine((v, ctx) => {
    const fail = (message: string, path: string) => ctx.addIssue({ code: "custom", message, path: [path] });
    if (v.origin === "legacy" && !v.issuedAt) fail("Bitte angeben, wann der Gutschein ausgestellt wurde.", "issuedAt");
    if (v.origin !== "sold") return;
    if (!v.method) fail("Bitte die Zahlart wählen.", "method");
    if (v.purpose === "single" && (v.serviceText?.length ?? 0) < 3) fail("Einzweckgutschein: Bitte die Leistung angeben, für die er gilt.", "serviceText");
    if (v.purpose === "single" && (v.vatRate === undefined || !isVatRate(v.vatRate))) fail("Einzweckgutschein: Bitte den Steuersatz der Leistung wählen (0, 7 oder 19 %).", "vatRate");
  });
export type VoucherInput = z.infer<typeof voucherInput>;

export { defaultVoucherValidUntil };

/**
 * Gutschein ausstellen. Ein Verkauf ist ein eigener Beleg (kind = voucher_sale, Nummernkreis „GV“) und läuft über
 * denselben Weg wie jede Zahlung (applyPayments: TSE, Kassenbuch, Z-Bon, DSFinV-K, Beleg-Archiv):
 *  - Mehrzweck: ohne USt (nicht steuerbar), Umsatz und USt erst bei der Einlösung
 *  - Einzweck: mit dem Steuersatz der Leistung; die Einlösung zählt danach weder als Umsatz noch bei der USt
 * Verschenkte Gutscheine und Altbestand haben keinen Geldeingang und keinen Beleg (vouchers.origin).
 */
export async function createVoucher(auth: AuthContext, raw: VoucherInput) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const today = berlinDateIso();
  const input = voucherInput.parse(raw);
  const issuedAt = input.origin === "legacy" ? input.issuedAt! : today;
  if (issuedAt > today) throw new InvoiceError("Das Ausstellungsdatum darf nicht in der Zukunft liegen.");
  if (input.validUntil < issuedAt) throw new InvoiceError("„Gültig bis“ liegt vor dem Ausstellungsdatum.");
  const single = input.purpose === "single";
  if (input.origin === "sold" && single && input.amountCents > SMALL_INVOICE_CENTS && !input.patientId) {
    throw new InvoiceError("Über 250 € braucht der Beleg für einen Einzweckgutschein Name und Anschrift – bitte die Käufer:in auswählen.");
  }

  const base = (code: string) => ({ organizationId: org, code, issuedAt, validUntil: input.validUntil, amountCents: input.amountCents, purpose: input.purpose, note: input.note ?? (single ? (input.serviceText ?? null) : null), origin: input.origin });
  if (input.origin !== "sold") {
    const row = await withOrg(org, async (tx) => {
      const [v] = await tx.insert(vouchers).values(base(await nextNumber(tx, org, "voucher", Number(issuedAt.slice(0, 4))))).returning();
      return v;
    });
    await audit({ organizationId: org, userId: auth.user.id, action: "voucher.create", entity: "voucher", entityId: row.id, meta: { code: row.code, amountCents: row.amountCents, origin: row.origin } });
    return { ...row, saleNumber: null as string | null };
  }

  const result = await withArchiveCleanup(org, (pending) =>
    withOrg(org, async (tx) => {
      const o = await loadOrg(tx, org);
      if (input.patientId) {
        const [p] = await tx.select({ archivedAt: patients.archivedAt }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, input.patientId)));
        if (!p) throw new InvoiceError("Käufer:in nicht gefunden.");
        if (p.archivedAt) throw new InvoiceError("Archivierte Personen können nicht als Käufer:in gewählt werden.");
      }
      const vatRate = single ? effectiveVatRate(input.vatRate!, { smallBusiness: o.smallBusiness }) : 0;
      const totals = computeTotals([{ totalCents: input.amountCents, vatRate }]);
      assertPracticeData(o, { kind: "voucher_sale", totalCents: totals.totalCents, multiVoucher: !single });
      const code = await nextNumber(tx, org, "voucher", Number(today.slice(0, 4)));
      const taxNote = !single ? NOTE_VOUCHER_MULTI : [NOTE_VOUCHER_SINGLE, vatRate === 0 && !o.smallBusiness ? NOTE_VAT_EXEMPT : null].filter(Boolean).join("\n");
      const [draft] = await tx
        .insert(invoices)
        .values({ organizationId: org, patientId: input.patientId ?? null, kind: "voucher_sale", status: "draft", serviceDateFixed: true, notes: taxNote, createdBy: auth.user.id })
        .returning({ id: invoices.id });
      await tx.insert(invoiceLines).values({
        organizationId: org,
        invoiceId: draft.id,
        description: single ? `Einzweckgutschein ${code}: ${input.serviceText}` : `Mehrzweckgutschein ${code}`,
        quantity: "1",
        factor: "1",
        unitPriceCents: input.amountCents,
        vatRate,
        totalCents: input.amountCents,
        position: 1,
      });
      const number = await nextNumber(tx, org, "voucher_sale", Number(today.slice(0, 4)));
      await tx
        .update(invoices)
        .set({ number, status: "issued", issuedAt: today, dueAt: today, netCents: totals.netCents, vatCents: totals.vatCents, totalCents: totals.totalCents, issuedSnapshot: await issuedSnapshot(tx, org, o, input.patientId ?? null, null) })
        .where(and(eq(invoices.organizationId, org), eq(invoices.id, draft.id)));
      const [v] = await tx.insert(vouchers).values({ ...base(code), soldInvoiceId: draft.id, vatRate: single ? vatRate : null }).returning();
      await applyPayments(
        tx,
        org,
        auth.user.id,
        { id: draft.id, number, totalCents: totals.totalCents, paidCents: 0 },
        [{ method: input.method!, amountCents: totals.totalCents, voucherCode: null, externalRef: null, registerReceiptNo: input.registerReceiptNo ?? null }],
        today,
      );
      const archived = await archiveIssued(tx, org, draft.id, auth.user.id, pending);
      return { voucher: v, sale: { id: draft.id, number, archived } };
    }),
  );
  await reportInvoiceArchivePending(org, result.sale);
  const row = result.voucher;
  await audit({
    organizationId: org,
    userId: auth.user.id,
    action: "voucher.create",
    entity: "voucher",
    entityId: row.id,
    meta: { code: row.code, amountCents: row.amountCents, origin: row.origin, purpose: row.purpose, invoiceId: result.sale.id, number: result.sale.number, method: input.method },
  });
  return { ...row, saleNumber: result.sale.number as string | null };
}

const VOUCHERS_MAX = 500;

export async function listVouchers(auth: AuthContext, opts: { q?: string; filter?: "active" | "all"; limit?: number } = {}) {
  assertCan(auth, "invoices.read");
  const org = auth.organization.id;
  const today = berlinDateIso();
  const limit = opts.limit ?? VOUCHERS_MAX;
  return withOrg(org, async (tx) => {
    const used = tx
      .select({
        voucherId: payments.voucherId,
        usedCents: sql<number>`coalesce(sum(${payments.amountCents}), 0)`.as("used_cents"),
        n: sql<number>`count(*)`.as("n"),
      })
      .from(payments)
      .where(and(eq(payments.organizationId, org), eq(payments.method, "voucher")))
      .groupBy(payments.voucherId)
      .as("u");
    const balance = sql<number>`(${vouchers.amountCents} - ${vouchers.openingRedeemedCents} - coalesce(${used.usedCents}, 0))::int`;
    const active = sql`${balance} > 0 and ${vouchers.validUntil} >= ${today} and ${vouchers.cancelledAt} is null`;
    const search = opts.q?.trim() ? ilike(vouchers.code, `%${opts.q.trim()}%`) : undefined;
    const shown = and(eq(vouchers.organizationId, org), search, opts.filter === "all" ? undefined : active);
    const rows = await tx
      .select({ v: vouchers, balanceCents: balance, n: used.n })
      .from(vouchers)
      .leftJoin(used, eq(used.voucherId, vouchers.id))
      .where(shown)
      .orderBy(desc(vouchers.issuedAt), desc(vouchers.code))
      .limit(limit);
    // Summen in der Datenbank über alle Treffer – nicht nur über die angezeigten Zeilen
    const [t] = await tx
      .select({
        count: sql<number>`count(*)::int`,
        matches: sql<number>`(count(*) filter (where ${opts.filter === "all" ? sql`true` : active}))::int`,
        outstandingCents: sql<string>`coalesce(sum(${balance}) filter (where ${active}), 0)::bigint`,
      })
      .from(vouchers)
      .leftJoin(used, eq(used.voucherId, vouchers.id))
      .where(and(eq(vouchers.organizationId, org), search));
    return {
      rows: rows.map((r) => ({ ...r.v, balanceCents: r.v.cancelledAt ? 0 : Number(r.balanceCents), redemptions: Number(r.n ?? 0), expired: r.v.validUntil < today })),
      totals: { outstandingCents: Number(t.outstandingCents), count: t.count, matches: t.matches },
      truncated: t.matches > rows.length,
    };
  });
}

export async function getVoucher(auth: AuthContext, id: string) {
  assertCan(auth, "invoices.read");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(id).success) return null;
  return withOrg(org, async (tx) => {
    const [v] = await tx.select().from(vouchers).where(and(eq(vouchers.organizationId, org), eq(vouchers.id, id)));
    if (!v) return null;
    const redemptions = await tx
      .select({
        id: payments.id,
        amountCents: payments.amountCents,
        paidAt: payments.paidAt,
        invoiceId: invoices.id,
        invoiceNumber: invoices.number,
        patientFirst: patients.firstName,
        patientLast: patients.lastName,
      })
      .from(payments)
      .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
      .leftJoin(patients, eq(patients.id, invoices.patientId))
      .where(and(eq(payments.organizationId, org), eq(payments.voucherId, id)))
      .orderBy(desc(payments.paidAt));
    const [sale] = v.soldInvoiceId
      ? await tx.select({ id: invoices.id, number: invoices.number, status: invoices.status }).from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, v.soldInvoiceId)))
      : [];
    return {
      voucher: v,
      /** Beleg über den Verkauf (nur in PodoHero verkaufte Gutscheine) */
      sale: sale ?? null,
      redemptions,
      balanceCents: v.cancelledAt ? 0 : voucherBalance(v.amountCents, redemptions, v.openingRedeemedCents),
      expired: v.validUntil < berlinDateIso(),
    };
  });
}

/** Käufer:in für das Formular (nur aktive Personen) */
export async function voucherBuyer(auth: AuthContext, patientId: string | null) {
  assertCan(auth, "invoices.write");
  if (!patientId || !z.uuid().safeParse(patientId).success) return null;
  const org = auth.organization.id;
  const [p] = await withOrg(org, (tx) =>
    tx.select({ id: patients.id, firstName: patients.firstName, lastName: patients.lastName, archivedAt: patients.archivedAt }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId))),
  );
  return p && !p.archivedAt ? { id: p.id, name: [p.firstName, p.lastName].filter(Boolean).join(" ") } : null;
}

export async function getOrganizationForPrint(auth: AuthContext) {
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const [o] = await tx.select().from(organizations).where(eq(organizations.id, org));
    return o;
  });
}
