import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { payableVatGroups } from "./partial-vat";
import {
  cashClosingRegistrations,
  cashClosings,
  cashMovements,
  fiscalTransactions,
  invoices,
  organizations,
  payments,
  users,
  vouchers,
  type CashClosingTotals,
  type CashClosingTse,
} from "@/db/schema";
import { fiscalIsTestMode, getFiscalPort } from "@/integrations/tse";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso, berlinToUtc, money } from "@/lib/format";
import { addDaysIso } from "@/lib/invoice-math";
import { buildDsfinvkZip, type DsfinvkClosing, type DsfinvkRegister } from "@/lib/kasse/dsfinvk";
import {
  buildBons,
  closingHashContent,
  computeClosing,
  itemsDigest,
  reviveBons,
  serializeBons,
  verifyClosingRows,
  type Bon,
  MOVEMENT_KINDS,
  MOVEMENT_SIGN,
  normalizeDenominations,
  parseTseRef,
  type KasseMethod,
  type KasseMovement,
  type KassePayment,
  type MovementKind,
  openBusinessDays,
  praxiskasseBonNr,
  REGISTER_METHODS,
  usesExternalRegister,
} from "@/lib/kasse/model";
import { renderZBonPdf } from "@/lib/kasse/zbon-pdf";
import { writeCsv } from "@/integrations/csv";
import { neutralizeCsvCell } from "@/lib/csv-safe";
import { log } from "@/lib/log";
import { chainHash } from "@/lib/records";
import { isoDateField } from "@/lib/form-fields";
import { alreadyBooked, earlierRequest, formRequest, requestAudit, requestIdField } from "./form-request";

export class KasseError extends Error {}
/** Soll-Bestand zu einem Buchungstag; `openingCents` null = erster Abschluss (Anfangsbestand kommt aus dem Formular) */
export type ExpectedCash = { businessDate: string; openingCents: number | null; expectedWithoutOpeningCents: number; /** Zahlungen (alle Zahlarten) und Kassenbuch-Einträge, die in den Abschluss gehören */ entries: number };
/** Abschluss abgelehnt: Differenz ohne Begründung oder angezeigtes Soll veraltet – mit dem aktuellen Soll, damit das Formular es zeigen kann */
export class KasseDifferenceError extends KasseError {
  constructor(message: string, readonly expected: ExpectedCash) {
    super(message);
  }
}
export { verifyClosingRows };

export const NO_TSE_NOTE = "ohne TSE – nur zulässig, wenn keine elektronische Kasse im Sinne der KassenSichV";

const isoDate = isoDateField();
/**
 * Freitexte landen unveränderbar im Z-Bon und im DSFinV-K-Export (CSV): kein führendes =, +, -, @ (Formel-Injection
 * beim Öffnen in Tabellenkalkulationen) und keine Steuerzeichen.
 */
const FORMULA_START = /^[=+\-@\t\r]/;
export const safeFiscalText = (s: string) => !FORMULA_START.test(s) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s);
const FORMULA_MSG = "Text darf nicht mit =, +, - oder @ beginnen.";
const fiscalText = (min: number, max: number, minMsg?: string) => z.string().trim().min(min, minMsg).max(max).refine(safeFiscalText, FORMULA_MSG);
const optText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).refine(safeFiscalText, FORMULA_MSG).nullable().optional());

export const movementInput = z.object({
  kind: z.enum(MOVEMENT_KINDS),
  /** Betrag immer positiv – das Vorzeichen ergibt sich aus der Art */
  amountCents: z.number().int().min(1, "Betrag fehlt").max(10_000_000, "Betrag zu hoch"),
  /** keine Patientendaten (Hinweis im Formular) – der Grund steht unveränderbar im Z-Bon/Export */
  reason: fiscalText(3, 300, "Bitte einen Grund angeben"),
  /** Kennung des geöffneten Formulars: erneutes Absenden bucht nur einmal (form-request.ts) */
  requestId: requestIdField,
});
export type MovementInput = z.infer<typeof movementInput>;

export const closingInput = z.object({
  businessDate: isoDate,
  denominations: z.record(z.string(), z.unknown()),
  /** nur beim allerersten Abschluss: Anfangsbestand (Wechselgeld) */
  openingCents: z.number().int().min(0).max(10_000_000).optional(),
  differenceReason: optText(300),
  note: optText(500),
  /** im Formular angezeigtes Soll samt Buchungstag; weicht es vom aktuellen ab, wird nicht abgeschlossen */
  shown: z.object({ day: isoDate, cents: z.number().int(), entries: z.number().int().min(0) }).optional(),
  requestId: requestIdField,
});
export type ClosingInput = z.infer<typeof closingInput>;

/** Ende des Buchungstags (Europe/Berlin) als exklusive Grenze */
const dayEnd = (iso: string) => berlinToUtc(addDaysIso(iso, 1), "00:00");

function dbMessage(e: unknown): string | null {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = err?.code ?? err?.cause?.code;
  const msg = err?.cause?.message ?? err?.message ?? "";
  if (code === "P0001") return msg;
  if (code === "23505") return "Für diesen Tag gibt es bereits einen Kassenabschluss.";
  return null;
}

// ───────────────────────── Laden ─────────────────────────
type ItemsFilter = { closingIds: string[] } | { openUntil: Date };

/** Stornierte Original-Rechnung (Erstattung einer Anzahlung bleibt eine Anzahlungs-Buchung) */
const cancelled = alias(invoices, "cancelled_invoice");

/** Zahlung stammt nicht aus dem Excel-Import (external_ref „excel:…“, Groß-/Kleinschreibung egal) – wie Migration 0060 */
const notImportedPayment = sql`coalesce(${payments.externalRef}, '') not ilike 'excel:%'`;

