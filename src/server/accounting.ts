import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { withOrg, type Tx } from "@/db";
import { integrationConnections, invoiceLines, invoices, payments, syncLog, vouchers } from "@/db/schema";
import { IntegrationHttpError } from "@/integrations/errors";
import { UnsafeTargetError } from "@/integrations/net-guard";
import { getAdapter } from "@/integrations/registry";
import type { AccountingVoucherInput } from "@/integrations/types";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso, dateDe, dateTimeDe, money } from "@/lib/format";
import { accountingRemark } from "@/lib/invoice-labels";
import { computeTotals, remainingVatGroups, vatPortion } from "@/lib/invoice-math";
import { readInvoiceSnapshot } from "@/lib/invoice-snapshot";
import { accountingServiceDate, monthSpanTaxHint } from "@/lib/invoice-view";
import { publicMessage } from "@/lib/public-error";
import { InvoiceError } from "./invoices";
import { stornoReceiptNumbers } from "./partial-vat";
import { withHashJoins } from "./hash-joins";
import { openVoucherShares } from "./voucher-refund";

type Invoice = typeof invoices.$inferSelect;
type Group = { rate: number; grossCents: number };

/** so lange gilt eine begonnene Übertragung als „läuft“; danach (Absturz, Neustart) ist ihr Ausgang unklar */
export const ACCOUNTING_SENDING_MS = 10 * 60_000;

export type AccountingState = "none" | "synced" | "sending" | "unknown";

export function accountingStateOf(inv: Pick<Invoice, "externalSyncedAt" | "accountingState" | "accountingStartedAt">, now = Date.now()): AccountingState {
  if (inv.externalSyncedAt) return "synced";
  if (inv.accountingState === "unknown") return "unknown";
  if (inv.accountingState === "sending") return now - (inv.accountingStartedAt?.getTime() ?? 0) < ACCOUNTING_SENDING_MS ? "sending" : "unknown";
  return "none";
}

const UNKNOWN_HINT = "Bitte in lexoffice nach der Belegnummer suchen und hier angeben, ob der Beleg dort vorhanden ist. Vorher wird nichts erneut gesendet.";

/**
 * Ist sicher, dass lexoffice den Beleg NICHT angelegt hat? Nur dann darf er ohne Rückfrage erneut gesendet werden.
 * 4xx = abgelehnt; keine Verbindung aufgebaut = nichts gesendet. Alles andere (Zeitüberschreitung, 5xx, abgebrochene
 * oder unlesbare Antwort) kann nach dem Anlegen passiert sein.
 */
export function certainlyNotBooked(e: unknown): boolean {
  if (e instanceof IntegrationHttpError) return e.status >= 400 && e.status < 500 && e.status !== 408;
  if (e instanceof UnsafeTargetError) return true;
  const code = (e as { cause?: { code?: string } } | null)?.cause?.code ?? (e as { code?: string } | null)?.code;
  return code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ECONNREFUSED";
}

const linesOf = (tx: Tx, org: string, ids: string[]) =>
  ids.length
    ? tx
        .select({ totalCents: invoiceLines.totalCents, vatRate: invoiceLines.vatRate, lineKind: invoiceLines.lineKind, inTreatment: invoiceLines.inTreatment })
        .from(invoiceLines)
        .where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, ids)))
    : Promise.resolve([]);

/**
 * Stand, mit dem ein Beleg drüben steht: Beginn der Übertragung, nicht der Tag, an dem die Praxis einen unklaren Ausgang
 * geklärt hat – dazwischen eingelöste Gutscheine waren im gesendeten Betrag noch enthalten. Null = nicht übertragen.
 */
const sentAt = (inv: Pick<Invoice, "externalSyncedAt" | "accountingStartedAt">) => (inv.externalSyncedAt ? (inv.accountingStartedAt ?? inv.externalSyncedAt) : null);

/**
 * Mit verkauften Einzweckgutscheinen bezahlte Beträge je Steuersatz: Umsatz und USt stehen schon im Beleg des
 * Gutscheinverkaufs (§ 3 Abs. 14 UStG) und dürfen mit der Rechnung nicht noch einmal in die Buchhaltung.
 */
