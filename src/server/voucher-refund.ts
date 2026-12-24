import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { withOrg, type Tx } from "@/db";
import { invoices, payments, vouchers } from "@/db/schema";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso } from "@/lib/format";

export type VoucherShare = {
  voucherId: string;
  code: string;
  validUntil: string;
  cents: number;
  /** in PodoHero verkaufter Einzweckgutschein: Steuersatz seit dem Verkauf fest */
  singleRate: number | null;
};

/**
 * Was auf einen stornierten Beleg mit Gutscheinen bezahlt und noch nicht dorthin zurückgegeben wurde. Dieser Teil darf nur
 * auf denselben Gutschein erstattet werden: Sonst ließe sich ein (verschenkter) Gutschein über Einlösen und Storno zu
 * Bargeld machen, und die Umsatzsteuer eines Einzweckgutscheins passte nicht mehr zum Verkauf.
 */
export async function openVoucherShares(tx: Tx, org: string, stornoId: string, originalId: string): Promise<VoucherShare[]> {
  const rows = await tx
    .select({ voucherId: vouchers.id, code: vouchers.code, validUntil: vouchers.validUntil, origin: vouchers.origin, purpose: vouchers.purpose, vatRate: vouchers.vatRate, cents: sql<number>`sum(${payments.amountCents})`.mapWith(Number) })
    .from(payments)
    .innerJoin(vouchers, eq(vouchers.id, payments.voucherId))
    .where(and(eq(payments.organizationId, org), inArray(payments.invoiceId, [originalId, stornoId])))
    .groupBy(vouchers.id)
    .orderBy(vouchers.code);
  return rows
    .filter((r) => r.cents > 0)
    .map((r) => ({ voucherId: r.voucherId, code: r.code, validUntil: r.validUntil, cents: r.cents, singleRate: r.origin === "sold" && r.purpose === "single" ? (r.vatRate ?? 0) : null }));
}

/** Für „Erstattung erfassen“: Gutscheine, auf die der Betrag zurückmuss (leer bei allen anderen Belegen) */
export async function voucherRefundsFor(auth: AuthContext, invoiceId: string): Promise<{ code: string; cents: number; expired: boolean }[]> {
  assertCan(auth, "invoices.read");
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const [inv] = await tx.select({ kind: invoices.kind, cancels: invoices.cancelsInvoiceId }).from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
    if (inv?.kind !== "credit_note" || !inv.cancels) return [];
    return (await openVoucherShares(tx, org, invoiceId, inv.cancels)).map(({ code, cents, validUntil }) => ({ code, cents, expired: validUntil < berlinDateIso() }));
  });
}