async function loadItems(tx: Tx, org: string, filter: ItemsFilter) {
  const payCond =
    "closingIds" in filter
      ? filter.closingIds.length
        ? inArray(payments.cashClosingId, filter.closingIds)
        : sql`false`
      : // übernommene Altzahlungen (Excel-Import, external_ref „excel:…“) stehen im Kassenbuch des bisherigen Systems und
        // kommen nie in einen Abschluss (Buchhaltung K1/BA, Migration 0060 – gleiche Bedingung im Trigger). Maßgeblich ist
        // die Herkunft der ZAHLUNG: Neueingänge auf übernommene Altrechnungen gehören in die PodoHero-Kasse.
        // Zahlungen der eigenen Praxiskasse (register 'external', Migration 0063) stehen in deren Z-Bon, nie in einem
        // PodoHero-Abschluss – maßgeblich ist die Kennzeichnung der Zahlung, nicht die aktuelle Einstellung.
        and(isNull(payments.cashClosingId), lte(payments.paidAt, filter.openUntil), notImportedPayment, eq(payments.register, "podohero"));
  const movCond =
    "closingIds" in filter
      ? filter.closingIds.length
        ? inArray(cashMovements.cashClosingId, filter.closingIds)
        : sql`false`
      : and(isNull(cashMovements.cashClosingId), lte(cashMovements.occurredAt, filter.openUntil));

  const payRows = await tx
    .select({
      p: payments,
      invoiceNumber: invoices.number,
      invoiceKind: invoices.kind,
      cancelsKind: cancelled.kind,
      voucherCode: vouchers.code,
      voucherPurpose: vouchers.purpose,
      voucherOrigin: vouchers.origin,
      cancelsInvoiceId: invoices.cancelsInvoiceId,
      ft: fiscalTransactions,
    })
    .from(payments)
    .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
    .leftJoin(cancelled, and(eq(cancelled.id, invoices.cancelsInvoiceId), eq(cancelled.organizationId, org)))
    .leftJoin(vouchers, eq(vouchers.id, payments.voucherId))
    .leftJoin(fiscalTransactions, and(eq(fiscalTransactions.paymentId, payments.id), eq(fiscalTransactions.organizationId, org)))
    .where(and(eq(payments.organizationId, org), payCond))
    .orderBy(asc(payments.paidAt), asc(payments.id));
  const movRows = await tx
    .select()
    .from(cashMovements)
    .where(and(eq(cashMovements.organizationId, org), movCond))
    .orderBy(asc(cashMovements.occurredAt), asc(cashMovements.id));

  const invoiceIds = [...new Set(payRows.map((r) => r.p.invoiceId))];
  // Steuersätze je Rechnung; bei angerechneten Quittungen/Anzahlungen nur der Rest (Restzahlung auf die Sammelrechnung)
  const vatByInvoice = await payableVatGroups(tx, org, invoiceIds);
  // Gutscheinverkäufe: Verkaufsbeleg selbst und seine Stornorechnung (Erstattung = negativer Verkauf)
  const saleOf = new Map(payRows.map((r) => [r.p.invoiceId, r.cancelsInvoiceId ?? r.p.invoiceId]));
  const sold = invoiceIds.length
    ? await tx
        .select({ invoiceId: vouchers.soldInvoiceId, code: vouchers.code, purpose: vouchers.purpose })
        .from(vouchers)
        .where(and(eq(vouchers.organizationId, org), inArray(vouchers.soldInvoiceId, [...new Set(saleOf.values())])))
        .orderBy(asc(vouchers.code))
    : [];
  const userIds = [...new Set([...payRows.map((r) => r.p.createdBy), ...movRows.map((m) => m.createdBy)].filter((x): x is string => !!x))];
  const names = userIds.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [];
  const person = (id: string | null) => (id ? { id, name: names.find((n) => n.id === id)?.name ?? "" } : null);
  /** alle mit der Rechnung verkauften Gutscheine (nicht nur der erste); Einzweck nur, wenn alle Einzweck sind */
  const soldFor = (invoiceId: string) => {
    const list = sold.filter((x) => x.invoiceId === saleOf.get(invoiceId));
    if (!list.length) return null;
    return { code: list.map((x) => x.code).join(", "), purpose: list.every((x) => x.purpose === "single") ? "single" : "multi" };
  };

  const pays: (KassePayment & { closingId: string | null })[] = payRows.map((r) => ({
    id: r.p.id,
    closingId: r.p.cashClosingId,
    method: r.p.method as KasseMethod,
    amountCents: r.p.amountCents,
    paidAt: r.p.paidAt,
    invoiceNumber: r.invoiceNumber,
    vatGroups: vatByInvoice.get(r.p.invoiceId) ?? [],
    vatParts: r.p.vatParts,
    voucher: r.voucherCode ? { code: r.voucherCode, purpose: r.voucherPurpose ?? "multi", sold: r.voucherOrigin === "sold" } : null,
    soldVoucher: soldFor(r.p.invoiceId),
    deposit: r.invoiceKind === "deposit" || r.cancelsKind === "deposit",
    externalRef: r.p.externalRef,
    // TSE-Daten nur aus fiscal_transactions (vom Server geschrieben); Altbestand: Kurzreferenz nur bei Bar (external_ref
    // wurde dort immer vom Server gesetzt – bei anderen Zahlarten ist external_ref frei eingebbar und nicht vertrauenswürdig)
    tse: r.ft
      ? {
          serial: r.ft.tssSerial,
          number: r.ft.txNumber,
          signatureCounter: r.ft.signatureCounter,
          isTest: r.ft.isTest,
          signature: r.ft.signature,
          startedAt: r.ft.startedAt,
          finishedAt: r.ft.finishedAt,
          processType: r.ft.processType,
        }
      : r.p.method === "cash"
        ? parseTseRef(r.p.externalRef)
        : null,
    createdBy: person(r.p.createdBy),
  }));
  const movs: (KasseMovement & { closingId: string | null })[] = movRows.map((m) => ({
    id: m.id,
    closingId: m.cashClosingId,
    kind: m.kind as MovementKind,
    amountCents: m.amountCents,
    reason: m.reason,
    occurredAt: m.occurredAt,
    createdBy: person(m.createdBy),
  }));
  return { payments: pays, movements: movs };
}

async function lastClosing(tx: Tx, org: string) {
  const [row] = await tx.select().from(cashClosings).where(eq(cashClosings.organizationId, org)).orderBy(desc(cashClosings.number)).limit(1);
  return row ?? null;
}

type ClosingRow = typeof cashClosings.$inferSelect;
type RegistrationRow = typeof cashClosingRegistrations.$inferSelect;

/** Advisory-Lock je Praxis (64 Bit, gleicher Namensraum wie Buchung/Warteliste) */
const lockClosing = (tx: Tx, org: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cash-closing:${org}`}, 0))`);