async function singleVoucherGroups(tx: Tx, org: string, inv: Pick<Invoice, "id" | "externalSyncedAt" | "accountingStartedAt">) {
  const sale = alias(invoices, "sale");
  const rows = await tx
    .select({ amountCents: payments.amountCents, vatParts: payments.vatParts, vatRate: vouchers.vatRate, paidAt: payments.paidAt, sale: { number: sale.number, syncedAt: sale.externalSyncedAt } })
    .from(payments)
    .innerJoin(vouchers, eq(vouchers.id, payments.voucherId))
    .innerJoin(sale, eq(sale.id, vouchers.soldInvoiceId))
    .where(and(eq(payments.organizationId, org), eq(payments.invoiceId, inv.id), eq(vouchers.purpose, "single")));
  // nach der Übertragung eingelöst: war im übertragenen Betrag noch enthalten
  const at = sentAt(inv);
  const groupsOf = (list: typeof rows): Group[] => list.flatMap((r) => r.vatParts?.map((v) => ({ rate: v.rate, grossCents: v.grossCents })) ?? [{ rate: r.vatRate ?? 0, grossCents: r.amountCents }]);
  return {
    groups: groupsOf(rows.filter((r) => !at || r.paidAt <= at)),
    lateCents: rows.filter((r) => at && r.paidAt > at).reduce((s, r) => s + r.amountCents, 0),
    /** Verkaufsbelege, die (noch) nicht in der Buchhaltung stehen – dann fehlt dort dieser Umsatz */
    missingSales: [...new Set(rows.filter((r) => !r.sale.syncedAt).map((r) => r.sale.number ?? "–"))],
  };
}

/** Beträge je Steuersatz auf Warenverkauf und Dienstleistung verteilen; die Summe je Satz bleibt genau erhalten */
function splitGoods(groups: Group[], lines: { totalCents: number; vatRate: number; lineKind: string; inTreatment: boolean }[], credited: typeof lines, sign: number): AccountingVoucherInput["lines"] {
  const goodsOf = (l: typeof lines, rate: number) => l.filter((x) => x.vatRate === rate && x.lineKind === "product" && !x.inTreatment).reduce((s, x) => s + x.totalCents, 0);
  return groups.flatMap((g) => {
    const total = Math.abs(g.grossCents);
    const goods = Math.min(total, Math.max(0, goodsOf(lines, g.rate) * sign - goodsOf(credited, g.rate)));
    return [
      { grossCents: (total - goods) * sign, vatRate: g.rate, kind: "service" as const },
      { grossCents: goods * sign, vatRate: g.rate, kind: "goods" as const },
    ].filter((l) => l.grossCents !== 0);
  });
}

