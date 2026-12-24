import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, ilike, sql } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { auditLog, invoiceLines, invoices, organizations, patients, payments, vouchers } from "@/db/schema";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso } from "@/lib/format";
import { DEPOSIT_METHODS, NOTE_VAT_EXEMPT, NOTE_VOUCHER_MULTI, NOTE_VOUCHER_MULTI_SMALL, NOTE_VOUCHER_SINGLE } from "@/lib/invoice-labels";
import { computeTotals, defaultVoucherValidUntil, effectiveVatRate, isVatRate, voucherBalance } from "@/lib/invoice-math";
import { SMALL_INVOICE_CENTS } from "@/lib/invoice-required";
import { nextNumber } from "@/lib/numbering";
import { isoDateField } from "@/lib/form-fields";
import { REQUEST_ID } from "@/lib/request-id";
import { withArchiveCleanup } from "./document-archive";
import { withHashJoins } from "./hash-joins";
import { applyPayments, archiveIssued, assertPracticeData, InvoiceError, issuedSnapshot, loadOrg, reportInvoiceArchivePending } from "./invoices";

const isoDate = isoDateField();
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
    /** Kennung des geöffneten Formulars: Doppelklick und erneutes Absenden verkaufen nur einmal */
    requestId: z.string().regex(REQUEST_ID, "Formular abgelaufen – bitte neu öffnen.").optional(),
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

/** Alle Angaben des Formulars als Prüfsumme – so steht im Protokoll kein Freitext */
const fingerprint = (input: VoucherInput) => createHash("sha256").update(JSON.stringify({ ...input, requestId: null })).digest("hex");

/**
 * Mit derselben Formular-Kennung schon ausgestellt (Muster wie insertPatient)? Sperre bis zum Ende der Transaktion: Ein
 * paralleler Aufruf wartet und findet dann den Audit-Eintrag, der zusammen mit dem Gutschein geschrieben wird.
 */