// ───────────────────────── Übersicht ─────────────────────────
export async function kasseOverview(auth: AuthContext) {
  assertCan(auth, "cash.read");
  const org = auth.organization.id;
  const today = berlinDateIso();
  const now = new Date();
  return withOrg(org, async (tx) => {
    const last = await lastClosing(tx, org);
    const open = await loadItems(tx, org, { openUntil: now });
    const recent = await tx.select().from(cashClosings).where(eq(cashClosings.organizationId, org)).orderBy(desc(cashClosings.number)).limit(30);
    const openingCents = last ? last.countedCashCents : 0;
    const closing = (items: typeof open, closedAt: Date) =>
      computeClosing({
        zNumber: (last?.number ?? 0) + 1,
        firstBonNr: (last?.lastBonNr ?? 0) + 1,
        closedAt,
        openingCents,
        openingIsNew: !last,
        denominations: {},
        payments: items.payments,
        movements: items.movements,
      });
    const calc = closing(open, now);
    // Vorschlag für den Abschluss: der älteste offene Tag (jeder Tag bekommt seinen eigenen Z-Bon, auch über den Jahreswechsel)
    const openDays = openBusinessDays([...open.payments.map((p) => p.paidAt), ...open.movements.map((m) => m.occurredAt)], last?.businessDate ?? null, today);
    const suggestedDay = openDays[0] ?? today;
    const until = dayEnd(suggestedDay);
    const due = { payments: open.payments.filter((p) => p.paidAt < until), movements: open.movements.filter((m) => m.occurredAt < until) };
    const dueCalc = closing(due, now);
    const [orgRow] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org));
    // frühester Kassenvermerk (eigene Praxiskasse) – auch nach dem Zurückschalten abrufbar (Buchhaltung 5)
    const [firstExt] = await tx
      .select({ at: sql<Date | null>`min(${payments.paidAt})` })
      .from(payments)
      .where(and(eq(payments.organizationId, org), eq(payments.register, "external")));
    return {
      firstExternalDate: firstExt?.at ? berlinDateIso(new Date(firstExt.at)) : null,
      externalRegister: usesExternalRegister(orgRow?.settings),
      /** beim Umschalten angegebenes Kassensystem (z. B. Hersteller + TSE-Seriennummer) */
      externalRegisterInfo: typeof (orgRow?.settings as Record<string, unknown> | null)?.externalCashRegisterInfo === "string" ? String((orgRow!.settings as Record<string, unknown>).externalCashRegisterInfo) : null,
      today,
      lastClosing: last,
      closedToday: last?.businessDate === today,
      needsOpening: !last,
      openingCents,
      open,
      calc,
      /** Tage mit offenen Vorgängen, ältester zuerst */
      openDays,
      /** Vorbelegung des Tagesabschlusses: ältester offener Tag mit seinem Soll (ohne Anfangsbestand) */
      suggested: { day: suggestedDay, cents: dueCalc.cashPaymentsCents + dueCalc.movementsCents, entries: due.payments.length + due.movements.length },
      recent,
      tseMode: fiscalIsTestMode() ? ("none" as const) : ("fiskaly" as const),
    };
  });
}

// ───────────────────────── Eigene Praxiskasse ─────────────────────────
export const EXTERNAL_REGISTER_LOCKED = "Bitte zuerst den Tagesabschluss machen.";
export const EXTERNAL_REGISTER_SUPPORT_DENIED = "Im Support-Modus kann das Kassensystem der Praxis nicht umgestellt werden.";
/** höchstens so viele Kassenvermerke je Abruf/Export */
const EXTERNAL_ENTRIES_MAX = 5000;
const EXTERNAL_REGISTER_ACTIVE = "Die Praxis nutzt ihre eigene Praxiskasse – Kassenbuch und Tagesabschluss werden dort geführt.";

/** „Kassensystem/Grund“ beim Umschalten, z. B. Hersteller + TSE-Seriennummer der Praxiskasse (steht im Audit-Protokoll) */
export const externalRegisterReason = fiscalText(3, 200, "Bitte das Kassensystem bzw. den Grund angeben (mind. 3 Zeichen).");

/** Einstellung in der laufenden Transaktion lesen; FOR SHARE sperrt gegen gleichzeitiges Umschalten (FOR UPDATE). */
async function externalRegisterActive(tx: Tx, org: string) {
  const [o] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org)).for("share");
  return usesExternalRegister(o?.settings);
}

/** Offene (keinem Abschluss zugeordnete) Kassenvorgänge der PodoHero-Kasse: Bar/Karte/Gutschein + Kassenbuch */
async function openPodoHeroItems(tx: Tx, org: string) {
  const [p] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(payments)
    .where(and(eq(payments.organizationId, org), isNull(payments.cashClosingId), eq(payments.register, "podohero"), inArray(payments.method, [...REGISTER_METHODS]), notImportedPayment));
  const [m] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(cashMovements)
    .where(and(eq(cashMovements.organizationId, org), isNull(cashMovements.cashClosingId)));
  return (p?.n ?? 0) + (m?.n ?? 0);
}

/**
 * Schaltet „Eigene Praxiskasse verwenden“ um (Praxisinhaber:in, settings.manage). Nur ohne offene PodoHero-Kassenvorgänge
 * (Bar/Karte/Gutschein ohne Abschluss, Einlagen/Entnahmen) – sonst stünde eine Zahlung in keinem Z-Bon oder doppelt.
 * Geprüft in EINER Transaktion unter dem Kassen-Lock (wie der Tagesabschluss) und mit gesperrter Praxis-Zeile
 * (Buchungen lesen die Einstellung FOR SHARE). Wirkt nur auf künftige Zahlungen; jede Zahlung trägt ihre Kennzeichnung
 * (payments.register). Protokolliert mit Kassensystem/Grund.
 */