/** Beleg sperren und alles für die Übertragung zusammenstellen; wirft InvoiceError, wenn er nicht übertragen werden darf */
async function prepare(tx: Tx, org: string, invoiceId: string) {
  const [inv] = await tx.select().from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId))).for("update");
  if (!inv || inv.status === "draft" || !inv.number || !inv.issuedAt) throw new InvoiceError("Rechnung nicht gefunden oder nicht ausgestellt.");
  if (inv.kind === "deposit") throw new InvoiceError("Anzahlungen werden nicht einzeln übertragen – sie sind in der Rechnung enthalten, auf die sie angerechnet werden.");
  // Buchhaltung L1: Altbestand aus dem Import ist schon in der bisherigen Buchhaltung; nichts doppelt übertragen
  if (inv.source !== "crm") {
    throw new InvoiceError("Übernommene Altrechnung (Import) – sie wurde in deiner bisherigen Software bzw. Buchhaltung erfasst und wird nicht an lexoffice übertragen.");
  }
  const state = accountingStateOf(inv);
  if (state === "synced") throw new InvoiceError(`Diese Rechnung wurde bereits am ${dateDe(berlinDateIso(inv.externalSyncedAt!))} an lexoffice übertragen.`);
  if (state === "sending") throw new InvoiceError("Dieser Beleg wird gerade an lexoffice übertragen – bitte einen Moment warten.");
  if (state === "unknown") throw new InvoiceError(`Der Ausgang der letzten Übertragung (${inv.accountingStartedAt ? dateTimeDe(inv.accountingStartedAt) : "unbekannt"}) ist unklar. ${UNKNOWN_HINT}`);

  const original = inv.cancelsInvoiceId
    ? await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.organizationId, org), eq(invoices.id, inv.cancelsInvoiceId)))
        .then((r) => r[0] ?? null)
    : null;
  if (original && original.source !== "crm") {
    throw new InvoiceError("Storno einer übernommenen Altrechnung – bitte in der Buchhaltung manuell gegen den Originalbeleg buchen.");
  }
  if (original?.kind === "deposit") throw new InvoiceError("Storno einer Anzahlung: Die Anzahlung wurde nicht an lexoffice übertragen, also auch ihr Storno nicht.");
  const sale = inv.kind === "voucher_sale" ? inv : original?.kind === "voucher_sale" ? original : null;
  if (sale) {
    const [v] = await tx.select({ purpose: vouchers.purpose }).from(vouchers).where(and(eq(vouchers.organizationId, org), eq(vouchers.soldInvoiceId, sale.id)));
    if (v?.purpose !== "single") {
      throw new InvoiceError("Verkauf eines Mehrzweckgutscheins: noch kein Umsatz. In die Buchhaltung geht die Rechnung, auf der er eingelöst wird. Den Geldeingang zeigt der Tagesabschluss.");
    }
  }

  const lines = await linesOf(tx, org, [inv.id]);
  // Normale Quittungen sind eigene, schon einzeln zu übertragende Belege. Auf einer Sammelrechnung (bzw. deren
  // Stornorechnung) angerechnet, wird nur der Rest übertragen – sonst stünde der Umsatz doppelt in der Buchhaltung.
  let receiptIds: string[] = [];
  const sign = inv.kind === "credit_note" ? -1 : 1;
  if (inv.kind === "collective") {
    receiptIds = (
      await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(and(eq(invoices.organizationId, org), eq(invoices.collectiveInvoiceId, inv.id), eq(invoices.kind, "receipt")))
    ).map((r) => r.id);
  } else if (inv.kind === "credit_note") {
    const numbers = stornoReceiptNumbers(inv.notes);
    if (numbers.length) {
      receiptIds = (
        await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(and(eq(invoices.organizationId, org), eq(invoices.kind, "receipt"), inArray(invoices.number, numbers)))
      ).map((r) => r.id);
      if (receiptIds.length !== numbers.length) throw new InvoiceError("Angerechnete Quittungen der Stornorechnung nicht gefunden – bitte manuell buchen.");
    }
  }
  const receiptLines = await linesOf(tx, org, receiptIds);
  const afterReceipts = remainingVatGroups(
    computeTotals(lines).groups,
    computeTotals(receiptLines).groups.map((g) => ({ rate: g.rate, grossCents: g.grossCents * sign })),
  );
  if (receiptLines.length && afterReceipts.some((g) => Math.sign(g.grossCents) !== sign)) {
    throw new InvoiceError("Die angerechneten Quittungen passen nicht zu den Steuersätzen der Sammelrechnung – bitte manuell buchen.");
  }
  // Storno: Maßgeblich ist, was vom stornierten Beleg übertragen wurde – nicht, wie die Erstattung gebucht ist
  const vouchersUsed = await singleVoucherGroups(tx, org, original ?? inv);
  const voucherGroups = vouchersUsed.groups.map((g) => ({ rate: g.rate, grossCents: g.grossCents * sign }));
  const groups = remainingVatGroups(afterReceipts, voucherGroups);
  if (voucherGroups.length && groups.some((g) => Math.sign(g.grossCents) !== sign)) {
    throw new InvoiceError("Die eingelösten Einzweckgutscheine passen nicht zu den Steuersätzen des Belegs – bitte manuell buchen.");
  }

  if (original) {
    const open = (await openVoucherShares(tx, org, inv.id, original.id)).filter((v) => v.singleRate !== null);
    if (open.length) {
      throw new InvoiceError(`Bitte zuerst die Erstattung auf ${open.map((v) => `Gutschein ${v.code} (${money(v.cents)})`).join(", ")} buchen – vorher lässt sich dieses Storno nicht übertragen.`);
    }
  }
  // Storno nur gegen einen Beleg, der drüben steht – sonst fehlte dort Umsatz, den es nie gab. War vom Original nichts zu
  // übertragen (vollständig durch Quittungen bzw. Einzweckgutscheine gedeckt), sind auch hier die Gruppen leer.
  if (original && groups.length) {
    const st = accountingStateOf(original);
    if (st === "sending" || st === "unknown") throw new InvoiceError(`Ob der stornierte Beleg ${original.number} in lexoffice angekommen ist, ist noch unklar. Bitte zuerst dort klären.`);
    if (st === "none") {
      throw new InvoiceError(`Der stornierte Beleg ${original.number} wurde nicht an lexoffice übertragen – dann gehört auch das Storno nicht dorthin. Sollen beide in die Buchhaltung, bitte zuerst ${original.number} übertragen.`);
    }
  }
  const storno =
    inv.status === "cancelled"
      ? await tx
          .select({ number: invoices.number })
          .from(invoices)
          .where(and(eq(invoices.organizationId, org), eq(invoices.cancelsInvoiceId, inv.id)))
          .then((r) => r[0]?.number ?? null)
      : null;
  const [conn] = await tx
    .select()
    .from(integrationConnections)
    .where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, "lexoffice")));
  return { inv, original, groups, storno, conn: conn ?? null, withReceipts: receiptLines.length > 0, missingSales: original ? [] : vouchersUsed.missingSales, lateCents: original ? vouchersUsed.lateCents : 0, voucherLines: splitGoods(groups, lines, receiptLines, sign) };
}