async function issuedByRequest(tx: Tx, org: string, userId: string, input: VoucherInput) {
  if (!input.requestId) return null;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"voucher:" + org + input.requestId}))`);
  const [row] = await tx
    .select({ voucher: vouchers, fingerprint: sql<string | null>`${auditLog.meta} ->> 'fingerprint'`, saleNumber: invoices.number })
    .from(auditLog)
    .innerJoin(vouchers, and(eq(vouchers.organizationId, org), sql`${vouchers.id}::text = ${auditLog.entityId}`))
    .leftJoin(invoices, and(eq(invoices.organizationId, org), eq(invoices.id, vouchers.soldInvoiceId)))
    .where(and(eq(auditLog.organizationId, org), eq(auditLog.action, "voucher.create"), eq(auditLog.userId, userId), sql`${auditLog.meta} ->> 'requestId' = ${input.requestId}`, sql`${auditLog.at} > now() - interval '1 day'`))
    .limit(1);
  if (!row) return null;
  // dieselbe Kennung, aber etwas geändert (z. B. „Karte“ statt „bar“): nicht still den alten Verkauf als Erfolg zeigen
  if (row.fingerprint !== fingerprint(input)) {
    throw new InvoiceError(`Mit diesem Formular wurde schon Gutschein ${row.voucher.code} ausgestellt, mit anderen Angaben. Bitte dort prüfen und bei Bedarf stornieren. Für einen weiteren Gutschein „Neuer Gutschein“ öffnen.`);
  }
  return { ...row.voucher, saleNumber: row.saleNumber };
}

/**
 * Gutschein ausstellen. Ein Verkauf ist ein eigener Beleg (kind = voucher_sale, Nummernkreis „GV“) und läuft über
 * denselben Weg wie jede Zahlung (applyPayments: TSE, Kassenbuch, Z-Bon, DSFinV-K, Beleg-Archiv):
 *  - Mehrzweck: ohne USt (nicht steuerbar), Umsatz und USt erst bei der Einlösung
 *  - Einzweck: mit dem Steuersatz der Leistung; die Einlösung zählt danach weder als Umsatz noch bei der USt
 * Verschenkte Gutscheine und Altbestand haben keinen Geldeingang und keinen Beleg (vouchers.origin) – nur Inhaber:innen
 * dürfen sie ausstellen, denn hier entsteht Guthaben ohne Zahlung.
 */
export async function createVoucher(auth: AuthContext, raw: VoucherInput) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const today = berlinDateIso();
  const input = voucherInput.parse(raw);
  if (input.origin !== "sold" && (auth.role !== "owner" || auth.support)) {
    throw new InvoiceError("Verschenkte und ältere Gutscheine kann nur die Inhaberin bzw. der Inhaber der Praxis ausstellen.");
  }
  const issuedAt = input.origin === "legacy" ? input.issuedAt! : today;
  if (issuedAt > today) throw new InvoiceError("Das Ausstellungsdatum darf nicht in der Zukunft liegen.");
  if (input.validUntil < issuedAt) throw new InvoiceError("„Gültig bis“ liegt vor dem Ausstellungsdatum.");
  const single = input.purpose === "single";
  if (input.origin === "sold" && single && input.amountCents > SMALL_INVOICE_CENTS && !input.patientId) {
    throw new InvoiceError("Über 250 € braucht der Beleg für einen Einzweckgutschein Name und Anschrift – bitte die Käufer:in auswählen.");
  }

  const base = (code: string) => ({ organizationId: org, code, issuedAt, validUntil: input.validUntil, amountCents: input.amountCents, purpose: input.purpose, note: input.note ?? (single ? (input.serviceText ?? null) : null), origin: input.origin });
  if (input.origin !== "sold") {
    return withOrg(org, async (tx) => {
      const prev = await issuedByRequest(tx, org, auth.user.id, input);
      if (prev) return prev;
      const [v] = await tx.insert(vouchers).values(base(await nextNumber(tx, org, "voucher", Number(issuedAt.slice(0, 4))))).returning();
      await audit({ organizationId: org, userId: auth.user.id, action: "voucher.create", entity: "voucher", entityId: v.id, meta: { code: v.code, amountCents: v.amountCents, origin: v.origin, requestId: input.requestId, fingerprint: input.requestId ? fingerprint(input) : undefined } }, tx);
      return { ...v, saleNumber: null as string | null };
    });
  }

  const result = await withArchiveCleanup(org, (pending) =>
    withOrg(org, async (tx) => {
      const prev = await issuedByRequest(tx, org, auth.user.id, input);
      if (prev) return { voucher: prev, sale: null };
      const o = await loadOrg(tx, org);
      if (input.patientId) {
        const [p] = await tx.select({ archivedAt: patients.archivedAt }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, input.patientId)));
        if (!p) throw new InvoiceError("Käufer:in nicht gefunden.");
        if (p.archivedAt) throw new InvoiceError("Archivierte Personen können nicht als Käufer:in gewählt werden.");
      }
      const vatRate = single ? effectiveVatRate(input.vatRate!, { smallBusiness: o.smallBusiness }) : 0;
      const totals = computeTotals([{ totalCents: input.amountCents, vatRate }]);
      assertPracticeData(auth, o, { kind: "voucher_sale", totalCents: totals.totalCents, multiVoucher: !single });
      const code = await nextNumber(tx, org, "voucher", Number(today.slice(0, 4)));
      const taxNote = !single ? (o.smallBusiness ? NOTE_VOUCHER_MULTI_SMALL : NOTE_VOUCHER_MULTI) : [NOTE_VOUCHER_SINGLE, vatRate === 0 && !o.smallBusiness ? NOTE_VAT_EXEMPT : null].filter(Boolean).join("\n");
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
      await audit(
        {
          organizationId: org,
          userId: auth.user.id,
          action: "voucher.create",
          entity: "voucher",
          entityId: v.id,
          meta: { code, amountCents: v.amountCents, origin: v.origin, purpose: v.purpose, invoiceId: draft.id, number, method: input.method, requestId: input.requestId, fingerprint: input.requestId ? fingerprint(input) : undefined },
        },
        tx,
      );
      return { voucher: { ...v, saleNumber: number as string | null }, sale: { id: draft.id, number, archived } };
    }),
  );
  if (result.sale) await reportInvoiceArchivePending(org, result.sale);
  return result.voucher;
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
    return withHashJoins(tx, async () => {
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