export async function setExternalRegister(auth: AuthContext, on: boolean, reason: string) {
  assertCan(auth, "settings.manage");
  // Support-Zugang (Break-Glass) darf das Kassensystem der Praxis nicht umstellen (AppSec H1)
  if (auth.support) throw new KasseError(EXTERNAL_REGISTER_SUPPORT_DENIED);
  const org = auth.organization.id;
  const parsed = externalRegisterReason.safeParse(reason);
  if (!parsed.success) throw new KasseError(parsed.error.issues[0]?.message ?? "Kassensystem/Grund ungültig.");
  await withOrg(org, async (tx) => {
    await lockClosing(tx, org);
    const [o] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org)).for("update");
    const current = usesExternalRegister(o?.settings);
    if (current === on) return;
    const open = await openPodoHeroItems(tx, org);
    if (open > 0) throw new KasseError(EXTERNAL_REGISTER_LOCKED);
    await tx
      .update(organizations)
      .set({
        settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || ${JSON.stringify({ externalCashRegister: on, externalCashRegisterInfo: on ? parsed.data : null })}::jsonb`,
      })
      .where(eq(organizations.id, org));
    await audit(
      {
        organizationId: org,
        userId: auth.user.id,
        action: "kasse.external_register",
        entity: "organization",
        entityId: org,
        meta: { from: current ? "external" : "podohero", to: on ? "external" : "podohero", offenePosten: open, reason: parsed.data },
      },
      tx,
    );
  });
}

/** Anzeige: nutzt die Praxis die eigene Praxiskasse? (Formulare zeigen dann „Bon-Nr. Praxiskasse“ statt TSE-Hinweis) */
export async function externalRegisterEnabled(auth: AuthContext) {
  const org = auth.organization.id;
  const [o] = await withOrg(org, (tx) => tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org)));
  return usesExternalRegister(o?.settings);
}

export type ExternalRegisterEntry = {
  id: string;
  paidAt: Date;
  invoiceId: string;
  invoiceNumber: string | null;
  method: KasseMethod;
  amountCents: number;
  bonNr: string | null;
  /** über die PodoHero-SumUp-Anbindung eingegangen (muss zusätzlich in der Praxiskasse erfasst werden) */
  viaSumup: boolean;
};

/**
 * Kassenvermerke: in PodoHero vermerkte Zahlungen der eigenen Praxiskasse (register 'external') im Zeitraum
 * (Buchungstage Europe/Berlin), mit Tagessumme je Zahlart als Abgleichhilfe zum Z-Bon der Praxiskasse.
 */
export async function externalRegisterEntries(auth: AuthContext, from: string, to: string) {
  assertCan(auth, "cash.read");
  return loadExternalRegisterEntries(auth.organization.id, from, to);
}

async function loadExternalRegisterEntries(org: string, from: string, to: string) {
  const range = exportRangeInput.safeParse({ from, to });
  if (!range.success) throw new KasseError(range.error.issues[0]?.message ?? "Zeitraum ungültig.");
  const rows = await withOrg(org, (tx) =>
    tx
      .select({ p: payments, invoiceNumber: invoices.number })
      .from(payments)
      .innerJoin(invoices, and(eq(invoices.id, payments.invoiceId), eq(invoices.organizationId, org)))
      .where(
        and(
          eq(payments.organizationId, org),
          eq(payments.register, "external"),
          gte(payments.paidAt, berlinToUtc(range.data.from, "00:00")),
          sql`${payments.paidAt} < ${dayEnd(range.data.to)}`,
        ),
      )
      .orderBy(asc(payments.paidAt), asc(payments.id))
      .limit(EXTERNAL_ENTRIES_MAX + 1),
  );
  const truncated = rows.length > EXTERNAL_ENTRIES_MAX;
  const entries: ExternalRegisterEntry[] = rows.slice(0, EXTERNAL_ENTRIES_MAX).map((r) => ({
    id: r.p.id,
    paidAt: r.p.paidAt,
    invoiceId: r.p.invoiceId,
    invoiceNumber: r.invoiceNumber,
    method: r.p.method as KasseMethod,
    amountCents: r.p.amountCents,
    bonNr: praxiskasseBonNr(r.p.externalRef),
    viaSumup: !!r.p.externalRef?.toLowerCase().startsWith("sumup:"),
  }));
  const byDay = new Map<string, Record<string, number>>();
  for (const e of entries) {
    const d = berlinDateIso(e.paidAt);
    const m = byDay.get(d) ?? {};
    m[e.method] = (m[e.method] ?? 0) + e.amountCents;
    byDay.set(d, m);
  }
  const days = [...byDay.entries()].map(([date, byMethod]) => ({ date, byMethod, totalCents: Object.values(byMethod).reduce((s, x) => s + x, 0) }));
  return { from: range.data.from, to: range.data.to, entries, days, truncated };
}

const METHOD_CSV: Record<string, string> = { cash: "Bar", card: "Karte", voucher: "Gutschein" };

/**
 * CSV der Kassenvermerke (Recht cash.export; Semikolon, Dezimalkomma, UTF-8 mit BOM). Formel-Injection: Textzellen
 * (Rechnungsnummer – auch aus Altbestand –, Bon-Nr.) werden neutralisiert; der Betrag ist eine vom Server erzeugte Zahl
 * und bleibt eine Zahl (auch negativ, z. B. „-12,50“ bei Erstattungen – sonst würde der Formelschutz sie zu Text).
 * Mehr als EXTERNAL_ENTRIES_MAX Einträge: Fehler statt still abgeschnitten.
 */
export async function externalRegisterCsv(auth: AuthContext, from: string, to: string) {
  assertCan(auth, "cash.export");
  const org = auth.organization.id;
  const list = await loadExternalRegisterEntries(org, from, to);
  if (list.truncated) throw new KasseError(`Mehr als ${EXTERNAL_ENTRIES_MAX} Kassenvermerke im Zeitraum – bitte den Zeitraum verkleinern.`);
  const cents = (c: number) => `${c < 0 ? "-" : ""}${Math.floor(Math.abs(c) / 100)},${String(Math.abs(c) % 100).padStart(2, "0")}`;
  const time = (d: Date) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(d);
  const text = (v: string) => neutralizeCsvCell(v);
  const rows: unknown[][] = [
    ["Datum", "Uhrzeit", "Rechnungsnummer", "Zahlart", "Betrag", "Bon-Nr. Praxiskasse"],
    ...list.entries.map((e) => [
      dateDeIso(berlinDateIso(e.paidAt)),
      time(e.paidAt),
      text(e.invoiceNumber ?? ""),
      METHOD_CSV[e.method] ?? text(e.method),
      cents(e.amountCents),
      text(e.bonNr ?? ""),
    ]),
  ];
  const [o] = await withOrg(org, (tx) => tx.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, org)));
  await audit({ organizationId: org, userId: auth.user.id, action: "kasse.kassenvermerke_export", entity: "organization", entityId: org, meta: { from: list.from, to: list.to, count: list.entries.length } });
  // neutralize: false – Textzellen sind oben einzeln neutralisiert, der Betrag soll Zahl bleiben
  return { text: writeCsv(rows, { neutralize: false }), filename: `kassenvermerke-${(o?.slug ?? "praxis").replace(/[^a-z0-9-]/g, "")}-${list.from}-${list.to}.csv`, count: list.entries.length };
}

const dateDeIso = (iso: string) => iso.split("-").reverse().join(".");

// ───────────────────────── Einlagen / Entnahmen ─────────────────────────
export async function addCashMovement(auth: AuthContext, input: MovementInput) {
  assertCan(auth, "cash.write");
  const org = auth.organization.id;
  const parsed = movementInput.parse(input);
  const signed = MOVEMENT_SIGN[parsed.kind] * parsed.amountCents;
  const request = formRequest(parsed.requestId, parsed);
  try {
    // Bewegung und Audit-Eintrag in EINER Transaktion – nie Fiskaldaten ohne Audit
    return await withOrg(org, async (tx) => {
      const earlier = await earlierRequest(tx, org, "kasse.movement", request);
      if (earlier) {
        const [booked] = await tx.select().from(cashMovements).where(and(eq(cashMovements.organizationId, org), eq(cashMovements.id, earlier.entityId!)));
        if (!earlier.same) throw new KasseError(alreadyBooked(`${money(Math.abs(booked.amountCents))} im Kassenbuch erfasst`, "Bitte das Kassenbuch prüfen. Für einen weiteren Eintrag die Seite neu laden."));
        return booked;
      }
      // eigene Praxiskasse: keine zweite Kasse – das Kassenbuch führt die Praxiskasse
      if (await externalRegisterActive(tx, org)) throw new KasseError(EXTERNAL_REGISTER_ACTIVE);
      const [row] = await tx.insert(cashMovements).values({ organizationId: org, kind: parsed.kind, amountCents: signed, reason: parsed.reason, createdBy: auth.user.id }).returning();
      await audit({ organizationId: org, userId: auth.user.id, action: "kasse.movement", entity: "cash_movement", entityId: row.id, meta: { kind: parsed.kind, amountCents: signed, ...requestAudit(request) } }, tx);
      return row;
    });
  } catch (e) {
    const m = dbMessage(e);
    if (m) throw new KasseError(m);
    throw e;
  }
}

// ───────────────────────── Tagesabschluss (Z-Bon) ─────────────────────────
export type CloseResult = ClosingRow & { registration: "none" | "ok" | "pending" };

/** Zeitpunkt des Abschlusses: Ende des Buchungstags, für heute jetzt (alles bis dahin Offene gehört hinein) */
function closingTime(businessDate: string, now = new Date()) {
  const end = dayEnd(businessDate);
  return end.getTime() <= now.getTime() ? new Date(end.getTime() - 1) : now;
}

/** Buchungstag prüfen (nicht in der Zukunft, nach dem letzten Abschluss) */
function assertNotFuture(businessDate: string) {
  if (businessDate > berlinDateIso()) throw new KasseError("Ein Tag in der Zukunft kann nicht abgeschlossen werden.");
}
function assertAfterLast(businessDate: string, prev: ClosingRow | null) {
  if (prev && businessDate <= prev.businessDate) {
    throw new KasseError(prev.businessDate === businessDate ? "Dieser Tag ist bereits abgeschlossen." : "Der Buchungstag liegt vor dem letzten Abschluss.");
  }
}

/** Soll-Bestand zu einem Buchungstag – dieselbe Auswahl und Rechnung wie closeDay, nur gelesen (Vorschau im Formular) */
export async function expectedCash(auth: AuthContext, day: string): Promise<ExpectedCash> {
  assertCan(auth, "cash.write");
  const org = auth.organization.id;
  const parsed = isoDate.safeParse(day);
  if (!parsed.success || Number.isNaN(Date.parse(parsed.data))) throw new KasseError("Datum ungültig");
  const businessDate = parsed.data;
  assertNotFuture(businessDate);
  return withOrg(org, async (tx) => {
    const prev = await lastClosing(tx, org);
    assertAfterLast(businessDate, prev);
    const closedAt = closingTime(businessDate);
    const items = await loadItems(tx, org, { openUntil: closedAt });
    const calc = computeClosing({
      zNumber: (prev?.number ?? 0) + 1,
      firstBonNr: (prev?.lastBonNr ?? 0) + 1,
      closedAt,
      openingCents: 0,
      openingIsNew: !prev,
      denominations: {},
      payments: items.payments,
      movements: items.movements,
    });
    return { businessDate, openingCents: prev ? prev.countedCashCents : null, expectedWithoutOpeningCents: calc.cashPaymentsCents + calc.movementsCents, entries: items.payments.length + items.movements.length };
  });
}

/**
 * Erstellt den Kassenabschluss. Pro Praxis serialisiert (Advisory-Lock) → Z-Nummer lückenlos; ein DB-Trigger prüft
 * Nummer, Hash-Kette und Datumsreihenfolge zusätzlich. Abschluss, Zuordnung der Zahlungen und Audit-Eintrag sind EINE
 * Transaktion – schlägt etwas fehl, entsteht keine Lücke. Die Bons werden als unveränderlicher Snapshot gespeichert.
 *
 * Die Meldung an den TSE-/DSFinV-K-Dienst (fiskaly) ist ein externer Aufruf und daher bewusst NICHT Teil der
 * DB-Transaktion: sie erfolgt nach dem Commit, idempotent über die Abschluss-ID, und kann bei einem Ausfall über
 * „Meldung wiederholen“ nachgeholt werden (Zustand „ausstehend“ im Z-Bon). So entsteht nie eine TSE-Meldung ohne Z-Bon.
 */
export async function closeDay(auth: AuthContext, input: ClosingInput): Promise<CloseResult> {
  assertCan(auth, "cash.write");
  const org = auth.organization.id;
  const parsedInput = closingInput.parse(input);
  assertNotFuture(parsedInput.businessDate);
  let denominations: Record<string, number>;
  try {
    denominations = normalizeDenominations(parsedInput.denominations);
  } catch (e) {
    throw new KasseError(e instanceof Error ? e.message : "Zählprotokoll ungültig.");
  }
  const withTse = !fiscalIsTestMode();
  // ohne das angezeigte Soll – es ändert den Abschluss nicht
  const request = formRequest(parsedInput.requestId, { ...parsedInput, denominations, shown: null });

  let created: ClosingRow;
  let repeated = false;
  try {
    created = await withOrg(org, async (tx) => {
      const earlier = await earlierRequest(tx, org, "kasse.close", request);
      if (earlier) {
        const [closing] = await tx.select().from(cashClosings).where(and(eq(cashClosings.organizationId, org), eq(cashClosings.id, earlier.entityId!)));
        if (!earlier.same) throw new KasseError(alreadyBooked(`der ${dateDeIso(closing.businessDate)} abgeschlossen (Z-Bon Nr. ${closing.number})`, "Ein Abschluss ist endgültig – bitte die Seite neu laden und den Z-Bon prüfen."));
        repeated = true;
        return closing;
      }
      await lockClosing(tx, org);
      // eigene Praxiskasse: Tagesabschluss/Z-Bon macht die Praxiskasse (Einstellung unter dem Kassen-Lock geprüft)
      if (await externalRegisterActive(tx, org)) throw new KasseError(EXTERNAL_REGISTER_ACTIVE);
      const prev = await lastClosing(tx, org);
      assertAfterLast(parsedInput.businessDate, prev);
      const closedAt = closingTime(parsedInput.businessDate);
      const items = await loadItems(tx, org, { openUntil: closedAt });
      const number = (prev?.number ?? 0) + 1;
      const firstBonNr = (prev?.lastBonNr ?? 0) + 1;
      const openingCents = prev ? prev.countedCashCents : (parsedInput.openingCents ?? 0);
      const operator = { id: auth.user.id, name: auth.user.name };
      const calc = computeClosing({
        zNumber: number,
        firstBonNr,
        closedAt,
        openingCents,
        openingIsNew: !prev,
        denominations,
        differenceReason: parsedInput.differenceReason ?? null,
        payments: items.payments,
        movements: items.movements,
        operator,
      });
      const current: ExpectedCash = { businessDate: parsedInput.businessDate, openingCents: prev ? prev.countedCashCents : null, expectedWithoutOpeningCents: calc.cashPaymentsCents + calc.movementsCents, entries: items.payments.length + items.movements.length };
      const { shown } = parsedInput;
      // nie mit Zahlen abschließen, die niemand gesehen hat – auch nicht, wenn schon eine Begründung eingetragen ist
      if (shown && (shown.day !== parsedInput.businessDate || shown.cents !== calc.expectedCashCents)) {
        throw new KasseDifferenceError(
          `Das Soll hat sich geändert: zum ${dateDeIso(parsedInput.businessDate)} jetzt ${money(calc.expectedCashCents)}, Differenz ${money(calc.differenceCents)}. Bitte prüfen${calc.differenceCents !== 0 ? ", Begründung anpassen" : ""} und neu bestätigen.`,
          current,
        );
      }
      // gleiche Summe, aber andere Vorgänge (z. B. neue Kartenzahlung): ebenso neu prüfen lassen
      if (shown && shown.entries !== current.entries) {
        throw new KasseDifferenceError(`Seit der Anzeige haben sich die Vorgänge geändert: ${current.entries} statt ${shown.entries} gehören zum ${dateDeIso(parsedInput.businessDate)} in diesen Abschluss (z. B. eine neue Kartenzahlung). Bitte prüfen und neu bestätigen.`, current);
      }
      if (calc.differenceCents !== 0 && !parsedInput.differenceReason) {
        throw new KasseDifferenceError(
          `Soll zum ${dateDeIso(parsedInput.businessDate)} aktuell ${money(calc.expectedCashCents)}, Differenz ${money(calc.differenceCents)}. Bei einer Kassendifferenz ist eine Begründung Pflicht.`,
          current,
        );
      }

      const id = randomUUID();
      const tse = closingTse(withTse, items.payments);
      const totals: CashClosingTotals = calc.totals;
      const createdAt = new Date();
      const values = {
        id,
        organizationId: org,
        number,
        businessDate: parsedInput.businessDate,
        closedAt,
        createdAt,
        openingCents,
        cashPaymentsCents: calc.cashPaymentsCents,
        movementsCents: calc.movementsCents,
        expectedCashCents: calc.expectedCashCents,
        countedCashCents: calc.countedCashCents,
        differenceCents: calc.differenceCents,
        denominations,
        totals,
        paymentCount: items.payments.length,
        movementCount: items.movements.length,
        firstBonNr,
        lastBonNr: calc.lastBonNr,
        itemsDigest: calc.itemsDigest,
        tse,
        bons: serializeBons(calc.bons),
        differenceReason: parsedInput.differenceReason ?? null,
        note: parsedInput.note ?? null,
        createdBy: auth.user.id,
      };
      const prevHash = prev?.hash ?? null;
      const hash = chainHash(prevHash, closingHashContent(values));
      const [row] = await tx.insert(cashClosings).values({ ...values, prevHash, hash }).returning();
      const payIds = items.payments.map((p) => p.id);
      const movIds = items.movements.map((m) => m.id);
      if (payIds.length) {
        const upd = await tx
          .update(payments)
          .set({ cashClosingId: id })
          .where(and(eq(payments.organizationId, org), inArray(payments.id, payIds), isNull(payments.cashClosingId)))
          .returning({ id: payments.id });
        if (upd.length !== payIds.length) throw new KasseError("Zahlungen haben sich während des Abschlusses geändert. Bitte erneut versuchen.");
      }
      if (movIds.length) {
        const upd = await tx
          .update(cashMovements)
          .set({ cashClosingId: id })
          .where(and(eq(cashMovements.organizationId, org), inArray(cashMovements.id, movIds), isNull(cashMovements.cashClosingId)))
          .returning({ id: cashMovements.id });
        if (upd.length !== movIds.length) throw new KasseError("Kassenbuch hat sich während des Abschlusses geändert. Bitte erneut versuchen.");
      }
      await audit(
        {
          organizationId: org,
          userId: auth.user.id,
          action: "kasse.close",
          entity: "cash_closing",
          entityId: row.id,
          meta: { number: row.number, businessDate: row.businessDate, differenceCents: row.differenceCents, tse: row.tse.mode, ...requestAudit(request) },
        },
        tx,
      );
      return row;
    });
  } catch (e) {
    if (e instanceof KasseError) throw e;
    const m = dbMessage(e);
    if (m) throw new KasseError(m);
    throw e;
  }
  if (created.tse.mode !== "fiskaly") return { ...created, registration: "none" };
  // zweiter Versuch: keine zweite Meldung an den TSE-Dienst – eine ausstehende holt „Meldung wiederholen“ am Z-Bon nach
  if (repeated) {
    const [reg] = await withOrg(org, (tx) =>
      tx.select({ id: cashClosingRegistrations.id }).from(cashClosingRegistrations).where(and(eq(cashClosingRegistrations.organizationId, org), eq(cashClosingRegistrations.cashClosingId, created.id))),
    );
    return { ...created, registration: reg ? "ok" : "pending" };
  }
  const reg = await registerClosing(org, created).catch(() => null);
  return { ...created, registration: reg ? "ok" : "pending" };
}

/** TSE-Kennzeichnung des Abschlusses (ohne externen Aufruf – die Meldung folgt nach dem Commit). */
function closingTse(withTse: boolean, pays: KassePayment[]): CashClosingTse {
  const refs = pays.map((p) => p.tse).filter((r): r is NonNullable<typeof r> => !!r);
  const testSignatures = refs.some((r) => r.isTest);
  if (!withTse) {
    return { mode: "none", testSignatures, tssSerial: null, transactionNumber: null, signatureCounter: null, exportRef: null, note: NO_TSE_NOTE };
  }
  const real = refs.filter((x) => !x.isTest);
  const lastRef = real[real.length - 1];
  return {
    mode: "fiskaly",
    testSignatures,
    tssSerial: lastRef?.serial ?? null,
    transactionNumber: lastRef?.number ?? null,
    signatureCounter: lastRef?.signatureCounter ?? null,
    exportRef: null,
    registration: "pending",
    note: null,
  };
}

/**
 * Meldet einen gespeicherten Abschluss an den TSE-/DSFinV-K-Dienst (idempotent: Abschluss-ID als Schlüssel, Ergebnis
 * je Abschluss genau einmal in cash_closing_registrations). Fehler werden nur protokolliert (ohne Anbieter-Details an
 * die Oberfläche); der Abschluss bleibt „Meldung ausstehend“ und kann erneut gemeldet werden.
 */
async function registerClosing(org: string, row: ClosingRow): Promise<RegistrationRow | null> {
  const [existing] = await withOrg(org, (tx) =>
    tx.select().from(cashClosingRegistrations).where(and(eq(cashClosingRegistrations.organizationId, org), eq(cashClosingRegistrations.cashClosingId, row.id))),
  );
  if (existing) return existing;
  let port: ReturnType<typeof getFiscalPort>;
  try {
    port = getFiscalPort();
  } catch (e) {
    log.error("kasse.registration.not_configured", { error: e });
    return null;
  }
  if (!port.registerCashPointClosing) {
    log.error("kasse.registration.unsupported", { kind: port.vendor });
    return null;
  }
  const bons = row.bons ? reviveBons(row.bons) : [];
  const payMap = new Map<string, { type: "Bar" | "Unbar"; name: string; amountCents: number }>();
  for (const b of bons)
    for (const p of b.payments) {
      const k = `${p.typ}|${p.name}`;
      const e = payMap.get(k) ?? { type: p.typ, name: p.name, amountCents: 0 };
      e.amountCents += p.amountCents;
      payMap.set(k, e);
    }
  let r: { closingRef: string; tssSerial?: string | null };
  try {
    r = await port.registerCashPointClosing({ closingId: row.id, number: row.number, businessDate: row.businessDate, payments: [...payMap.values()], businessCases: row.totals.businessCases });
  } catch (e) {
    log.error("kasse.registration.failed", { error: e, count: row.number });
    await audit({ organizationId: org, action: "kasse.close_registration_failed", entity: "cash_closing", entityId: row.id, meta: { number: row.number } }).catch(() => undefined);
    return null;
  }
  return withOrg(org, async (tx) => {
    const [ins] = await tx
      .insert(cashClosingRegistrations)
      .values({ organizationId: org, cashClosingId: row.id, vendor: port.vendor, closingRef: String(r.closingRef).slice(0, 200), tssSerial: r.tssSerial ? String(r.tssSerial).slice(0, 100) : null })
      .onConflictDoNothing()
      .returning();
    if (ins) await audit({ organizationId: org, action: "kasse.close_registered", entity: "cash_closing", entityId: row.id, meta: { number: row.number } }, tx);
    if (ins) return ins;
    const [again] = await tx.select().from(cashClosingRegistrations).where(and(eq(cashClosingRegistrations.organizationId, org), eq(cashClosingRegistrations.cashClosingId, row.id)));
    return again ?? null;
  });
}

/** „Meldung wiederholen“ für einen Abschluss mit ausstehender TSE-Meldung. */
export async function retryClosingRegistration(auth: AuthContext, id: string) {
  assertCan(auth, "cash.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(id).success) throw new KasseError("Abschluss nicht gefunden.");
  const [row] = await withOrg(org, (tx) => tx.select().from(cashClosings).where(and(eq(cashClosings.organizationId, org), eq(cashClosings.id, id))));
  if (!row) throw new KasseError("Abschluss nicht gefunden.");
  if (row.tse.mode !== "fiskaly") throw new KasseError("Dieser Abschluss wurde ohne TSE erstellt.");
  if (fiscalIsTestMode()) throw new KasseError("Keine TSE angebunden.");
  const reg = await registerClosing(org, row);
  if (!reg) throw new KasseError("Die Meldung an den TSE-Dienst ist fehlgeschlagen. Bitte später erneut versuchen oder den Support kontaktieren.");
  return reg;
}

// ───────────────────────── Anzeige / PDF ─────────────────────────
/** Praxisangaben für Z-Bon/Export – bewusst ohne settings und sonstige Konfiguration */
const orgCols = {
  id: organizations.id,
  slug: organizations.slug,
  name: organizations.name,
  legalName: organizations.legalName,
  street: organizations.street,
  zip: organizations.zip,
  city: organizations.city,
  taxNumber: organizations.taxNumber,
  vatId: organizations.vatId,
  settings: organizations.settings,
};
type OrgInfo = { id: string; slug: string; settings: unknown; name: string; legalName: string | null; street: string | null; zip: string | null; city: string | null; taxNumber: string | null; vatId: string | null };

/** Bons eines Abschlusses: Snapshot (ab 0016) bzw. Rekonstruktion aus den Zahlungen (Altbestand). */
function bonsOf(row: ClosingRow, items: { payments: KassePayment[]; movements: KasseMovement[] }, operator: { id: string; name: string } | null): Bon[] {
  if (row.bons) return reviveBons(row.bons);
  return buildBons({
    zNumber: row.number,
    firstBonNr: row.firstBonNr,
    closedAt: row.closedAt,
    openingCents: row.openingCents,
    openingIsNew: row.number === 1,
    differenceCents: row.differenceCents,
    differenceReason: row.differenceReason,
    payments: items.payments,
    movements: items.movements,
    operator,
  });
}

async function loadClosing(tx: Tx, org: string, id: string) {
  const [row] = await tx.select().from(cashClosings).where(and(eq(cashClosings.organizationId, org), eq(cashClosings.id, id)));
  if (!row) return null;
  const items = await loadItems(tx, org, { closingIds: [row.id] });
  const chain = await tx.select().from(cashClosings).where(and(eq(cashClosings.organizationId, org), lte(cashClosings.number, row.number))).orderBy(asc(cashClosings.number));
  const [o] = await tx.select(orgCols).from(organizations).where(eq(organizations.id, org));
  const [creator] = row.createdBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, row.createdBy)) : [];
  const [registration] = await tx.select().from(cashClosingRegistrations).where(and(eq(cashClosingRegistrations.organizationId, org), eq(cashClosingRegistrations.cashClosingId, row.id)));
  const bons = bonsOf(row, items, creator ? { id: row.createdBy!, name: creator.name } : null);
  const { settings, ...organization } = o;
  return {
    closing: row,
    organization,
    registerId: registerOf({ ...o, settings }).kasseId,
    createdByName: creator?.name ?? null,
    registration: registration ?? null,
    payments: items.payments,
    movements: items.movements,
    bons,
    chainOk: verifyClosingRows(chain) === -1,
    digestOk: itemsDigest(items.payments, items.movements) === row.itemsDigest,
  };
}

export async function getClosing(auth: AuthContext, id: string) {
  assertCan(auth, "cash.read");
  return withOrg(auth.organization.id, (tx) => loadClosing(tx, auth.organization.id, id));
}

export async function zBonPdfForOrg(org: string, id: string) {
  const data = await withOrg(org, (tx) => loadClosing(tx, org, id));
  if (!data) return null;
  const bytes = await renderZBonPdf({
    closing: data.closing,
    organization: data.organization,
    createdByName: data.createdByName,
    registerId: data.registerId,
    registration: data.registration,
    chainOk: data.chainOk && data.digestOk,
  });
  return { bytes, filename: `Z-Bon-${data.closing.number}-${data.closing.businessDate}.pdf` };
}

// ───────────────────────── DSFinV-K ─────────────────────────
function registerOf(o: Pick<OrgInfo, "id" | "slug" | "settings">): DsfinvkRegister {
  const k = (((o.settings ?? {}) as Record<string, unknown>).kasse ?? {}) as { kasseId?: unknown; serial?: unknown };
  const fallback = `PODOCRM-${o.slug}`.slice(0, 50);
  const kasseId = typeof k.kasseId === "string" && k.kasseId.trim() ? k.kasseId.trim().slice(0, 50) : fallback;
  return {
    kasseId,
    brand: "PodoHero",
    model: "PodoHero Cloud-Kasse",
    serial: typeof k.serial === "string" && k.serial.trim() ? k.serial.trim().slice(0, 70) : `${kasseId}-${o.id.slice(0, 8)}`,
    swBrand: "PodoHero",
    swVersion: process.env.APP_VERSION?.slice(0, 50) || "0.1.0",
  };
}

export const exportRangeInput = z
  .object({ from: isoDate, to: isoDate })
  .refine((r) => r.from <= r.to, "„Von“ liegt nach „Bis“.")
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= 3 * 366, "Zeitraum höchstens drei Jahre.");

/** DSFinV-K-Export – eigenes Recht (Inhaber:in, Steuerberatung), nicht jedes Rechnungs-Leserecht. */
export async function buildDsfinvkExport(auth: AuthContext, from: string, to: string) {
  assertCan(auth, "cash.export");
  const org = auth.organization.id;
  const data = await withOrg(org, async (tx) => {
    const [o] = await tx.select(orgCols).from(organizations).where(eq(organizations.id, org));
    // ganze Kette bis zum Ende des Zeitraums prüfen (Hash, Nummern, Belegnummern) – bei Bruch kein Export
    const chain = await tx.select().from(cashClosings).where(and(eq(cashClosings.organizationId, org), lte(cashClosings.businessDate, to))).orderBy(asc(cashClosings.number));
    const broken = verifyClosingRows(chain);
    if (broken !== -1) throw new KasseError(`Die Hash-Kette der Kassenabschlüsse ist ab Z ${chain[broken].number} ungültig. Export abgebrochen – bitte Support kontaktieren.`);
    const rows = chain.filter((r) => r.businessDate >= from);
    const items = await loadItems(tx, org, { closingIds: rows.map((r) => r.id) });
    const regs = rows.length
      ? await tx.select().from(cashClosingRegistrations).where(and(eq(cashClosingRegistrations.organizationId, org), inArray(cashClosingRegistrations.cashClosingId, rows.map((r) => r.id))))
      : [];
    const creatorIds = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
    const creators = creatorIds.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, creatorIds)) : [];
    return { o, rows, items, regs, creators };
  });
  const closings: DsfinvkClosing[] = data.rows.map((row) => {
    const pays = data.items.payments.filter((p) => p.closingId === row.id);
    const movs = data.items.movements.filter((m) => m.closingId === row.id);
    const creator = data.creators.find((c) => c.id === row.createdBy);
    const bons = bonsOf(row, { payments: pays, movements: movs }, creator ? { id: creator.id, name: creator.name } : null);
    const lastNr = bons.length ? bons[bons.length - 1].bonNr : row.firstBonNr - 1;
    if (lastNr !== row.lastBonNr || itemsDigest(pays, movs) !== row.itemsDigest) {
      throw new KasseError(`Kassenabschluss Z ${row.number} ist inkonsistent (Belege passen nicht zum Abschluss). Bitte Support kontaktieren.`);
    }
    const serials = new Set<string>();
    for (const b of bons) if (b.tse && !b.tse.isTest) serials.add(b.tse.serial);
    const reg = data.regs.find((r) => r.cashClosingId === row.id);
    const closingSerial = reg?.tssSerial ?? (row.tse.mode === "fiskaly" ? row.tse.tssSerial : null);
    if (closingSerial) serials.add(closingSerial);
    return { number: row.number, businessDate: row.businessDate, createdAt: row.createdAt, bons, tseSerials: [...serials] };
  });
  const o = data.o;
  const bytes = await buildDsfinvkZip(
    { name: o.legalName || o.name, street: o.street, zip: o.zip, city: o.city, taxNumber: o.taxNumber, vatId: o.vatId },
    registerOf(o),
    closings,
    { from, to },
  );
  await audit({ organizationId: org, userId: auth.user.id, action: "kasse.dsfinvk_export", entity: "organization", entityId: org, meta: { from, to, closings: closings.length } });
  return { bytes, closings: closings.length, filename: `dsfinvk-${o.slug.replace(/[^a-z0-9-]/g, "")}-${from}-${to}.zip` };
}

/** Anzahl der Abschlüsse im Zeitraum (Vorschau auf der Exportseite) */
export async function closingsInRange(auth: AuthContext, from: string, to: string) {
  assertCan(auth, "cash.export");
  const org = auth.organization.id;
  return withOrg(org, (tx) =>
    tx
      .select({ id: cashClosings.id, number: cashClosings.number, businessDate: cashClosings.businessDate })
      .from(cashClosings)
      .where(and(eq(cashClosings.organizationId, org), gte(cashClosings.businessDate, from), lte(cashClosings.businessDate, to)))
      .orderBy(asc(cashClosings.number)),
  );
}

/**
 * Serverseitige Sperre (zusätzlich zum DB-Trigger): Zahlungen, die einem Z-Bon zugeordnet sind oder zeitlich in einem
 * abgeschlossenen Zeitraum liegen (paid_at ≤ Stichzeitpunkt bzw. an/vor einem abgeschlossenen Buchungstag), dürfen
 * nicht geändert/gelöscht werden. Für künftige Bearbeitungsfunktionen.
 */
export async function assertPaymentsEditable(tx: Tx, org: string, paymentIds: string[]) {
  if (!paymentIds.length) return;
  const rows = await tx.execute<{ id: string }>(sql`
    select p.id from payments p
     where p.organization_id = ${org} and p.id in (${sql.join(paymentIds.map((x) => sql`${x}::uuid`), sql`, `)})
       and (p.cash_closing_id is not null or podo_payment_in_closed_period(p.organization_id, p.paid_at))`);
  if (rows.rows.length) throw new KasseError("Zahlungen eines abgeschlossenen Kassentags (Z-Bon) können nicht geändert werden.");
}