/**
 * Übergabe an die Buchhaltung (lexoffice, Voucher-API). Das CRM bleibt führend für Nummern;
 * lexoffice erhält nur den Beleg (Beträge je Steuersatz), keine Positionstexte/medizinischen Details.
 *
 * Gegen doppelte Belege: Vor dem Senden wird `accounting_state = sending` festgeschrieben, der Aufruf läuft außerhalb der
 * Transaktion. Bleibt der Ausgang offen (Zeitüberschreitung, Serverfehler, Absturz), wird nie still erneut gesendet –
 * die Praxis klärt ihn (`resolveAccounting`).
 */
export async function pushInvoiceToAccounting(auth: AuthContext, invoiceId: string): Promise<{ ok: boolean; message: string }> {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const prep = await withOrg(org, async (tx) => {
    const p = await prepare(tx, org, invoiceId);
    if (!p.groups.length) return { ...p, adapter: null };
    const conn = p.conn;
    // Adapter vor dem Zwischenstand bauen: Eine fehlende Einrichtung hinterlässt keinen „unklaren“ Beleg
    let adapter: ReturnType<typeof getAdapter<"lexoffice">>;
    try {
      adapter = getAdapter("lexoffice", conn ? { provider: "lexoffice", status: conn.status, config: conn.config, secretEnc: conn.secretEnc, organizationId: org } : { status: "mock" });
    } catch (e) {
      throw new InvoiceError(`Übertragung nicht möglich: ${publicMessage(e, "lexoffice ist nicht eingerichtet.")}`);
    }
    if (!adapter.isMock) {
      await tx
        .update(invoices)
        .set({ accountingState: "sending", accountingStartedAt: new Date() })
        .where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
    }
    return { ...p, adapter };
  });
  const { inv, original, groups, adapter } = prep;
  const number = inv.number!;
  const saleHint = prep.missingSales.length
    ? ` Achtung: Der Verkauf des eingelösten Einzweckgutscheins (${prep.missingSales.join(", ")}) steht noch nicht in lexoffice – dort fehlt sonst dieser Umsatz mit seiner Umsatzsteuer. Bitte auch den Verkaufsbeleg übertragen.`
    : "";
  const note = (ok: boolean, message: string) => ({ organizationId: org, provider: "lexoffice" as const, direction: "push" as const, entity: "invoice", entityId: inv.id, ok, message: `${number}: ${message}`.slice(0, 500) });
  if (!adapter) {
    const message = "Vollständig durch Quittungen oder Einzweckgutscheine bezahlt (deren Belege werden einzeln übertragen) – nichts zu übertragen." + saleHint;
    await withOrg(org, (tx) => tx.insert(syncLog).values(note(true, message)));
    await audit({ organizationId: org, userId: auth.user.id, action: "invoice.push_accounting", entity: "invoice", entityId: invoiceId, meta: { number, ok: true, skipped: "covered" } });
    return { ok: true, message };
  }

  let ok = true;
  let unclear = false;
  let message: string;
  let externalId: string | null = null;
  try {
    const res = await adapter.pushVoucher({
      invoiceId: inv.id,
      number,
      kind: inv.kind,
      date: inv.issuedAt!,
      serviceDate: accountingServiceDate(inv, original),
      dueDate: inv.dueAt,
      totalGrossCents: groups.reduce((s, g) => s + g.grossCents, 0),
      totalTaxCents: groups.reduce((s, g) => s + vatPortion(g.grossCents, g.rate), 0),
      lines: prep.voucherLines,
      // Storno: wie der stornierte Beleg (die Praxis kann inzwischen gewechselt haben)
      smallBusiness: readInvoiceSnapshot((original ?? inv).issuedSnapshot)?.organization.smallBusiness ?? auth.organization.smallBusiness,
      // Storno einer Zuzahlungsquittung: „Storno Zuzahlungsquittung …“ statt „Stornorechnung …“
      remark: accountingRemark(inv.kind, number, original?.kind, prep.withReceipts),
      // TODO: Kontakt (upsertContact) und PDF-Belegbild übergeben, sobald PDF-Erzeugung vorhanden ist
    });
    if (!res.externalId) throw new Error("lexoffice hat keine Beleg-ID zurückgegeben");
    externalId = res.externalId;
    message = adapter.isMock ? "Schnittstelle im Testmodus – es wurde nichts an lexoffice gesendet." : "Beleg an lexoffice übertragen.";
    const taxHint = monthSpanTaxHint(inv, groups);
    if (taxHint) message += ` ${taxHint}`;
    message += saleHint;
    if (prep.lateCents) message += ` Darin sind ${money(prep.lateCents)}, die erst nach der Übertragung mit Einzweckgutschein bezahlt wurden. Hast du den Umsatz in lexoffice deshalb schon gemindert, bitte diese Minderung dort zurücknehmen.`;
    if (prep.storno) message += ` Der Beleg ist storniert – bitte jetzt auch das Storno ${prep.storno} übertragen, sonst bleibt der Umsatz in lexoffice stehen.`;
  } catch (e) {
    ok = false;
    const detail = publicMessage(e, "unbekannter Fehler");
    unclear = !adapter.isMock && !certainlyNotBooked(e);
    message = unclear ? `Es ist unklar, ob lexoffice den Beleg angelegt hat (${detail.slice(0, 200)}). ${UNKNOWN_HINT}` : `Übertragung fehlgeschlagen: ${detail}`;
  }

  await withOrg(org, async (tx) => {
    // externalRef/externalSyncedAt/accountingState sind nicht durch den GoBD-Trigger gesperrt
    if (!adapter.isMock) {
      await tx
        .update(invoices)
        .set(ok ? { externalRef: externalId, externalSyncedAt: new Date(), accountingState: null } : { accountingState: unclear ? "unknown" : null })
        .where(and(eq(invoices.organizationId, org), eq(invoices.id, inv.id)));
    }
    await tx.insert(syncLog).values(note(ok, message));
  });
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.push_accounting", entity: "invoice", entityId: invoiceId, meta: { number, ok, ...(unclear ? { unclear: true } : {}) } });
  return { ok, message };
}

/** Unklaren Ausgang klären: Die Praxis hat in lexoffice nachgesehen. „missing“ gibt den Beleg nur frei, sendet aber nicht selbst. */
export async function resolveAccounting(auth: AuthContext, invoiceId: string, found: boolean): Promise<string> {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const number = await withOrg(org, async (tx) => {
    const [inv] = await tx.select().from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId))).for("update");
    if (!inv || accountingStateOf(inv) !== "unknown") throw new InvoiceError("Für diesen Beleg gibt es nichts mehr zu klären.");
    await tx
      .update(invoices)
      .set(found ? { externalSyncedAt: new Date(), accountingState: null } : { accountingState: null, accountingStartedAt: null })
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
    await tx.insert(syncLog).values({ organizationId: org, provider: "lexoffice", direction: "push", entity: "invoice", entityId: inv.id, ok: found, message: `${inv.number}: von Hand geklärt – Beleg ist in lexoffice ${found ? "vorhanden" : "nicht vorhanden"}.` });
    return inv.number;
  });
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.accounting_resolved", entity: "invoice", entityId: invoiceId, meta: { number, found } });
  return found ? "Als übertragen vermerkt." : "Freigegeben – du kannst den Beleg jetzt erneut senden.";
}

export type AccountingCheck = { id: string; number: string | null; reason: "unknown" | "storno" | "deposit" | "voucher" | "voucher_sale"; date: string | null; cents: number; vatCents: number; ref: string | null };

/**
 * Was in der Buchhaltung sonst unbemerkt fehlt oder doppelt steht: unklare Übertragungen, Stornos zu übertragenen
 * Belegen, nie angerechnete Anzahlungen (sie gehen nur mit der späteren Rechnung nach lexoffice, ihre USt entsteht aber
 * schon mit der Zahlung, § 13 Abs. 1 Nr. 1 a S. 4 UStG), Einzweckgutscheine, die nach der Übertragung eingelöst wurden, und
 * eingelöste Einzweckgutscheine, deren Verkaufsbeleg nie übertragen wurde.
 */
export async function accountingChecks(auth: AuthContext): Promise<AccountingCheck[]> {
  assertCan(auth, "invoices.read");
  const org = auth.organization.id;
  const monthStart = `${berlinDateIso().slice(0, 7)}-01`;
  return withOrg(org, async (tx) => {
    const cols = { id: invoices.id, number: invoices.number, date: invoices.issuedAt, cents: invoices.totalCents, vatCents: invoices.vatCents };
    const own = and(eq(invoices.organizationId, org), eq(invoices.source, "crm"));
    return withHashJoins(tx, async () => {
      const unknown = await tx
        .select(cols)
        .from(invoices)
        .where(and(own, isNull(invoices.externalSyncedAt), sql`(${invoices.accountingState} = 'unknown' or (${invoices.accountingState} = 'sending' and ${invoices.accountingStartedAt} < ${new Date(Date.now() - ACCOUNTING_SENDING_MS)}))`))
        .orderBy(asc(invoices.issuedAt));
      const original = alias(invoices, "original");
      const storno = await tx
        .select({ ...cols, ref: original.number })
        .from(invoices)
        .innerJoin(original, eq(original.id, invoices.cancelsInvoiceId))
        .where(
          and(own, eq(invoices.kind, "credit_note"), isNull(invoices.externalSyncedAt), isNull(invoices.accountingState), eq(original.organizationId, org), isNotNull(original.externalSyncedAt)),
        )
        .orderBy(asc(invoices.issuedAt));
      const deposits = await tx
        .select(cols)
        .from(invoices)
        .where(and(own, eq(invoices.kind, "deposit"), isNull(invoices.collectiveInvoiceId), inArray(invoices.status, ["issued", "partially_paid", "paid"]), sql`${invoices.paidCents} > 0`, lt(invoices.issuedAt, monthStart)))
        .orderBy(asc(invoices.issuedAt));
      const redeemed = await tx
        .select({ id: invoices.id, number: invoices.number, date: invoices.issuedAt, cents: sql<number>`sum(${payments.amountCents})`.mapWith(Number), ref: sql<string>`min(${vouchers.code})` })
        .from(payments)
        .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
        .innerJoin(vouchers, eq(vouchers.id, payments.voucherId))
        // storniert: Das Storno nimmt den ganzen übertragenen Betrag zurück – dann ist nichts mehr zu mindern
        .where(and(own, eq(payments.organizationId, org), sql`${payments.amountCents} > 0`, ne(invoices.status, "cancelled"), eq(vouchers.purpose, "single"), isNotNull(vouchers.soldInvoiceId), isNotNull(invoices.externalSyncedAt), sql`${payments.paidAt} > coalesce(${invoices.accountingStartedAt}, ${invoices.externalSyncedAt})`))
        .groupBy(invoices.id, invoices.number, invoices.issuedAt)
        .orderBy(asc(invoices.issuedAt));
      // Der eingelöste Betrag wurde von der Rechnung abgezogen, der Verkauf fehlt aber drüben. Rechnungen, die ganz mit
      // Gutschein bezahlt sind, werden nie übertragen – sie zählen mit, sobald die Praxis überhaupt überträgt.
      const redeemedOn = alias(invoices, "redeemed_on");
      const sales = await tx
        .select({ ...cols, ref: sql<string>`min(${redeemedOn.number})` })
        .from(invoices)
        .innerJoin(vouchers, eq(vouchers.soldInvoiceId, invoices.id))
        .innerJoin(payments, eq(payments.voucherId, vouchers.id))
        .innerJoin(redeemedOn, eq(redeemedOn.id, payments.invoiceId))
        .where(
          and(
            own,
            eq(vouchers.purpose, "single"),
            isNull(invoices.externalSyncedAt),
            isNull(invoices.accountingState),
            eq(payments.organizationId, org),
            sql`${payments.amountCents} > 0`,
            ne(redeemedOn.status, "cancelled"),
            sql`(${redeemedOn.externalSyncedAt} is not null or (${payments.amountCents} >= ${redeemedOn.totalCents} and exists (select 1 from invoices s where s.organization_id = ${org} and s.external_synced_at is not null)))`,
          ),
        )
        .groupBy(invoices.id)
        .orderBy(asc(invoices.issuedAt));
      return [
        ...unknown.map((r) => ({ ...r, reason: "unknown" as const, ref: null })),
        ...storno.map((r) => ({ ...r, reason: "storno" as const })),
        ...sales.map((r) => ({ ...r, reason: "voucher_sale" as const })),
        ...redeemed.map((r) => ({ ...r, vatCents: 0, reason: "voucher" as const })),
        ...deposits.map((r) => ({ ...r, reason: "deposit" as const, ref: null })),
      ];
    });
  });
}
