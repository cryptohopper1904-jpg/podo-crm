import "server-only";
import { servicesByUsage } from "./service-catalog";
import { and, asc, desc, eq, ilike, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { invoiceBookingLink, MAX_DUE_DAYS, practiceWebsite, readDocumentSettings } from "@/lib/practice-documents";
import { withOrg, type Tx } from "@/db";
import {
  appointments,
  billingContacts,
  fiscalTransactions,
  integrationConnections,
  invoiceCredits,
  invoiceLines,
  invoices,
  organizations,
  patients,
  payments,
  products,
  services,
  syncLog,
  treatmentRecords,
  vouchers,
} from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import { getAdapter } from "@/integrations/registry";
import { fiscalRef } from "@/integrations/tse";
import { isRegisterMethod, PRAXISKASSE_REF_PREFIX, PRAXISKASSE_BON_RE, usesExternalRegister } from "@/lib/kasse/model";
import { FiscalSignError, needsSignature, signRegisterPayment, storeSignature, type SignedPayment } from "./fiscal";
import { openVatParts, takePayment, takePaymentAtRate, STORNO_DEPOSITS_NOTE, STORNO_RECEIPTS_NOTE, stornoReceiptNumbers } from "./partial-vat";
import { depositAllowed } from "@/lib/deposit-rules";
import { missingPracticeData, PRACTICE_DATA_HREF, practiceDataMessage } from "@/lib/invoice-required";
import { berlinDateIso, dateDe, money } from "@/lib/format";
import { accountingServiceDate, monthSpanTaxHint, serviceDays, serviceRange } from "@/lib/invoice-view";
import { nextNumber } from "@/lib/numbering";
import {
  addDaysIso,
  computeTotals,
  creditNoteSettlement,
  effectiveVatRate,
  isVatRate,
  lineTotalCents,
  needsTherapeuticConfirmation,
  negateLines,
  remainingVatGroups,
  statusFromPayments,
  validatePayments,
  type VatPart,
  vatPortion,
  voucherBalance,
} from "@/lib/invoice-math";
import { accountingRemark, CREATABLE_KINDS, DEPOSIT_METHODS, DEPOSIT_PAST_ERROR, IMPORTED_APPOINTMENT_NOT_BILLABLE, INTERNAL_NOTE_PREFIX, INVOICE_KIND_LABEL, PAYMENT_METHODS, THERAPEUTIC_LABEL } from "@/lib/invoice-labels";
import { inTreatmentSuffix, resolveProductVat, type VatRuleLine } from "@/lib/product-vat";
import { bookSaleStock, lockProducts, ProductError, productsForInvoice, restoreSaleStock } from "./products";
import { buildInvoiceSnapshot, copaymentNoteFor, readInvoiceSnapshot, smallBusinessNoteFor, withSnapshot } from "@/lib/invoice-snapshot";
import { bookingDocumentRetentionEnd } from "@/lib/retention";
import { findInvoiceArchive, reportToInbox, withArchiveCleanup, type PendingFiles } from "./document-archive";
import { archivePaymentReceipts, paymentReceiptsFor, paymentsMissingReceipt, recordPaymentReceipts, reportReceiptRecordFailure } from "./payment-receipts";
import { log } from "@/lib/log";
import { discardStored } from "@/lib/storage";
import { isPrivateOnly } from "@/lib/features";
import { loadDayUnits, sameDayDocuments, sameDayGroups, unitId, type DayUnit } from "./same-day-billing";
import { insuranceTreatmentsFor, insuranceQuestion } from "./private-insurance-overlap";

export class InvoiceError extends Error {}

/** Pflichtangaben der Praxis fehlen (§ 14 Abs. 4 UStG) – `link` führt direkt zu den Einstellungen */
export class PracticeDataError extends InvoiceError {
  readonly link = { href: PRACTICE_DATA_HREF, label: "Praxisdaten ergänzen" };
}

/** vor dem Ausstellen: Ein Beleg ohne Pflichtangaben ließe sich danach nicht mehr korrigieren, nur stornieren */
export function assertPracticeData(o: OrgRow, doc: { kind: string; totalCents: number; multiVoucher?: boolean }) {
  const missing = missingPracticeData(o, doc);
  if (missing.length) throw new PracticeDataError(practiceDataMessage(missing));
}

/** Fehler der Bestandsbuchung (Grenzen) als Rechnungsfehler melden */
async function asInvoiceError<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ProductError) throw new InvoiceError(e.message);
    throw e;
  }
}


/** Offene Anzahlung zur Behandlung, die dieser Beleg nicht anrechnen kann (Sackgasse) – Link auf die Anzahlung */
export class OpenDepositError extends InvoiceError {
  constructor(
    message: string,
    readonly deposit: { id: string; number: string | null },
  ) {
    super(message);
  }
}

/**
 * Weicher Doppel-Schutz: Für dieselbe Person gibt es am selben Leistungsdatum schon einen gültigen Beleg mit derselben
 * Leistung (Positionen ohne Termin-/Doku-Bezug) bzw. zu einer anderen Doku/einem anderen Termin dieses Tags
 * (sameDayDocuments). Kein harter Block – zwei gleiche Leistungen an einem Tag können
 * richtig sein –, aber erst nach ausdrücklicher Bestätigung genau dieses Belegs (duplicateAck).
 */
export class DuplicateInvoiceError extends InvoiceError {
  constructor(
    message: string,
    /** `id` = Bestätigung (duplicateAck); `href`/`label` ersetzen den Link auf den Beleg, href null = kein Link */
    readonly duplicate: { id: string; number: string | null; href?: string | null; label?: string },
  ) {
    super(message);
  }
}

export { stornoReceiptNumbers } from "./partial-vat";

/** leer → null; Zeilenumbrüche vereinheitlichen (Textarea sendet \r\n, im PDF sonst „?“; Länge zählt wie im Formular) */
const emptyToNull = (v: unknown) => (typeof v === "string" ? (v.trim() === "" ? null : v.replace(/\r\n?/g, "\n")) : v);
const optUuid = z.preprocess(emptyToNull, z.uuid().nullable().optional());
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum ungültig");

export const lineInput = z.object({
  serviceId: optUuid,
  /** Sammelrechnung: abgerechnete Behandlung (Doku-Eintrag) – verhindert Doppelabrechnung */
  treatmentRecordId: optUuid,
  /** Rechnung aus dem Termin: abgerechneter Termin – verhindert Doppelabrechnung */
  appointmentId: optUuid,
  description: z.string().trim().max(300).default(""),
  quantity: z.coerce.number().positive("Menge muss größer 0 sein").max(9999),
  factor: z.coerce.number().positive("Faktor muss größer 0 sein").max(99),
  unitPriceCents: z.coerce.number().int().min(0, "Preis darf nicht negativ sein").max(10_000_000),
  vatRate: z.coerce.number().int(),
  /** Produktverkauf (Katalog „Produkte“); dann kein serviceId */
  productId: optUuid,
  /** Produkt in der Behandlung angewendet → 0 % (nur mit Heilbehandlung auf demselben Beleg, src/lib/product-vat.ts) */
  inTreatment: z.boolean().default(false),
  /** Sammelrechnung: Index der Behandlungsposition, zu der das angewendete Produkt gehört */
  treatmentLine: z.number().int().min(0).max(99).nullable().optional(),
  /** Position aus einer angerechneten Quittung übernommen – deren festgeschriebenes Leistungsdatum gilt */
  fromReceipt: z.boolean().optional(),
});
export type LineInput = z.infer<typeof lineInput>;

export const paymentInput = z.object({
  method: z.enum(PAYMENT_METHODS),
  amountCents: z.number().int(),
  voucherCode: z.preprocess(emptyToNull, z.string().trim().max(40).nullable().optional()),
  externalRef: z.preprocess(emptyToNull, z.string().trim().max(120).nullable().optional()),
  /**
   * Bon-Nr. der eigenen Praxiskasse (nur bei aktiver Einstellung und Bar/Karte/Gutschein). Gespeichert als
   * external_ref „praxiskasse:<Nr>“ – das Präfix setzt der Server, nie der Client.
   */
  registerReceiptNo: z.preprocess(
    emptyToNull,
    z.string().trim().max(40, "Bon-Nr. der Praxiskasse: höchstens 40 Zeichen.").regex(PRAXISKASSE_BON_RE, "Bon-Nr. der Praxiskasse: nur Buchstaben, Ziffern, „-“ und „/“, am Anfang ein Buchstabe oder eine Ziffer.").nullable().optional(),
  ),
});
export type PaymentInput = z.infer<typeof paymentInput>;

export const invoiceInput = z.object({
  kind: z.enum(CREATABLE_KINDS),
  patientId: optUuid,
  billingContactId: optUuid,
  /**
   * Leistungsdatum (§ 14 Abs. 4 Nr. 6 UStG) für Positionen ohne Termin-/Doku-Bezug; leer → Rechnungsdatum. Darf in der
   * Vergangenheit liegen; das Rechnungsdatum selbst ist kein Eingabefeld (immer heute, siehe createInvoice).
   * Bei verknüpften Terminen/Behandlungen ignoriert – deren Datum gilt.
   */
  serviceDate: z.preprocess((v) => (v === "" || v === null ? undefined : v), isoDate.optional()),
  /** Sammelrechnung ohne Bezug: letzter Tag des Leistungszeitraums (§ 31 Abs. 4 UStDV); leer = ein Tag */
  serviceDateTo: z.preprocess((v) => (v === "" || v === null ? undefined : v), isoDate.optional()),
  /** leer → Standard-Zahlungsziel der Praxis (Einstellungen → Belege) */
  dueDays: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.number().int().min(0).max(MAX_DUE_DAYS).optional()),
  therapeuticConfirmed: z.boolean().default(false),
  /** woher die USt-Wächter-Bestätigung kommt: aktiv angehakt oder aus der Praxis-Einstellung übernommen */
  therapeuticSource: z.enum(["manual", "setting"]).optional(),
  notes: z.preprocess(emptyToNull, z.string().trim().max(2000).nullable().optional()),
  lines: z.array(lineInput).min(1, "Mindestens eine Position anlegen").max(100),
  payments: z.array(paymentInput).max(10).default([]),
  /** Anzahlungen (Quittungen, kind = deposit) der Person, die auf diese Rechnung angerechnet werden */
  depositIds: z.array(z.uuid()).max(100).default([]),
  /** bezahlte normale Quittungen (kind = receipt) der Person, die als Teilrechnungen auf die Sammelrechnung angerechnet werden */
  receiptIds: z.array(z.uuid()).max(400).default([]),
  /** Leistungsjahr der Sammelrechnung: nur Quittungen aus diesem Jahr sind anrechenbar (Standard: Jahr des Rechnungsdatums) */
  collectiveYear: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.number().int().min(2000).max(2100).optional()),
  /** Bestätigung „Trotzdem erstellen“: ID genau des Belegs, auf den der Hinweis zeigte (DuplicateInvoiceError); mehrere
   *  nacheinander bestätigte Belege durch Komma getrennt. Ebenso bestätigt werden Verordnungen (private-insurance-overlap)
   *  und zwei Leistungen desselben Tages auf diesem Beleg (IDs der Dokus/Termine). */
  duplicateAck: z.preprocess(emptyToNull, z.string().max(15_000).regex(/^[0-9a-f-]{36}(,[0-9a-f-]{36})*$/i, "Bestätigung ungültig.").nullable().optional()),
});
type ParsedInvoiceInput = z.infer<typeof invoiceInput>;
/** Positionen ohne Termin-/Doku-Bezug und ohne Anzahlungen dürfen die Felder weglassen. */
export type InvoiceInput = Omit<ParsedInvoiceInput, "depositIds" | "receiptIds" | "collectiveYear" | "duplicateAck" | "lines" | "serviceDate" | "serviceDateTo"> & {
  serviceDate?: string | null;
  serviceDateTo?: string | null;
  collectiveYear?: number;
  duplicateAck?: string | null;
  depositIds?: string[];
  receiptIds?: string[];
  lines: (Omit<LineInput, "appointmentId" | "productId" | "inTreatment" | "treatmentLine"> & {
    appointmentId?: string | null;
    productId?: string | null;
    inTreatment?: boolean;
    treatmentLine?: number | null;
  })[];
};

export type OrgRow = typeof organizations.$inferSelect;

export async function loadOrg(tx: Tx, org: string): Promise<OrgRow> {
  const [o] = await tx.select().from(organizations).where(eq(organizations.id, org));
  if (!o) throw new InvoiceError("Praxis nicht gefunden.");
  return o;
}

/**
 * Momentaufnahme der Belegangaben (Praxis, Bankverbindung, Empfänger:in mit Anschrift, Buchungshinweis) für
 * invoices.issued_snapshot – beim Ausstellen in derselben Transaktion (src/lib/invoice-snapshot.ts).
 */
export async function issuedSnapshot(tx: Tx, org: string, o: OrgRow, patientId: string | null, billingContactId: string | null) {
  const settings = (o.settings ?? {}) as Record<string, unknown>;
  const doc = readDocumentSettings(settings);
  const patient = patientId ? ((await tx.select().from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId))))[0] ?? null) : null;
  const billing = billingContactId
    ? ((await tx.select().from(billingContacts).where(and(eq(billingContacts.organizationId, org), eq(billingContacts.id, billingContactId))))[0] ?? null)
    : null;
  return buildInvoiceSnapshot({
    organization: o,
    letter: { website: practiceWebsite(settings), qualification: doc.qualification, whatsapp: doc.whatsapp },
    booking: invoiceBookingLink(settings, { slug: o.slug, publicUrl: process.env.PUBLIC_URL }),
    patient,
    billingContact: billing,
  });
}

/**
 * PDF des eben ausgestellten Belegs erzeugen und archivieren – in der Transaktion des Ausstellens, aber in einem
 * SAVEPOINT als letzter Schritt: Scheitert die Ablage (Speicher, Schlüssel, Rendern, Guard), wird NUR das Archiv
 * zurückgerollt (Datei sofort entfernt), die Ausstellung samt Zahlungen und TSE-Signatur bleibt bestehen. So kann ein
 * Archivfehler nie zu einer erneuten Ausstellung und damit zu einer zweiten TSE-Signatur führen. Das PDF wird danach
 * aus den festgeschriebenen Daten nachgeholt (beim Abruf, im Hintergrundlauf); die Praxis bekommt eine Meldung.
 * Gibt false zurück, wenn das Archiv nachgeholt werden muss.
 */
export async function archiveIssued(tx: Tx, org: string, invoiceId: string, userId: string, pending: PendingFiles): Promise<boolean> {
  // dynamisch: invoice-delivery importiert dieses Modul (loadInvoiceBundle)
  const { archiveInvoicePdf } = await import("./invoice-delivery");
  const mark = pending.length;
  try {
    await tx.transaction((sp) => archiveInvoicePdf(sp, org, invoiceId, userId, pending));
    return true;
  } catch (e) {
    log.error("invoice.archive_failed", { error: e, invoiceId });
    // der Savepoint ist zurückgerollt → die eben geschriebenen Dateien sind nirgends verzeichnet
    await Promise.all(pending.splice(mark).map((k) => discardStored(k).catch(() => undefined)));
    return false;
  }
}

/** Nach dem COMMIT: Meldung, dass das Archiv-PDF nachgeholt wird (Ausstellung selbst ist gültig). */
export async function reportInvoiceArchivePending(org: string, r: { id: string; number: string | null; archived: boolean }) {
  if (r.archived) return;
  await reportToInbox(
    org,
    `beleg-archiv:${r.id}`,
    `Beleg ${r.number ?? ""}: PDF konnte nicht archiviert werden`,
    `Der Beleg ${r.number ?? ""} ist ausgestellt und gültig, das PDF konnte aber nicht im Beleg-Archiv abgelegt werden. Es wird aus den festgeschriebenen Angaben automatisch nachgeholt (beim Öffnen und im regelmäßigen Hintergrundlauf). Bitte den Beleg NICHT erneut ausstellen. Bleibt der Fehler bestehen, bitte den Support kontaktieren.`,
  );
}

/**
 * Kassenvorgang (Bar, Karte, Gutschein) über die TSE signieren (KassenSichV: jeder Vorgang des Aufzeichnungssystems).
 * Solange kein zertifizierter TSE-Vertrag besteht, läuft der Mock (Test-Signatur) – für echten Betrieb ist eine echte
 * TSE Pflicht. Die vollständige Signatur landet in fiscal_transactions; bei Bar zusätzlich die Kurzreferenz in
 * payments.external_ref (Anzeige/Altbestand).
 */
async function signPayment(inv: { id: string; number?: string | null }, method: string, amountCents: number, vatParts: VatPart[]) {
  try {
    return await signRegisterPayment({ reference: inv.number ?? inv.id, method, amountCents, vatParts });
  } catch (e) {
    if (e instanceof FiscalSignError) throw new InvoiceError(e.message);
    throw e;
  }
}

/**
 * Bucht Zahlungen auf eine (bereits ausgestellte) Rechnung und aktualisiert paidCents/Status.
 * Gutschein-Zahlungen werden gegen das Restguthaben geprüft (Zeile wird gesperrt).
 */
export async function applyPayments(
  tx: Tx,
  org: string,
  userId: string,
  inv: { id: string; totalCents: number; paidCents: number; number?: string | null },
  list: PaymentInput[],
  today: string,
) {
  if (!list.length) return { paidCents: inv.paidCents, status: statusFromPayments(inv.totalCents, inv.paidCents), paymentIds: [] as string[] };
  const err = validatePayments(inv.totalCents - inv.paidCents, list.map((p) => p.amountCents));
  if (err) throw new InvoiceError(err);

  const voucherUse = new Map<string, number>();
  const paymentIds: string[] = [];
  // Eigene Praxiskasse: Kassenvorgang dort erfasst, hier nur vermerkt (keine PodoHero-TSE-Signatur, kein Beleg, kein
  // Z-Bon). Einstellung in DIESER Transaktion lesen und gegen gleichzeitiges Umschalten sperren (FOR SHARE – das
  // Umschalten nimmt FOR UPDATE): so entsteht nie eine PodoHero-Zahlung nach der Umschalt-Prüfung.
  const [orgRow] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org)).for("share");
  const external = usesExternalRegister(orgRow?.settings);
  // offener Rest je Steuersatz (ohne angerechnete Teilbelege und frühere Zahlungen); jede Zahlung bekommt ihren Anteil
  // fest zugeordnet – dieselben Werte stehen in TSE, Z-Bon und DSFinV-K
  const open = await openVatParts(tx, org, inv.id);
  const [head] = await tx
    .select({ kind: invoices.kind, cancelsKind: sql<string | null>`(select c.kind::text from invoices c where c.organization_id = ${org} and c.id = "invoices"."cancels_invoice_id")` })
    .from(invoices)
    .where(and(eq(invoices.organizationId, org), eq(invoices.id, inv.id)));
  const voucherSale = head?.kind === "voucher_sale" || head?.cancelsKind === "voucher_sale";
  // Gutscheine zuerst: ein Einzweckgutschein braucht den vollen Rest seines Steuersatzes
  const ordered = [...list].sort((a, b) => Number(b.method === "voucher") - Number(a.method === "voucher"));
  for (const p of ordered) {
    // Kennzeichnung je Zahlung: nur Kassenvorgänge (Bar/Karte/Gutschein) wandern in die Praxiskasse; vom Client nie setzbar
    const register = external && isRegisterMethod(p.method) ? ("external" as const) : ("podohero" as const);
    const receiptParsed = paymentInput.shape.registerReceiptNo.safeParse(p.registerReceiptNo ?? null);
    if (!receiptParsed.success) throw new InvoiceError(receiptParsed.error.issues[0]?.message ?? "Bon-Nr. der Praxiskasse ungültig.");
    const receiptNo = receiptParsed.data ?? null;
    if (receiptNo && register !== "external") {
      throw new InvoiceError(external ? "Eine Bon-Nr. der Praxiskasse gibt es nur bei Bar-, Karten- und Gutscheinzahlungen." : "Bon-Nr. der Praxiskasse nur bei eingeschalteter eigener Praxiskasse.");
    }
    let voucherId: string | null = null;
    /** in PodoHero verkaufter Einzweckgutschein: Steuersatz steht seit dem Verkauf fest */
    let singleRate: number | null = null;
    if (p.method === "voucher") {
      if (voucherSale) throw new InvoiceError("Ein Gutscheinverkauf kann nicht mit einem Gutschein bezahlt oder erstattet werden.");
      if (!p.voucherCode) throw new InvoiceError("Bitte den Gutscheincode angeben.");
      const [v] = await tx
        .select()
        .from(vouchers)
        .where(and(eq(vouchers.organizationId, org), eq(sql`upper(${vouchers.code})`, String(p.voucherCode).trim().toUpperCase())))
        .for("update");
      if (!v) throw new InvoiceError(`Gutschein ${p.voucherCode} nicht gefunden.`);
      if (v.cancelledAt) throw new InvoiceError(`Der Verkauf von Gutschein ${v.code} wurde storniert – er ist nicht mehr gültig.`);
      if (p.amountCents > 0 && v.validUntil < today) throw new InvoiceError(`Gutschein ${v.code} ist abgelaufen (${dateDe(v.validUntil)}).`);
      const used = await tx
        .select({ amountCents: payments.amountCents })
        .from(payments)
        .where(and(eq(payments.organizationId, org), eq(payments.voucherId, v.id)));
      const balance = voucherBalance(v.amountCents, used, v.openingRedeemedCents) - (voucherUse.get(v.id) ?? 0);
      if (p.amountCents > balance) throw new InvoiceError(`Restguthaben von ${v.code} reicht nicht (${(balance / 100).toFixed(2).replace(".", ",")} €).`);
      if (balance - p.amountCents > v.amountCents) throw new InvoiceError("Erstattung übersteigt den Gutscheinwert.");
      voucherUse.set(v.id, (voucherUse.get(v.id) ?? 0) + p.amountCents);
      voucherId = v.id;
      if (v.origin === "sold" && v.purpose === "single") singleRate = v.vatRate ?? 0;
    }
    let externalRef = p.externalRef ?? null;
    // TSE-Kurzreferenzen vergibt nur der Server (sonst ließe sich eine Signatur vortäuschen); „sumup:“ nur der
    // SumUp-Webhook (sonst ließe sich eine Anbieterzahlung vortäuschen bzw. eine echte später als Dublette ablehnen);
    // „excel:“ nur der Import (sonst ließe sich eine Kassenzahlung am Abschluss vorbeischleusen)
    const refLower = externalRef?.trim().toLowerCase() ?? "";
    if (refLower.startsWith("tse:")) throw new InvoiceError("Die Referenz darf nicht mit „tse:“ beginnen.");
    if (refLower.startsWith("sumup:")) throw new InvoiceError("Die Referenz darf nicht mit „sumup:“ beginnen.");
    // „excel:“ kennzeichnet übernommene Altzahlungen (Import) – sie kommen nie in die Kasse (Migration 0060, Buchhaltung BB)
    if (refLower.startsWith("excel:")) throw new InvoiceError("Die Referenz darf nicht mit „excel:“ beginnen.");
    // „praxiskasse:“ (Bon-Nr. der eigenen Praxiskasse) vergibt nur der Server aus dem eigenen Feld
    if (refLower.startsWith(PRAXISKASSE_REF_PREFIX)) throw new InvoiceError("Die Referenz darf nicht mit „praxiskasse:“ beginnen.");
    if (receiptNo) {
      if (externalRef) throw new InvoiceError("Bitte entweder eine Referenz oder die Bon-Nr. der Praxiskasse angeben.");
      externalRef = `${PRAXISKASSE_REF_PREFIX}${receiptNo}`;
    }
    const fixedParts = singleRate === null ? null : takePaymentAtRate(open, p.amountCents, singleRate);
    if (singleRate !== null && !fixedParts) {
      const left = Math.abs(open.rest.find((g) => g.rate === singleRate)?.grossCents ?? 0);
      throw new InvoiceError(
        `Der Einzweckgutschein ${p.voucherCode} gilt nur für Leistungen mit ${singleRate} % USt – davon sind auf diesem Beleg noch ${money(left)} offen. Bitte den Betrag anpassen und den Rest anders bezahlen.`,
      );
    }
    const vatParts = fixedParts ?? takePayment(open, p.amountCents);
    let signed: SignedPayment | null = null;
    if (needsSignature(p.method) && register === "podohero") {
      signed = await signPayment(inv, p.method, p.amountCents, vatParts);
      if (p.method === "cash") externalRef = fiscalRef(signed.signature);
    }
    const [row] = await tx
      .insert(payments)
      .values({
        ...(signed ? { id: signed.paymentId } : {}),
        organizationId: org,
        invoiceId: inv.id,
        method: p.method,
        amountCents: p.amountCents,
        voucherId,
        externalRef,
        register,
        vatParts,
        createdBy: userId,
      })
      .returning({ id: payments.id });
    paymentIds.push(row.id);
    if (signed) await storeSignature(tx, org, signed);
  }
  const paidCents = inv.paidCents + list.reduce((s, p) => s + p.amountCents, 0);
  const status = statusFromPayments(inv.totalCents, paidCents);
  await tx
    .update(invoices)
    .set({ paidCents, status })
    .where(and(eq(invoices.organizationId, org), eq(invoices.id, inv.id)));
  return { paidCents, status, paymentIds };
}

/**
 * Doppelabrechnung verhindern: Jede Behandlung (treatment_record) und jeder Termin darf nur in einer nicht
 * stornierten Rechnung stehen (Anzahlungs-Quittungen zählen nicht – sie werden auf die Rechnung angerechnet).
 * Termin und zugehöriger Doku-Eintrag gelten als dieselbe Leistung. Pro Praxis serialisiert (Advisory-Lock), damit
 * zwei gleichzeitige Rechnungen dieselbe Behandlung nicht beide abrechnen. Behandlung/Termin müssen zur Person bzw.
 * zum Pflegeheim gehören.
 * `creditedReceiptIds`: normale Quittungen, die auf DIESE Sammelrechnung angerechnet werden (bereits gesperrt und
 * geprüft) – ihre Behandlungen dürfen als Positionen übernommen werden; jede andere Rechnung/Quittung sperrt weiter.
 */
async function assertNotInvoiced(
  tx: Tx,
  org: string,
  recordIds: string[],
  appointmentIds: string[],
  patientId: string | null,
  billingContactId: string | null,
  opts: { creditedReceiptIds?: string[]; creditedDepositIds?: string[]; /** kann dieser Beleg Anzahlungen anrechnen? */ canCreditDeposits?: boolean } = {},
) {
  await lockInvoiceRecords(tx, org);
  const creditedReceiptIds = opts.creditedReceiptIds ?? [];
  const creditedDepositIds = opts.creditedDepositIds ?? [];
  const belongs = (p: string | null, careHomeId: string | null) => (patientId && p === patientId) || (billingContactId && careHomeId === billingContactId);
  const recs = recordIds.length
    ? await tx
        .select({ id: treatmentRecords.id, patientId: treatmentRecords.patientId, treatedAt: treatmentRecords.treatedAt, appointmentId: treatmentRecords.appointmentId, careHomeId: patients.careHomeId })
        .from(treatmentRecords)
        .innerJoin(patients, eq(patients.id, treatmentRecords.patientId))
        .where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.id, recordIds)))
    : [];
  if (recs.length !== recordIds.length) throw new InvoiceError("Behandlung zur Position nicht gefunden.");
  for (const r of recs) {
    if (!belongs(r.patientId, r.careHomeId)) throw new InvoiceError(`Die Behandlung vom ${dateDe(r.treatedAt)} gehört nicht zu diesem Rechnungsempfänger.`);
  }
  const appts = appointmentIds.length
    ? await tx
        .select({ id: appointments.id, patientId: appointments.patientId, startsAt: appointments.startsAt, source: appointments.source, careHomeId: patients.careHomeId })
        .from(appointments)
        .leftJoin(patients, eq(patients.id, appointments.patientId))
        .where(and(eq(appointments.organizationId, org), inArray(appointments.id, appointmentIds)))
    : [];
  if (appts.length !== appointmentIds.length) throw new InvoiceError("Termin zur Position nicht gefunden.");
  for (const a of appts) {
    // übernommener Termin (Übernahme-Assistent): in der bisherigen Software abgerechnet – verbindlich, auch bei
    // manipulierter appointmentId im Formular (Code-Review Runde 3 CS2)
    if (a.source === "import") throw new InvoiceError(IMPORTED_APPOINTMENT_NOT_BILLABLE);
    if (!belongs(a.patientId, a.careHomeId)) throw new InvoiceError(`Der Termin vom ${dateDe(a.startsAt)} gehört nicht zu diesem Rechnungsempfänger.`);
  }
  // Termin ↔ Doku-Eintrag: beide Richtungen einbeziehen
  const allAppts = [...new Set([...appointmentIds, ...recs.map((r) => r.appointmentId).filter((x): x is string => !!x)])];
  const linkedRecs = allAppts.length
    ? await tx
        .select({ id: treatmentRecords.id, appointmentId: treatmentRecords.appointmentId })
        .from(treatmentRecords)
        .where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.appointmentId, allAppts)))
    : [];
  const allRecs = [...new Set([...recordIds, ...linkedRecs.map((r) => r.id)])];
  const conds: SQL[] = [];
  if (allRecs.length) conds.push(inArray(invoiceLines.treatmentRecordId, allRecs));
  if (allAppts.length) conds.push(inArray(invoiceLines.appointmentId, allAppts));
  if (!conds.length) return;
  const docs = await tx
    .select({
      id: invoices.id,
      kind: invoices.kind,
      status: invoices.status,
      collectiveInvoiceId: invoices.collectiveInvoiceId,
      recordId: invoiceLines.treatmentRecordId,
      appointmentId: invoiceLines.appointmentId,
      number: invoices.number,
    })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(invoiceLines.organizationId, org), or(...conds), notInArray(invoices.status, ["cancelled", "draft"])))
    .orderBy(asc(invoices.issuedAt), asc(invoices.number));
  const when = (b: { recordId: string | null; appointmentId: string | null }) => {
    const recId = b.recordId && allRecs.includes(b.recordId) ? b.recordId : null;
    const r = recs.find((x) => x.id === recId || (b.appointmentId && x.appointmentId === b.appointmentId));
    const a = appts.find((x) => x.id === b.appointmentId || linkedRecs.some((l) => l.id === recId && l.appointmentId === x.id));
    return r ? dateDe(r.treatedAt) : a ? dateDe(a.startsAt) : null;
  };
  // 1) abgerechnet: jede gültige Rechnung/Quittung/Sammelrechnung (außer den Quittungen, die genau hier angerechnet werden)
  const billed = docs.find((d) => d.kind !== "deposit" && d.kind !== "credit_note" && !creditedReceiptIds.includes(d.id));
  if (billed) {
    const day = when(billed);
    throw new InvoiceError(`Für die Behandlung${day ? ` vom ${day}` : ""} wurde bereits ${DOC_WITH_ARTICLE[billed.kind] ?? "der Beleg"} ${billed.number} erstellt.`);
  }
  // 2) offene Anzahlung (bezahlt, noch nicht angerechnet) zu dieser Behandlung: erst anrechnen – nie zweimal kassieren
  const openDeposit = docs.find((d) => d.kind === "deposit" && d.status === "paid" && !d.collectiveInvoiceId && !creditedDepositIds.includes(d.id));
  if (openDeposit) {
    const day = when(openDeposit);
    const what = day ? `die Behandlung vom ${day}` : "diesen Termin";
    if (opts.canCreditDeposits) {
      throw new OpenDepositError(`Für ${what} gibt es bereits die Anzahlung ${openDeposit.number} – bitte anrechnen statt neu zu kassieren.`, openDeposit);
    }
    // Sackgasse: dieser Beleg kann die Anzahlung nicht anrechnen (z. B. Ausfallhonorar, Rechnung ohne Person, Pflegeheim)
    throw new OpenDepositError(
      `Für ${what} gibt es die offene Anzahlung ${openDeposit.number}. Bitte zuerst auf eine Rechnung der Person anrechnen oder die Anzahlung stornieren.`,
      openDeposit,
    );
  }
}

/** Belegart mit Artikel für Meldungen („… wurde bereits die Quittung Q2026-0004 erstellt.“) */
const DOC_WITH_ARTICLE: Record<string, string> = {
  receipt: "die Quittung",
  invoice: "die Rechnung",
  collective: "die Sammelrechnung",
  no_show_fee: "das Ausfallhonorar",
  deposit: "die Anzahlung",
};

/** Abrechnung von Behandlungen je Praxis serialisieren (zwei gleichzeitige Belege für dieselbe Behandlung → nur einer) */
export async function lockInvoiceRecords(tx: Tx, org: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`invoice-records:${org}`}))`);
}

/** Anzahlungen der Person, die noch auf keine (gültige) Rechnung angerechnet sind (mit Tag der verknüpften Leistung). */
export async function openDepositsFor(tx: Tx, org: string, patientId: string) {
  const list = await tx
    .select({ id: invoices.id, number: invoices.number, issuedAt: invoices.issuedAt, totalCents: invoices.totalCents })
    .from(invoices)
    .where(and(eq(invoices.organizationId, org), eq(invoices.patientId, patientId), eq(invoices.kind, "deposit"), eq(invoices.status, "paid"), isNull(invoices.collectiveInvoiceId)))
    .orderBy(asc(invoices.issuedAt), asc(invoices.number));
  const days = await depositServiceDays(tx, org, list.map((d) => d.id));
  return list.map((d) => {
    const x = days.get(d.id);
    return { ...d, appointmentId: x?.appointmentId ?? null, treatmentRecordId: x?.treatmentRecordId ?? null, serviceDay: x?.serviceDay ?? null, appointmentMissed: x?.appointmentMissed ?? false };
  });
}

/**
 * Je Anzahlung die (erste) Position mit Termin-/Doku-Bezug und der Tag der verknüpften Leistung (Berlin): Doku-Eintrag
 * → Behandlungstag; Termin → aktueller Termintag (abgesagt → null). Grundlage der Vorauswahl in der Sammelrechnung:
 * nur Anzahlungen mit erbrachter Leistung (src/lib/deposit-rules.ts).
 */
export async function depositServiceDays(tx: Tx, org: string, depositIds: string[]) {
  const out = new Map<
    string,
    { description: string; vatRate: number; appointmentId: string | null; treatmentRecordId: string | null; serviceDay: string | null; appointmentMissed: boolean }
  >();
  if (!depositIds.length) return out;
  const lines = await tx
    .select({ invoiceId: invoiceLines.invoiceId, description: invoiceLines.description, vatRate: invoiceLines.vatRate, appointmentId: invoiceLines.appointmentId, treatmentRecordId: invoiceLines.treatmentRecordId })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, depositIds)))
    .orderBy(asc(invoiceLines.position));
  const first = new Map<string, (typeof lines)[number]>();
  for (const l of lines) if (!first.has(l.invoiceId)) first.set(l.invoiceId, l);
  const apptIds = [...new Set([...first.values()].map((l) => l.appointmentId).filter((x): x is string => !!x))];
  const recIds = [...new Set([...first.values()].map((l) => l.treatmentRecordId).filter((x): x is string => !!x))];
  const appts = apptIds.length
    ? await tx
        .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status })
        .from(appointments)
        .where(and(eq(appointments.organizationId, org), inArray(appointments.id, apptIds)))
    : [];
  const recs = recIds.length
    ? await tx
        .select({ id: treatmentRecords.id, treatedAt: treatmentRecords.treatedAt })
        .from(treatmentRecords)
        .where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.id, recIds)))
    : [];
  // abgesagt oder versäumt: Leistung nicht erbracht → kein Leistungstag (nicht vorauswählen)
  const apptDay = new Map(appts.map((a) => [a.id, a.status === "cancelled" || a.status === "no_show" ? null : berlinDateIso(a.startsAt)]));
  const apptMissed = new Set(appts.filter((a) => a.status === "cancelled" || a.status === "no_show").map((a) => a.id));
  const recDay = new Map(recs.map((r) => [r.id, berlinDateIso(r.treatedAt)]));
  for (const [id, l] of first) {
    const day = (l.treatmentRecordId ? recDay.get(l.treatmentRecordId) : undefined) ?? (l.appointmentId ? apptDay.get(l.appointmentId) : undefined) ?? null;
    const missed = !l.treatmentRecordId && !!l.appointmentId && apptMissed.has(l.appointmentId);
    out.set(id, { description: l.description, vatRate: l.vatRate, appointmentId: l.appointmentId, treatmentRecordId: l.treatmentRecordId, serviceDay: missed ? null : day, appointmentMissed: missed });
  }
  return out;
}

/**
 * Offene normale Quittungen der Person (bezahlt, nicht storniert, noch nicht angerechnet) mit Ausstellungsdatum im
 * Jahr `year` – mit ihren Positionen (Leistungsdatum aus Termin/Doku-Eintrag) zur Übernahme in die Sammelrechnung.
 */
export async function openReceiptsFor(tx: Tx, org: string, patientId: string, year: number) {
  const list = await tx
    .select({
      id: invoices.id,
      number: invoices.number,
      issuedAt: invoices.issuedAt,
      totalCents: invoices.totalCents,
      vatCents: invoices.vatCents,
      serviceDate: invoices.serviceDate,
      serviceDateTo: invoices.serviceDateTo,
      serviceDateFixed: invoices.serviceDateFixed,
      /** Herkunft: übernommene Quittungen (Import) werden in der Auswahl als „Altbestand“ gekennzeichnet (Buchhaltung BC) */
      source: invoices.source,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.organizationId, org),
        eq(invoices.patientId, patientId),
        eq(invoices.kind, "receipt"),
        eq(invoices.status, "paid"),
        isNull(invoices.collectiveInvoiceId),
        sql`${invoices.issuedAt} >= ${`${year}-01-01`}`,
        sql`${invoices.issuedAt} < ${`${year + 1}-01-01`}`,
      ),
    )
    .orderBy(asc(invoices.issuedAt), asc(invoices.number));
  if (!list.length) return [];
  const lines = await tx
    .select({
      invoiceId: invoiceLines.invoiceId,
      description: invoiceLines.description,
      quantity: invoiceLines.quantity,
      factor: invoiceLines.factor,
      unitPriceCents: invoiceLines.unitPriceCents,
      vatRate: invoiceLines.vatRate,
      totalCents: invoiceLines.totalCents,
      appointmentId: invoiceLines.appointmentId,
      treatmentRecordId: invoiceLines.treatmentRecordId,
    })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, list.map((r) => r.id))))
    .orderBy(asc(invoiceLines.position));
  // Leistungsdatum (Berliner Kalendertag) je Termin/Doku-Eintrag
  const apptIds = [...new Set(lines.map((l) => l.appointmentId).filter((x): x is string => !!x))];
  const recIds = [...new Set(lines.map((l) => l.treatmentRecordId).filter((x): x is string => !!x))];
  const apptAt = apptIds.length
    ? await tx.select({ id: appointments.id, at: appointments.startsAt }).from(appointments).where(and(eq(appointments.organizationId, org), inArray(appointments.id, apptIds)))
    : [];
  const recAt = recIds.length
    ? await tx.select({ id: treatmentRecords.id, at: treatmentRecords.treatedAt }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.id, recIds)))
    : [];
  const day = new Map([...apptAt, ...recAt].map((r) => [r.id, berlinDateIso(r.at)]));
  /**
   * Leistungsdatum je Position: festgeschriebene Quittung → ihr service_date (Zeitraum: Termin-Tag, auf den Zeitraum
   * begrenzt – ein später verschobener Termin ändert nichts); Altbeleg → Termin-/Doku-Tag bzw. Quittungsdatum wie bisher.
   */
  const lineDay = (r: (typeof list)[number], l: (typeof lines)[number]): string | null => {
    const live = (l.treatmentRecordId ? day.get(l.treatmentRecordId) : undefined) ?? (l.appointmentId ? day.get(l.appointmentId) : undefined);
    if (r.serviceDateFixed && r.serviceDate) {
      const to = r.serviceDateTo ?? r.serviceDate;
      return live && live >= r.serviceDate && live <= to ? live : r.serviceDate;
    }
    return live ?? r.issuedAt;
  };
  return list.map((r) => ({
    ...r,
    patientId,
    kind: "receipt" as const,
    lines: lines
      .filter((l) => l.invoiceId === r.id)
      .map((l) => ({
        description: l.description,
        quantity: Number(l.quantity),
        factor: Number(l.factor),
        unitPriceCents: l.unitPriceCents,
        vatRate: l.vatRate,
        totalCents: l.totalCents,
        appointmentId: l.appointmentId,
        treatmentRecordId: l.treatmentRecordId,
        serviceDate: lineDay(r, l),
      })),
  }));
}
export type OpenReceipt = Awaited<ReturnType<typeof openReceiptsFor>>[number];

/** Offene Quittungen der Person im Jahr (Sammelrechnungs-Formular: Nachladen beim Wechsel der Person). */
export async function openReceiptsForPatient(auth: AuthContext, patientId: string, year: number) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(patientId).success || !Number.isInteger(year) || year < 2000 || year > 2100) return [];
  return withOrg(org, (tx) => openReceiptsFor(tx, org, patientId, year));
}

type PartialRow = typeof invoices.$inferSelect;

/**
 * Anzurechnende Teilrechnungen sperren und prüfen: Anzahlungen (auf Rechnung oder Sammelrechnung) und normale
 * Quittungen (nur auf eine Sammelrechnung) – jeweils bezahlt, von derselben Person, noch nicht angerechnet, Quittungen
 * nicht jünger als die Sammelrechnung. Läuft vor der Doppelabrechnungs-Prüfung, damit nur wirklich angerechnete
 * Quittungen ihre Behandlungen für diese Sammelrechnung freigeben.
 *
 * Sperr-Reihenfolge in createInvoice (immer gleich, gegen Verklemmungen): 1) Zeilen der angerechneten Belege
 * (FOR UPDATE, hier) → 2) Advisory-Lock invoice-records (assertNotInvoiced bzw. weicher Doppel-Schutz, nur wenn
 * Positionen mit Termin-/Doku-Bezug oder Katalogleistungen ohne Bezug vorkommen) → 3) Produkte (lockProducts,
 * FOR NO KEY UPDATE, sortiert) → 4) Positionen einfügen. createDeposit nimmt nur 2).
 */
async function lockPartials(
  tx: Tx,
  org: string,
  kind: string,
  patientId: string | null,
  issuedAt: string,
  depositIds: string[],
  receiptIds: string[],
  year: number,
): Promise<{ deposits: PartialRow[]; receipts: PartialRow[] }> {
  if (!depositIds.length && !receiptIds.length) return { deposits: [], receipts: [] };
  if (receiptIds.length && kind !== "collective") throw new InvoiceError("Quittungen können nur auf eine Sammelrechnung angerechnet werden.");
  if (!patientId) throw new InvoiceError("Anzahlungen und Quittungen können nur auf die Rechnung einer Person angerechnet werden.");
  const deps = [...new Set(depositIds)];
  const recs = [...new Set(receiptIds)];
  if (deps.some((id) => recs.includes(id))) throw new InvoiceError("Beleg doppelt ausgewählt.");
  // nur Belege der passenden Art sperren (eine falsche ID sperrt keine fremde Rechnung mit)
  const kindConds: SQL[] = [];
  if (deps.length) kindConds.push(and(inArray(invoices.id, deps), eq(invoices.kind, "deposit"))!);
  if (recs.length) kindConds.push(and(inArray(invoices.id, recs), eq(invoices.kind, "receipt"))!);
  const rows = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.organizationId, org), or(...kindConds)))
    .orderBy(asc(invoices.issuedAt), asc(invoices.number))
    .for("update");
  const deposits = rows.filter((r) => deps.includes(r.id));
  const receipts = rows.filter((r) => recs.includes(r.id));
  if (deposits.length !== deps.length) throw new InvoiceError("Anzahlung nicht gefunden.");
  if (receipts.length !== recs.length) throw new InvoiceError("Quittung nicht gefunden.");
  for (const d of deposits) {
    if (d.kind !== "deposit" || d.patientId !== patientId) throw new InvoiceError(`${d.number ?? "Beleg"} ist keine Anzahlung dieser Person.`);
    if (d.status !== "paid") throw new InvoiceError(`Die Anzahlung ${d.number} ist storniert oder nicht bezahlt.`);
    if (d.collectiveInvoiceId) throw new InvoiceError(`Die Anzahlung ${d.number} ist bereits auf eine andere Rechnung angerechnet.`);
  }
  // Anzahlung zu einem künftigen Termin: Leistung noch nicht erbracht → erst nach dem Termin anrechenbar.
  // Abgesagte/versäumte Termine dürfen angerechnet werden (z. B. Gegenrechnung mit Ausfallhonorar).
  if (deposits.length) {
    const today = berlinDateIso();
    const days = await depositServiceDays(tx, org, deposits.map((d) => d.id));
    for (const d of deposits) {
      const day = days.get(d.id)?.serviceDay;
      if (day && day > today) throw new InvoiceError(`Die Anzahlung ${d.number} gehört zu einem künftigen Termin (${dateDe(day)}) – erst nach dem Termin anrechenbar.`);
    }
  }
  for (const r of receipts) {
    if (r.kind !== "receipt" || r.patientId !== patientId) throw new InvoiceError(`${r.number ?? "Beleg"} ist keine Quittung dieser Person.`);
    if (r.status !== "paid") throw new InvoiceError(`Die Quittung ${r.number} ist storniert oder nicht vollständig bezahlt.`);
    if (r.collectiveInvoiceId) throw new InvoiceError(`Die Quittung ${r.number} ist bereits auf eine andere Sammelrechnung angerechnet.`);
    if (r.issuedAt && r.issuedAt > issuedAt) throw new InvoiceError(`Die Quittung ${r.number} ist jünger als die Sammelrechnung.`);
    if (!r.issuedAt || Number(r.issuedAt.slice(0, 4)) !== year) throw new InvoiceError(`Die Quittung ${r.number} stammt nicht aus dem Leistungsjahr ${year} der Sammelrechnung.`);
  }
  return { deposits, receipts };
}

/**
 * Gesperrte Teilrechnungen auf die ausgestellte Rechnung anrechnen: kein neuer Zahlungseingang (das Geld kam schon mit
 * der Quittung bzw. Anzahlung), nur paidCents/Status der Rechnung. Liefert die angerechnete Summe.
 */
async function creditPartials(tx: Tx, org: string, invoiceId: string, partials: PartialRow[], totalCents: number) {
  if (!partials.length) return 0;
  const sum = partials.reduce((s, d) => s + d.totalCents, 0);
  if (sum > totalCents) throw new InvoiceError("Die angerechneten Quittungen/Anzahlungen übersteigen den Rechnungsbetrag.");
  await tx
    .update(invoices)
    .set({ collectiveInvoiceId: invoiceId })
    .where(and(eq(invoices.organizationId, org), inArray(invoices.id, partials.map((d) => d.id))));
  // Bezug festschreiben (§ 14 Abs. 5 S. 2 UStG): bleibt auch nach einem Storno, wenn collective_invoice_id wieder frei wird
  await tx.insert(invoiceCredits).values(partials.map((d) => ({ organizationId: org, invoiceId, creditedInvoiceId: d.id, amountCents: d.totalCents })));
  await tx
    .update(invoices)
    .set({ paidCents: sum, status: statusFromPayments(totalCents, sum) })
    .where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
  return sum;
}

/**
 * Legt eine Rechnung an und stellt sie sofort aus (GoBD: Entwurf → Positionen → Nummer + Summen
 * in derselben Transaktion; danach sind Nummer/Beträge per DB-Trigger unveränderbar).
 */
export async function createInvoice(auth: AuthContext, raw: InvoiceInput) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const today = berlinDateIso();
  // Ausstellungsdatum (§ 14 Abs. 4 Nr. 3 UStG) ist immer der heutige Tag: keine rückdatierten Belege in schon
  // abgeschlossenen Tagen, Monaten oder Jahren und keine Lücke zwischen Belegdatum und Zahlung.
  const input = { ...raw, issuedAt: today };
  if ((input.serviceDate && input.serviceDate > today) || (input.serviceDateTo && input.serviceDateTo > today)) {
    throw new InvoiceError("Das Leistungsdatum darf nicht in der Zukunft liegen – für eine Vorauszahlung bitte eine Anzahlung ausstellen.");
  }
  if (input.serviceDateTo && input.serviceDateTo < (input.serviceDate ?? input.issuedAt)) {
    throw new InvoiceError("Der Leistungszeitraum endet vor seinem Beginn – bitte „bis“ prüfen.");
  }
  if (input.kind === "collective" && !input.billingContactId && !input.patientId) {
    throw new InvoiceError("Für eine Sammelrechnung bitte eine Patient:in oder einen Rechnungsempfänger (z. B. Pflegeheim) wählen.");
  }
  if (input.kind !== "collective" && !input.patientId) throw new InvoiceError("Bitte einen Patienten wählen.");
  const depositIds = input.depositIds ?? [];
  if (depositIds.length && input.kind !== "invoice" && input.kind !== "collective") {
    throw new InvoiceError("Anzahlungen können nur auf eine Rechnung oder Sammelrechnung angerechnet werden.");
  }
  const receiptIds = input.receiptIds ?? [];
  if (receiptIds.length && input.kind !== "collective") throw new InvoiceError("Quittungen können nur auf eine Sammelrechnung angerechnet werden.");
  // Leistungsjahr: Rechnungsjahr oder (Sammelrechnung im Januar) das Vorjahr
  const issuedYear = Number(input.issuedAt.slice(0, 4));
  const collectiveYear = input.collectiveYear ?? issuedYear;
  if (receiptIds.length && (collectiveYear > issuedYear || collectiveYear < issuedYear - 1)) throw new InvoiceError(`Das Leistungsjahr ${collectiveYear} passt nicht zum Rechnungsdatum.`);

  const result = await withArchiveCleanup(org, (pending) => withOrg(org, async (tx) => {
    const o = await loadOrg(tx, org);
    const smallBusiness = o.smallBusiness;

    if (input.patientId) {
      const [p] = await tx.select({ id: patients.id }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, input.patientId)));
      if (!p) throw new InvoiceError("Patient nicht gefunden.");
    }
    if (input.billingContactId) {
      const [b] = await tx
        .select({ id: billingContacts.id })
        .from(billingContacts)
        .where(and(eq(billingContacts.organizationId, org), eq(billingContacts.id, input.billingContactId)));
      if (!b) throw new InvoiceError("Rechnungsempfänger nicht gefunden.");
    }

    // anzurechnende Anzahlungen/Quittungen zuerst sperren und prüfen (gibt deren Behandlungen für diese Sammelrechnung frei)
    const partials = await lockPartials(tx, org, input.kind, input.patientId ?? null, input.issuedAt, depositIds, receiptIds, collectiveYear);

    const serviceIds = [...new Set(input.lines.map((l) => l.serviceId).filter((x): x is string => !!x))];
    const svcRows = serviceIds.length
      ? await tx.select().from(services).where(and(eq(services.organizationId, org), inArray(services.id, serviceIds)))
      : [];
    const svc = new Map(svcRows.map((s) => [s.id, s]));
    const productIds = [...new Set(input.lines.map((l) => l.productId).filter((x): x is string => !!x))];
    const prodRows = productIds.length
      ? await tx.select().from(products).where(and(eq(products.organizationId, org), inArray(products.id, productIds)))
      : [];
    const prod = new Map(prodRows.map((p) => [p.id, p]));

    // Produktpositionen: Steuersatz nach Behandlungsbezug (verbindlich hier, nicht nur im Formular)
    const ruleLines: VatRuleLine[] = input.lines.map((l, i) => {
      if (l.productId) {
        const p = prod.get(l.productId);
        if (!p) throw new InvoiceError(`Position ${i + 1}: Produkt nicht gefunden.`);
        if (!p.active) throw new InvoiceError(`Position ${i + 1}: „${p.name}“ ist archiviert und kann nicht mehr verkauft werden.`);
        if (l.serviceId) throw new InvoiceError(`Position ${i + 1}: Leistung und Produkt gleichzeitig ist nicht möglich.`);
        if (l.treatmentRecordId || l.appointmentId) throw new InvoiceError(`Position ${i + 1}: Produktpositionen haben keinen eigenen Termin-/Behandlungsbezug.`);
        if (!Number.isInteger(l.quantity)) throw new InvoiceError(`Position ${i + 1}: Produkte nur in ganzen Mengen.`);
        if (l.factor !== 1) throw new InvoiceError(`Position ${i + 1}: Für Produkte gibt es keinen Faktor.`);
        if (l.unitPriceCents !== p.priceCents) {
          throw new InvoiceError(
            `Position ${i + 1}: Der Preis von „${p.name}“ wurde inzwischen geändert (jetzt ${(p.priceCents / 100).toFixed(2).replace(".", ",")} €). Bitte die Seite neu laden und prüfen.`,
          );
        }
        return { kind: "product", vatRate: l.vatRate, productVatRate: p.vatRate, inTreatment: !!l.inTreatment, treatmentLine: l.treatmentLine ?? null };
      }
      if (l.inTreatment) throw new InvoiceError(`Position ${i + 1}: „In der Behandlung angewendet“ gibt es nur für Produkte.`);
      const s = l.serviceId ? svc.get(l.serviceId) : undefined;
      return { kind: "service", vatRate: l.vatRate, therapeutic: !!s?.requiresTherapeuticPurpose };
    });
    const productVat = resolveProductVat(ruleLines, { smallBusiness, invoiceKind: input.kind });
    if (productVat.error) throw new InvoiceError(productVat.error);

    // Datum der Behandlung, bei der ein Produkt angewendet wurde (aus Termin bzw. Doku-Eintrag der Behandlungsposition)
    const linkedIdx = [...new Set(productVat.results.map((r) => (r?.inTreatment ? r.treatmentLine : null)).filter((x): x is number => x !== null))];
    const linkedAppts = [...new Set(linkedIdx.map((t) => input.lines[t]?.appointmentId).filter((x): x is string => !!x))];
    const linkedRecs = [...new Set(linkedIdx.map((t) => input.lines[t]?.treatmentRecordId).filter((x): x is string => !!x))];
    const apptDate = new Map(
      (linkedAppts.length
        ? await tx.select({ id: appointments.id, at: appointments.startsAt }).from(appointments).where(and(eq(appointments.organizationId, org), inArray(appointments.id, linkedAppts)))
        : []
      ).map((a) => [a.id, a.at]),
    );
    const recDate = new Map(
      (linkedRecs.length
        ? await tx.select({ id: treatmentRecords.id, at: treatmentRecords.treatedAt }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.id, linkedRecs)))
        : []
      ).map((r) => [r.id, r.at]),
    );
    const treatmentDate = (t: number): string | null => {
      const l = input.lines[t];
      const at = (l?.treatmentRecordId ? recDate.get(l.treatmentRecordId) : undefined) ?? (l?.appointmentId ? apptDate.get(l.appointmentId) : undefined);
      return at ? dateDe(at) : null;
    };

    const lines = input.lines.map((l, i) => {
      const pv = productVat.results[i];
      if (pv && l.productId) {
        const p = prod.get(l.productId)!;
        // Beschreibung immer aus dem Katalog (kein freier Text auf Produktpositionen), Zusatz nur serverseitig
        const t = pv.inTreatment ? pv.treatmentLine : null;
        const description = t !== null ? `${p.name}${inTreatmentSuffix(treatmentDate(t))}` : p.name;
        return {
          lineKind: "product",
          serviceId: null,
          productId: p.id,
          inTreatment: pv.inTreatment,
          treatmentPosition: t !== null ? t + 1 : null,
          treatmentRecordId: null,
          appointmentId: null,
          description,
          quantity: l.quantity,
          factor: 1,
          unitPriceCents: p.priceCents,
          vatRate: effectiveVatRate(pv.vatRate, { smallBusiness }),
          totalCents: lineTotalCents(p.priceCents, l.quantity, 1),
          // 0 % als Nebenleistung der Heilbehandlung → zählt für den USt-Wächter
          requiresTherapeuticPurpose: pv.inTreatment,
        };
      }
      const s = l.serviceId ? svc.get(l.serviceId) : undefined;
      if (l.serviceId && !s) throw new InvoiceError(`Position ${i + 1}: Leistung nicht gefunden.`);
      // archivierte Leistung nur noch für bereits erbrachte Behandlungen (Termin/Doku-Bezug), nicht für neue Positionen
      if (s && !s.active && !l.appointmentId && !l.treatmentRecordId) {
        throw new InvoiceError(`Position ${i + 1}: „${s.name}“ ist archiviert. Bitte eine aktive Leistung wählen.`);
      }
      if (!isVatRate(l.vatRate)) throw new InvoiceError(`Position ${i + 1}: Steuersatz muss 0, 7 oder 19 % sein.`);
      // Eine Leistung mit 19 % darf nicht auf 0 % gesetzt werden; 0 % darf auf 19 % (kein therapeutisches Ziel).
      if (s && l.vatRate !== s.vatRate && l.vatRate !== 19) {
        throw new InvoiceError(`Position ${i + 1}: Für „${s.name}“ sind nur ${s.vatRate} % oder 19 % möglich.`);
      }
      const description = (l.description || s?.name || "").trim();
      if (!description) throw new InvoiceError(`Position ${i + 1}: Beschreibung fehlt.`);
      const unitPriceCents = s ? s.priceCents : l.unitPriceCents;
      const vatRate = effectiveVatRate(l.vatRate, { smallBusiness });
      return {
        lineKind: "service",
        serviceId: s?.id ?? null,
        productId: null,
        inTreatment: false,
        treatmentPosition: null,
        treatmentRecordId: l.treatmentRecordId ?? null,
        appointmentId: l.appointmentId ?? null,
        description,
        quantity: l.quantity,
        factor: l.factor,
        unitPriceCents,
        vatRate,
        totalCents: lineTotalCents(unitPriceCents, l.quantity, l.factor),
        // Freitext mit 0 % gilt ebenfalls als Heilbehandlung – außer beim Ausfallhonorar (nicht steuerbar)
        requiresTherapeuticPurpose: input.kind === "no_show_fee" ? false : s ? s.requiresTherapeuticPurpose : true,
      };
    });

    const recordIds = [...new Set(lines.map((l) => l.treatmentRecordId).filter((x): x is string => !!x))];
    const appointmentIds = [...new Set(lines.map((l) => l.appointmentId).filter((x): x is string => !!x))];
    if (recordIds.length || appointmentIds.length) {
      await assertNotInvoiced(tx, org, recordIds, appointmentIds, input.patientId ?? null, input.billingContactId ?? null, {
        creditedReceiptIds: partials.receipts.map((r) => r.id),
        creditedDepositIds: partials.deposits.map((d) => d.id),
        canCreditDeposits: (input.kind === "invoice" || input.kind === "collective") && !!input.patientId,
      });
    }

    // Leistungsdatum/-zeitraum festschreiben (GoBD: spätere Terminverschiebungen ändern den Beleg nicht):
    // Tage der verknüpften Termine/Behandlungen + bei Positionen ohne Bezug das Formular-Datum (Standard: Rechnungsdatum)
    const linkedDays = await linkedServiceDays(tx, org, appointmentIds, recordIds);
    // künftige Termine: Behandlung noch nicht erbracht (→ Anzahlung) bzw. noch nicht versäumt (Ausfallhonorar)
    if (linkedDays.some((d) => d > today)) {
      throw new InvoiceError(
        input.kind === "no_show_fee"
          ? "Der verknüpfte Termin liegt in der Zukunft – ein Ausfallhonorar ist erst nach dem versäumten Termin möglich."
          : "Der verknüpfte Termin liegt in der Zukunft – für künftige Behandlungen bitte eine Anzahlung erstellen.",
      );
    }
    if (input.kind === "no_show_fee" && !linkedDays.length && !input.serviceDate) {
      throw new InvoiceError("Bitte das Datum des versäumten Termins angeben („Termin am“).");
    }
    // Angerechnete Quittungen (Sammelrechnung): ihr festgeschriebenes Leistungsdatum bzw. -zeitraum gehört in den Zeitraum
    // (§ 14 Abs. 4 Nr. 6 UStG); Altbelege ohne festgeschriebene Angabe: Quittungsdatum
    const receiptDays = partials.receipts.flatMap((r) => (r.serviceDateFixed && r.serviceDate ? serviceDays(r) : r.issuedAt ? [r.issuedAt] : []));
    const refDays = [...linkedDays, ...receiptDays];
    // Formular-Datum nur für eigene Positionen ohne Bezug. „Aus einer Quittung übernommen“ gilt nur, wenn die Position
    // wirklich zu einer Position einer angerechneten Quittung passt (Preis, Menge, Faktor, USt, Text) – sonst freie Position
    const receiptPool = partials.receipts.length
      ? await tx
          .select({ description: invoiceLines.description, quantity: invoiceLines.quantity, factor: invoiceLines.factor, unitPriceCents: invoiceLines.unitPriceCents, vatRate: invoiceLines.vatRate })
          .from(invoiceLines)
          .where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, partials.receipts.map((r) => r.id))))
      : [];
    const takeReceiptLine = (l: (typeof input.lines)[number]) => {
      const i = receiptPool.findIndex(
        (r) =>
          r.unitPriceCents === l.unitPriceCents &&
          Number(r.quantity) === Number(l.quantity) &&
          Number(r.factor) === Number(l.factor) &&
          r.vatRate === effectiveVatRate(l.vatRate, { smallBusiness }) &&
          (l.description ?? "").includes(r.description.slice(0, 40)),
      );
      if (i < 0) return false;
      receiptPool.splice(i, 1);
      return true;
    };
    const ownFree = input.lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => !l.treatmentRecordId && !l.appointmentId)
      .filter(({ l }) => !(l.fromReceipt && takeReceiptLine(l)));
    const ownFreeLines = ownFree.length > 0;
    /** freie Position, die eine Heilbehandlung sein kann (keine Produkte, keine Kosmetik mit 19 %) */
    const ownFreeTreatment = ownFree.some(({ i }) => lines[i].lineKind === "service" && lines[i].vatRate === 0);
    const freeRange = { from: input.serviceDate ?? input.issuedAt, to: (input.kind === "collective" ? input.serviceDateTo : null) ?? null };
    const range = serviceRange(refDays, ownFreeLines || !refDays.length ? freeRange : null);

    const needsConfirm = needsTherapeuticConfirmation(lines, { smallBusiness });
    if (needsConfirm && !input.therapeuticConfirmed) {
      throw new InvoiceError(
        "USt-Wächter: 0 % nur bei Heilbehandlung mit therapeutischem Ziel. Bitte bestätigen oder die Position auf 19 % umstellen.",
      );
    }

    const totals = computeTotals(lines);
    assertPracticeData(o, { kind: input.kind, totalCents: totals.totalCents });
    if (totals.totalCents <= 0) throw new InvoiceError("Der Rechnungsbetrag muss größer 0 sein.");
    if (input.kind === "receipt") {
      const sum = input.payments.reduce((s, p) => s + p.amountCents, 0);
      if (sum !== totals.totalCents) throw new InvoiceError("Eine Quittung muss sofort vollständig bezahlt werden.");
    }
    // Angerechnete Teilrechnungen je Steuersatz: die Rechnung muss je Satz mindestens so viel enthalten (sonst würde
    // USt abgesetzt, die hier gar nicht entsteht). Der Rest je Satz ist die Grundlage für Restzahlungen (Kasse/TSE).
    const partialIds = [...partials.deposits, ...partials.receipts].map((d) => d.id);
    const partialLines = partialIds.length
      ? await tx
          .select({ totalCents: invoiceLines.totalCents, vatRate: invoiceLines.vatRate })
          .from(invoiceLines)
          .where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, partialIds)))
      : [];
    const creditedGroups = computeTotals(partialLines).groups;
    const payGroups = partialIds.length ? remainingVatGroups(totals.groups, creditedGroups) : totals.groups;
    const short = payGroups.find((g) => g.grossCents < 0);
    if (short) {
      const has = totals.groups.find((g) => g.rate === short.rate)?.grossCents ?? 0;
      const want = creditedGroups.find((g) => g.rate === short.rate)?.grossCents ?? 0;
      throw new InvoiceError(
        `Die angerechneten Quittungen enthalten ${(want / 100).toFixed(2).replace(".", ",")} € mit ${short.rate} % USt, die ${input.kind === "collective" ? "Sammelrechnung" : "Rechnung"} nur ${(has / 100).toFixed(2).replace(".", ",")} €. Bitte Positionen bzw. Steuersätze prüfen.`,
      );
    }

    // „Aus Einstellung“ nur gelten lassen, wenn die Praxis-Einstellung gerade wirklich aktiv ist – sonst als manuell werten
    const fromSetting = input.therapeuticSource === "setting" && readDocumentSettings(o.settings as Record<string, unknown> | null).therapeuticDefault;
    const noteParts: string[] = [];
    if (input.notes) noteParts.push(input.notes);
    if (needsConfirm && input.therapeuticConfirmed) {
      noteParts.push(
        fromSetting
          ? `${INTERNAL_NOTE_PREFIX}USt-Wächter: ${THERAPEUTIC_LABEL} – durch Praxis-Einstellung vorbelegt, von ${auth.user.name} am ${dateDe(new Date())} ohne Änderung übernommen.`
          : `${INTERNAL_NOTE_PREFIX}USt-Wächter: ${THERAPEUTIC_LABEL} – bestätigt von ${auth.user.name} am ${dateDe(new Date())}.`,
      );
    }

    // Zuletzt (nach allen harten Prüfungen): weicher Doppel-Schutz für Positionen ohne Termin-/Doku-Bezug: gleiche Leistung, gleiche Person, gleiches
    // Leistungsdatum. Leistungsdatum der neuen Position = Belegdatum (kein Bezug); bei vorhandenen Positionen das Datum
    // des verknüpften Doku-Eintrags bzw. Termins, sonst deren Belegdatum.
    const freeServiceIds = [...new Set(lines.filter((l) => !l.treatmentRecordId && !l.appointmentId && l.serviceId).map((l) => l.serviceId!))];
    const acknowledged = new Set((input.duplicateAck ?? "").split(",").filter(Boolean));
    const confirmedDuplicates: { id: string; number: string | null }[] = [];
    if (freeServiceIds.length && input.patientId) {
      await lockInvoiceRecords(tx, org);
      const candidates = await tx
        .select({
          id: invoices.id,
          number: invoices.number,
          kind: invoices.kind,
          issuedAt: invoices.issuedAt,
          name: services.name,
          serviceDate: invoices.serviceDate,
          serviceDateTo: invoices.serviceDateTo,
          serviceDateFixed: invoices.serviceDateFixed,
          treatedAt: treatmentRecords.treatedAt,
          startsAt: appointments.startsAt,
        })
        .from(invoiceLines)
        .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
        .innerJoin(services, eq(services.id, invoiceLines.serviceId))
        .leftJoin(treatmentRecords, eq(treatmentRecords.id, invoiceLines.treatmentRecordId))
        .leftJoin(appointments, eq(appointments.id, invoiceLines.appointmentId))
        .where(
          and(
            eq(invoiceLines.organizationId, org),
            inArray(invoiceLines.serviceId, freeServiceIds),
            eq(invoices.patientId, input.patientId),
            // Ausfallhonorar ist keine Leistung → kein Kandidat für „gleiche Leistung schon abgerechnet“
            inArray(invoices.kind, ["invoice", "receipt", "collective"]),
            notInArray(invoices.status, ["cancelled", "draft"]),
            ...(receiptIds.length ? [notInArray(invoices.id, receiptIds)] : []),
          ),
        )
        .orderBy(asc(invoices.number));
      // Vergleich über das Leistungsdatum (nicht das Belegdatum): neue Positionen ohne Bezug → Formular-Datum (ggf. bis);
      // vorhandene Belege → festgeschriebener Leistungszeitraum, Altbelege → Tag des verknüpften Eintrags bzw. Belegdatum
      const newFrom = freeRange.from;
      const newTo = freeRange.to ?? freeRange.from;
      const candRange = (c: (typeof candidates)[number]): [string, string] | null => {
        if (c.serviceDateFixed && c.serviceDate) return [c.serviceDate, c.serviceDateTo ?? c.serviceDate];
        const d = c.treatedAt ? berlinDateIso(c.treatedAt) : c.startsAt ? berlinDateIso(c.startsAt) : c.issuedAt;
        return d ? [d, d] : null;
      };
      const dup = candidates.find((c) => {
        const r = candRange(c);
        return !!r && r[0] <= newTo && r[1] >= newFrom;
      });
      if (dup) {
        const duplicateOf = { id: dup.id, number: dup.number };
        // Bestätigung gilt nur für genau den Beleg, auf den der Hinweis zeigte
        if (!acknowledged.has(dup.id)) {
          const [from, to] = candRange(dup)!;
          const when = from === to ? `mit Leistungsdatum ${dateDe(from)}` : `im Leistungszeitraum ${dateDe(from)} bis ${dateDe(to)}`;
          throw new DuplicateInvoiceError(
            `„${dup.name}“ wurde für diese Person ${when} bereits abgerechnet (${INVOICE_KIND_LABEL[dup.kind] ?? "Beleg"} ${dup.number}). Wirklich ein zweites Mal?`,
            duplicateOf,
          );
        }
        confirmedDuplicates.push(duplicateOf);
      }
    }
    // Positionen mit Bezug: anderer Beleg am selben Leistungstag, bei dem Doku und Termin nicht verknüpft sind. Die
    // Sperre invoice-records hält assertNotInvoiced bereits. Das Ausfallhonorar ist keine Behandlung.
    const treatmentKind = input.kind !== "no_show_fee";
    const units = treatmentKind && (recordIds.length || appointmentIds.length) ? await loadDayUnits(tx, org, { recordIds, appointmentIds }) : { own: [] as DayUnit[], others: [] as DayUnit[] };
    let sameDayConfirmed = 0;
    let alongsidePrescriptions: string[] = [];
    if (treatmentKind) {
      for (const d of await sameDayDocuments(tx, org, units, partials.receipts.concat(partials.deposits).map((r) => r.id))) {
        const doc = { id: d.id, number: d.number };
        if (!acknowledged.has(d.id)) {
          const label = `${INVOICE_KIND_LABEL[d.kind] ?? "Beleg"} ${d.number}`;
          throw new DuplicateInvoiceError(
            `Für diese Person ${d.kind === "deposit" ? "gibt es" : "ist"} am ${dateDe(d.day)} bereits eine ${d.kind === "deposit" ? "offene Anzahlung" : "Behandlung abgerechnet"} (${label}). Zu mindestens einer der beiden Leistungen gehört kein eigener Termin an diesem Tag – war es wirklich eine zweite Behandlung?`,
            doc,
          );
        }
        if (!confirmedDuplicates.some((x) => x.id === d.id)) confirmedDuplicates.push(doc);
      }
      // Zwei Leistungen desselben Tages auf DIESEM Beleg, von denen eine keinen eigenen Termin an dem Tag hat
      const groups = sameDayGroups(units.own);
      const open = groups.filter((g) => !g.every((u) => acknowledged.has(unitId(u))));
      if (open.length) {
        const days = [...new Set(open.map((g) => dateDe(g[0].day)))].join(", ");
        throw new DuplicateInvoiceError(
          `Auf diesem Beleg stehen für dieselbe Person zwei Leistungen vom selben Tag (${days}), und zu mindestens einer gehört kein eigener Termin an diesem Tag. War es nur eine Behandlung, bitte eine der Positionen entfernen – waren es wirklich zwei Behandlungen?`,
          { id: open.flatMap((g) => g.map(unitId)).sort().join(","), number: null, href: null },
        );
      }
      sameDayConfirmed = groups.length;
      // Behandlung läuft über eine Verordnung → die Krankenkasse bezahlt sie; private Zusatzleistungen sind zulässig
      if (!isPrivateOnly(auth.organization)) {
        const freeDay = ownFreeTreatment && input.patientId ? { patientId: input.patientId, from: freeRange.from, to: freeRange.to ?? freeRange.from } : null;
        // Sperre vor dem Lesen: „abrechnungsreif“ prüft unter derselben Sperre die privaten Belege
        if (freeDay) await lockInvoiceRecords(tx, org);
        const covered = await insuranceTreatmentsFor(tx, org, units, freeDay);
        const ask = covered.filter((c) => !acknowledged.has(c.prescriptionId));
        if (ask.length) throw new DuplicateInvoiceError(insuranceQuestion(ask), {
          id: ask.map((c) => c.prescriptionId).sort().join(","),
          number: null,
          href: ask.every((c) => c.patientId === ask[0].patientId) ? `/kunden/${ask[0].patientId}/verordnungen` : null,
          label: "Verordnungen ansehen",
        });
        alongsidePrescriptions = covered.map((c) => c.prescriptionId);
      }
    }

    // 1) Entwurf
    const [draft] = await tx
      .insert(invoices)
      .values({
        organizationId: org,
        patientId: input.patientId ?? null,
        billingContactId: input.billingContactId ?? null,
        kind: input.kind,
        status: "draft",
        serviceDate: range?.from ?? null,
        serviceDateTo: range?.to ?? null,
        serviceDateFixed: true,
        notes: noteParts.join("\n") || null,
        createdBy: auth.user.id,
      })
      .returning({ id: invoices.id });

    // 2) Positionen – Produkte vorher sortiert sperren (Reihenfolge: angerechnete Belege → Advisory-Lock
    //    invoice-records → Produkte → Positionen), siehe lockProducts
    await lockProducts(tx, org, productIds);
    await tx.insert(invoiceLines).values(
      lines.map((l, i) => ({
        organizationId: org,
        invoiceId: draft.id,
        serviceId: l.serviceId,
        lineKind: l.lineKind,
        productId: l.productId,
        inTreatment: l.inTreatment,
        treatmentPosition: l.treatmentPosition,
        treatmentRecordId: l.treatmentRecordId,
        appointmentId: l.appointmentId,
        description: l.description,
        quantity: String(l.quantity),
        factor: String(l.factor),
        unitPriceCents: l.unitPriceCents,
        vatRate: l.vatRate,
        totalCents: l.totalCents,
        position: i + 1,
      })),
    );

    // 3) Ausstellen: Nummer + Summen
    const number = await nextNumber(tx, org, input.kind, Number(input.issuedAt.slice(0, 4)));
    const dueAt = input.kind === "receipt" ? input.issuedAt : addDaysIso(input.issuedAt, input.dueDays ?? readDocumentSettings(o.settings as Record<string, unknown> | null).dueDays);
    await tx
      .update(invoices)
      .set({
        number,
        status: "issued",
        issuedAt: input.issuedAt,
        dueAt,
        netCents: totals.netCents,
        vatCents: totals.vatCents,
        totalCents: totals.totalCents,
        issuedSnapshot: await issuedSnapshot(tx, org, o, input.patientId ?? null, input.billingContactId ?? null),
      })
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, draft.id)));

    // Produkte mit Bestandsführung: Abgang mit dem Ausstellen (übernommene Quittungspositionen sind Freitext ohne
    // Produkt – ihr Abgang wurde schon mit der Quittung gebucht)
    await asInvoiceError(() => bookSaleStock(tx, org, auth.user.id, draft.id, lines, input.issuedAt));

    // 4) Anzahlungen und Quittungen (Teilrechnungen) anrechnen – kein neuer Zahlungseingang und kein neuer Kassenvorgang:
    //    das Geld kam schon mit der Quittung (dort als Umsatz bzw. Anzahlung in Kasse/TSE gebucht)
    const creditedCents = await creditPartials(tx, org, draft.id, [...partials.deposits, ...partials.receipts], totals.totalCents);
    const depositCents = partials.deposits.reduce((s, d) => s + d.totalCents, 0);
    const receiptCents = partials.receipts.reduce((s, d) => s + d.totalCents, 0);

    // 5) Zahlungen (Mischzahlung möglich)
    const { paymentIds: _paymentIds, ...paid } = await applyPayments(tx, org, auth.user.id, { id: draft.id, number, totalCents: totals.totalCents, paidCents: creditedCents }, input.payments, today);
    void _paymentIds;
    const productLines = lines.filter((l) => l.productId).length;
    const productsInTreatment = lines.filter((l) => l.inTreatment).length;
    // 6) Beleg-Archiv: PDF im Stand der Ausstellung (mit TSE-Angaben der Zahlungen) festschreiben – letzter Schritt,
    //    im Savepoint (ein Archivfehler rollt die signierten Zahlungen nicht zurück)
    const archived = await archiveIssued(tx, org, draft.id, auth.user.id, pending);
    return {
      archived,
      id: draft.id,
      number,
      totalCents: totals.totalCents,
      depositCents,
      receiptCents,
      duplicateOf: confirmedDuplicates[0] ?? null,
      confirmedDuplicates,
      sameDayConfirmed,
      alongsidePrescriptions,
      ...paid,
      ustWaechter: needsConfirm ? (fromSetting ? "setting" : "manual") : null,
      productLines,
      productsInTreatment,
    };
  }));
  await reportInvoiceArchivePending(org, result);

  await audit({
    organizationId: org,
    userId: auth.user.id,
    action: "invoice.create",
    entity: "invoice",
    entityId: result.id,
    meta: {
      number: result.number,
      kind: input.kind,
      totalCents: result.totalCents,
      payments: input.payments.length,
      deposits: depositIds.length,
      depositCents: result.depositCents,
      receipts: receiptIds.length,
      receiptCents: result.receiptCents,
      duplicateOf: result.confirmedDuplicates.map((d) => d.number).join(", ") || null,
      ...(result.sameDayConfirmed ? { sameDayConfirmed: result.sameDayConfirmed } : {}),
      ...(result.alongsidePrescriptions.length ? { alongsidePrescriptions: result.alongsidePrescriptions } : {}),
      ustWaechter: result.ustWaechter,
      productLines: result.productLines,
      productsInTreatment: result.productsInTreatment,
    },
  });
  return result;
}

export const depositInput = z.object({
  patientId: z.uuid({ error: "Bitte eine Patient:in wählen." }),
  appointmentId: optUuid,
  treatmentRecordId: optUuid,
  description: z.string().trim().min(3, "Bitte einen Text für die Quittung angeben.").max(300),
  amountCents: z.number().int().min(1, "Betrag fehlt").max(10_000_000, "Betrag zu hoch"),
  vatRate: z.coerce.number().int(),
  method: z.enum(DEPOSIT_METHODS),
  notes: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable().optional()),
  /** Bon-Nr. der eigenen Praxiskasse (optional, Prüfung in applyPayments) */
  registerReceiptNo: z.preprocess(emptyToNull, z.string().trim().max(40).nullable().optional()),
});
export type DepositInput = z.infer<typeof depositInput>;

/**
 * Anzahlung (Vorauszahlung vor der Behandlung, z. B. Nagelspange) – Beleg „Quittung über eine Anzahlung“, der später
 * auf eine Rechnung bzw. die Sammelrechnung der Person angerechnet wird. Nur ohne Termin oder für künftige Termine
 * (src/lib/deposit-rules.ts). Wie jede Rechnung sofort ausgestellt (eigener Nummernkreis „AZ“), unveränderbar und voll
 * bezahlt; Bar/Karte laufen über denselben Kassen-/TSE-Weg wie jede andere Zahlung (applyPayments). Termin-/Doku-Bezug steht an der
 * Position (nur zur Nachvollziehbarkeit – die Leistung selbst wird erst mit der Sammelrechnung abgerechnet).
 */
export async function createDeposit(auth: AuthContext, input: DepositInput) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const today = berlinDateIso();
  if (!isVatRate(input.vatRate)) throw new InvoiceError("Steuersatz muss 0, 7 oder 19 % sein.");
  const result = await withArchiveCleanup(org, (pending) => withOrg(org, async (tx) => {
    const o = await loadOrg(tx, org);
    const [p] = await tx
      .select({ id: patients.id, archivedAt: patients.archivedAt, contactErasedAt: patients.contactErasedAt })
      .from(patients)
      .where(and(eq(patients.organizationId, org), eq(patients.id, input.patientId)));
    if (!p) throw new InvoiceError("Patient nicht gefunden.");
    if (p.archivedAt || p.contactErasedAt) throw new InvoiceError("Für archivierte Patient:innen ist keine Anzahlung möglich.");
    let apptDay: string | null = null;
    let apptHasRecord = false;
    if (input.appointmentId) {
      // Sperr-Reihenfolge wie createInvoice/assertNotInvoiced: zuerst Advisory-Lock invoice-records, dann die Terminzeile
      // FOR UPDATE – blockiert bis zum Ende der Transaktion Verschieben, Statuswechsel und (per FK-KEY-SHARE) neue
      // Doku-Einträge zu diesem Termin, damit die Prüfung unten nicht veraltet (TOCTOU).
      await lockInvoiceRecords(tx, org);
      const [a] = await tx
        .select({ patientId: appointments.patientId, startsAt: appointments.startsAt, status: appointments.status })
        .from(appointments)
        .where(and(eq(appointments.organizationId, org), eq(appointments.id, input.appointmentId)))
        .for("update");
      if (!a || a.patientId !== input.patientId) throw new InvoiceError("Termin nicht gefunden.");
      if (a.status === "cancelled" || a.status === "no_show") throw new InvoiceError("Der Termin ist abgesagt bzw. versäumt – keine Anzahlung möglich.");
      apptDay = berlinDateIso(a.startsAt);
      // Doku-Eintrag zum Termin = Behandlung erbracht
      const [rec] = await tx
        .select({ id: treatmentRecords.id })
        .from(treatmentRecords)
        .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.appointmentId, input.appointmentId)))
        .limit(1);
      apptHasRecord = !!rec;
    }
    if (input.treatmentRecordId) {
      const [r] = await tx.select({ patientId: treatmentRecords.patientId }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.id, input.treatmentRecordId)));
      if (!r || r.patientId !== input.patientId) throw new InvoiceError("Behandlung nicht gefunden.");
    }
    // Anzahlung nur als Vorauszahlung vor der Behandlung: nicht für dokumentierte Behandlungen und nicht für Termine
    // von heute oder früher (dafür gibt es die Quittung). Ohne Termin keine Sperre nötig (Doku-Eintrag → abgelehnt).
    // Bestehende offene Anzahlungen bleiben anrechenbar.
    if (!depositAllowed({ appointmentDay: apptDay, today, hasRecord: !!input.treatmentRecordId || apptHasRecord })) throw new InvoiceError(DEPOSIT_PAST_ERROR);
    // nie doppelt kassieren: Behandlung schon abgerechnet bzw. schon eine offene Anzahlung dazu → ablehnen
    if (input.appointmentId || input.treatmentRecordId) {
      await assertNotInvoiced(tx, org, input.treatmentRecordId ? [input.treatmentRecordId] : [], input.appointmentId ? [input.appointmentId] : [], input.patientId, null, {
        canCreditDeposits: true,
      });
    }
    const vatRate = effectiveVatRate(input.vatRate, { smallBusiness: o.smallBusiness });
    const line = { totalCents: input.amountCents, vatRate };
    // Tag der verknüpften Behandlung festschreiben („Anzahlung … für die Behandlung am …“)
    const depositDays = await linkedServiceDays(tx, org, input.appointmentId ? [input.appointmentId] : [], input.treatmentRecordId ? [input.treatmentRecordId] : []);
    const totals = computeTotals([line]);
    assertPracticeData(o, { kind: "deposit", totalCents: totals.totalCents });
    const [draft] = await tx
      .insert(invoices)
      .values({ organizationId: org, patientId: input.patientId, kind: "deposit", status: "draft", serviceDate: depositDays[0] ?? null, serviceDateFixed: true, notes: input.notes ?? null, createdBy: auth.user.id })
      .returning({ id: invoices.id });
    await tx.insert(invoiceLines).values({
      organizationId: org,
      invoiceId: draft.id,
      appointmentId: input.appointmentId ?? null,
      treatmentRecordId: input.treatmentRecordId ?? null,
      description: input.description,
      quantity: "1",
      factor: "1",
      unitPriceCents: input.amountCents,
      vatRate,
      totalCents: input.amountCents,
      position: 1,
    });
    const number = await nextNumber(tx, org, "deposit", Number(today.slice(0, 4)));
    await tx
      .update(invoices)
      .set({
        number,
        status: "issued",
        issuedAt: today,
        dueAt: today,
        netCents: totals.netCents,
        vatCents: totals.vatCents,
        totalCents: totals.totalCents,
        issuedSnapshot: await issuedSnapshot(tx, org, o, input.patientId, null),
      })
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, draft.id)));
    const { paymentIds: _paymentIds, ...paid } = await applyPayments(
      tx,
      org,
      auth.user.id,
      { id: draft.id, number, totalCents: totals.totalCents, paidCents: 0 },
      [{ method: input.method, amountCents: totals.totalCents, voucherCode: null, externalRef: null, registerReceiptNo: input.registerReceiptNo ?? null }],
      today,
    );
    void _paymentIds;
    const archived = await archiveIssued(tx, org, draft.id, auth.user.id, pending);
    return { id: draft.id, number, totalCents: totals.totalCents, archived, ...paid };
  }));
  await reportInvoiceArchivePending(org, result);
  await audit({
    organizationId: org,
    userId: auth.user.id,
    action: "invoice.deposit_create",
    entity: "invoice",
    entityId: result.id,
    meta: { number: result.number, totalCents: result.totalCents, method: input.method, appointmentId: input.appointmentId ?? null, treatmentRecordId: input.treatmentRecordId ?? null },
  });
  return result;
}

export async function addPayments(auth: AuthContext, invoiceId: string, list: PaymentInput[]) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  if (!list.length) throw new InvoiceError("Keine Zahlung angegeben.");
  const result = await withOrg(org, async (tx) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)))
      .for("update");
    if (!inv) throw new InvoiceError("Rechnung nicht gefunden.");
    if (inv.status !== "issued" && inv.status !== "partially_paid") throw new InvoiceError("Für diese Rechnung kann keine Zahlung erfasst werden.");
    const { paymentIds, ...paid } = await applyPayments(tx, org, auth.user.id, inv, list, berlinDateIso());
    // Kassenbeleg über den Zahlungseingang (§ 146a Abs. 2 AO) je Bar-/Karten-/Gutscheinzahlung, mit TSE-Angaben:
    // Nummer und Angaben in dieser Transaktion, das PDF danach (Ablagefehler verhindern die Buchung nicht)
    // Savepoint: ein Fehler beim Anlegen des Belegs rollt die eben TSE-signierten Zahlungen nicht zurück (sonst
    // würde „erneut erfassen“ ein zweites Mal signieren) – stattdessen Meldung im Posteingang
    let receipts: { id: string; number: string }[] = [];
    let receiptFailed = false;
    try {
      receipts = await tx.transaction((sp) => recordPaymentReceipts(sp, org, inv.id, paymentIds, auth.user.id));
    } catch (e) {
      log.error("payment_receipt.record_failed", { error: e, invoiceId: inv.id });
      receiptFailed = true;
    }
    return { ...paid, receipts, receiptFailed, number: inv.number };
  });
  if (result.receiptFailed) await reportReceiptRecordFailure(org, { id: invoiceId, number: result.number }, list.reduce((sum, p) => sum + p.amountCents, 0));
  const archived = await archivePaymentReceipts(org, result.receipts, auth.user.id);
  await audit({
    organizationId: org,
    userId: auth.user.id,
    action: "invoice.pay",
    entity: "invoice",
    entityId: invoiceId,
    meta: { amounts: list.map((p) => p.amountCents), methods: list.map((p) => p.method), status: result.status, receipts: result.receipts.map((r) => r.number), receiptsNotArchived: archived.failed },
  });
  return result;
}

/** Zahlungslink bei SumUp deaktivieren (best effort; Fehler nur protokollieren). */
async function deactivateProviderCheckout(org: string, checkoutRef: string) {
  const [kind, ...rest] = checkoutRef.split(":");
  const id = rest.join(":");
  if (kind !== "checkout" || !id) {
    // TODO: laufende Terminal-Zahlung abbrechen (SumUp Cloud API: POST /v0.1/merchants/{code}/readers/{id}/terminate)
    return;
  }
  try {
    const { adapterFor } = await import("./integrations");
    const port = await adapterFor(org, "sumup");
    if (port.deactivateCheckout) await port.deactivateCheckout(id);
    await withOrg(org, (tx) => tx.insert(syncLog).values({ organizationId: org, provider: "sumup", direction: "out", ok: true, message: "Zahlungslink nach Storno deaktiviert" }));
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unbekannt";
    await withOrg(org, (tx) =>
      tx.insert(syncLog).values({ organizationId: org, provider: "sumup", direction: "out", ok: false, message: `Zahlungslink konnte nach Storno nicht deaktiviert werden: ${msg}`.slice(0, 500) }),
    ).catch(() => undefined);
  }
}

/**
 * Storno: erzeugt eine Stornorechnung (Gutschrift) mit negativen Beträgen und setzt die
 * Originalrechnung auf „storniert“ (nur der Status ändert sich – GoBD-konform).
 */
/**
 * `restockLineIds`: Produktpositionen, deren Ware zurück ins Lager geht (Auswahl im Storno-Dialog);
 * fehlt = alle verkauften Produkte. In der Behandlung angewendete Produkte werden nie zurückgebucht.
 */
export async function cancelInvoice(auth: AuthContext, invoiceId: string, rawReason: string, opts: { restockLineIds?: string[] } = {}) {
  assertCan(auth, "invoices.write");
  // Grund steht in Zeile 1 der Notiz – ohne Zeilenumbrüche, damit er keine internen (System-)Zeilen vortäuschen kann
  const reason = rawReason.replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const org = auth.organization.id;
  const today = berlinDateIso();
  const result = await withArchiveCleanup(org, (pending) => withOrg(org, async (tx) => {
    const [orig] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)))
      .for("update");
    if (!orig) throw new InvoiceError("Rechnung nicht gefunden.");
    if (orig.kind === "credit_note") throw new InvoiceError("Eine Stornorechnung kann nicht storniert werden.");
    if (orig.status === "draft" || orig.status === "cancelled") throw new InvoiceError("Diese Rechnung kann nicht storniert werden.");
    if ((orig.kind === "deposit" || orig.kind === "receipt") && orig.collectiveInvoiceId) {
      const [target] = await tx
        .select({ number: invoices.number, status: invoices.status })
        .from(invoices)
        .where(and(eq(invoices.organizationId, org), eq(invoices.id, orig.collectiveInvoiceId)));
      if (target && target.status !== "cancelled") {
        const what = orig.kind === "receipt" ? "Die Quittung" : "Die Anzahlung";
        throw new InvoiceError(`${what} ist auf ${target.number} angerechnet. Bitte zuerst diese Rechnung stornieren.`);
      }
    }
    // angerechnete Anzahlungen und Quittungen: werden wieder frei (für eine neue Sammelrechnung) – nur echte Zahlungen
    // auf die Rechnung selbst sind zu erstatten (die Quittungen bleiben gültig und bezahlt)
    const credited = orig.kind === "invoice" || orig.kind === "collective"
      ? await tx
          .select({ id: invoices.id, number: invoices.number, kind: invoices.kind, totalCents: invoices.totalCents })
          .from(invoices)
          .where(and(eq(invoices.organizationId, org), eq(invoices.collectiveInvoiceId, orig.id), inArray(invoices.kind, ["deposit", "receipt"])))
          .orderBy(asc(invoices.issuedAt), asc(invoices.number))
      : [];
    const creditedCents = credited.reduce((sum, d) => sum + d.totalCents, 0);
    const creditedReceipts = credited.filter((d) => d.kind === "receipt");
    const creditedDeposits = credited.filter((d) => d.kind === "deposit");
    // Gutscheinverkauf: nur stornierbar, solange nichts eingelöst ist (Zeile gesperrt – Einlösungen sperren sie ebenfalls)
    const soldVouchers =
      orig.kind === "voucher_sale" ? await tx.select().from(vouchers).where(and(eq(vouchers.organizationId, org), eq(vouchers.soldInvoiceId, orig.id))).for("update") : [];
    for (const v of soldVouchers) {
      const used = await tx.select({ amountCents: payments.amountCents }).from(payments).where(and(eq(payments.organizationId, org), eq(payments.voucherId, v.id)));
      const spent = used.reduce((s, u) => s + u.amountCents, 0);
      if (spent !== 0) throw new InvoiceError(`Von Gutschein ${v.code} sind bereits ${money(spent)} eingelöst – der Verkauf kann nicht mehr storniert werden. Bitte zuerst die Rechnung mit der Einlösung stornieren und den Betrag auf den Gutschein erstatten.`);
    }
    const origLines = await tx
      .select()
      .from(invoiceLines)
      .where(and(eq(invoiceLines.organizationId, org), eq(invoiceLines.invoiceId, orig.id)))
      .orderBy(asc(invoiceLines.position));
    // Produkte vor dem Einfügen der Gutschriftpositionen sperren (sortiert) – siehe lockProducts
    await lockProducts(tx, org, [...new Set(origLines.map((l) => l.productId).filter((x): x is string => !!x))]);

    // Leistungsangabe des Originals übernehmen (Altbeleg ohne festgeschriebenes Datum: aus seinen Verknüpfungen)
    const origDays = orig.serviceDateFixed ? serviceDays(orig) : await legacyLinkedDays(tx, org, orig.id);
    const [draft] = await tx
      .insert(invoices)
      .values({
        organizationId: org,
        patientId: orig.patientId,
        billingContactId: orig.billingContactId,
        kind: "credit_note",
        status: "draft",
        cancelsInvoiceId: orig.id,
        serviceDate: origDays[0] ?? null,
        serviceDateTo: origDays.length > 1 ? origDays.at(-1)! : null,
        serviceDateFixed: true,
        notes: [
          `Storno zu ${orig.number} vom ${dateDe(orig.issuedAt)}.${reason ? ` Grund: ${reason}` : ""}`,
          soldVouchers.length ? `Gutschein ${soldVouchers.map((v) => v.code).join(", ")} ist damit nicht mehr einlösbar.` : null,
          creditedDeposits.length ? `Angerechnete Anzahlungen (${creditedDeposits.map((d) => d.number).join(", ")}) bleiben gültig und werden auf die neue Rechnung angerechnet.` : null,
          creditedReceipts.length ? `Angerechnete Quittungen (${creditedReceipts.map((d) => d.number).join(", ")}) bleiben gültig und bezahlt.` : null,
          // für die Buchhaltungs-Übergabe: welche (schon einzeln gebuchten) Quittungen in der stornierten Sammelrechnung steckten
          creditedReceipts.length ? `${INTERNAL_NOTE_PREFIX}${STORNO_RECEIPTS_NOTE}${creditedReceipts.map((d) => d.number).join(", ")}` : null,
          // für Kasse/TSE: Erstattungen auf die Stornorechnung nur auf den Rest je Steuersatz (siehe payableVatGroups)
          creditedDeposits.length ? `${INTERNAL_NOTE_PREFIX}${STORNO_DEPOSITS_NOTE}${creditedDeposits.map((d) => d.number).join(", ")}` : null,
        ]
          .filter(Boolean)
          .join("\n"),
        createdBy: auth.user.id,
      })
      .returning({ id: invoices.id });

    const neg = negateLines(origLines);
    if (neg.length) {
      await tx.insert(invoiceLines).values(
        neg.map((l) => ({
          organizationId: org,
          invoiceId: draft.id,
          serviceId: l.serviceId,
          lineKind: l.lineKind,
          productId: l.productId,
          inTreatment: l.inTreatment,
          treatmentPosition: l.treatmentPosition,
          description: l.description,
          quantity: l.quantity,
          factor: l.factor,
          unitPriceCents: l.unitPriceCents,
          vatRate: l.vatRate,
          totalCents: l.totalCents,
          position: l.position,
        })),
      );
    }
    const totals = computeTotals(neg);
    const origCopaymentNote = orig.kind === "copayment" ? copaymentNoteFor(readInvoiceSnapshot(orig.issuedSnapshot)) : null;
    const number = await nextNumber(tx, org, "credit_note", Number(today.slice(0, 4)));
    const paidCents = creditNoteSettlement(orig.totalCents, orig.paidCents - creditedCents);
    await tx
      .update(invoices)
      .set({
        number,
        status: statusFromPayments(totals.totalCents, paidCents),
        issuedAt: today,
        dueAt: today,
        netCents: totals.netCents,
        vatCents: totals.vatCents,
        totalCents: totals.totalCents,
        paidCents,
        // Storno einer Zuzahlungsquittung: Zuzahlungshinweis im Wortlaut des Originals (10 € bzw. 15 € je Verordnung)
        issuedSnapshot: { ...(await issuedSnapshot(tx, org, await loadOrg(tx, org), orig.patientId, orig.billingContactId)), ...(origCopaymentNote ? { copaymentNote: origCopaymentNote } : {}) },
      })
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, draft.id)));
    // Storno: offene Zahlungslinks/Terminal-Zuordnung entfernen (eine spätere SumUp-Zahlung wird dann nicht gebucht, sondern gemeldet)
    await tx
      .update(invoices)
      .set({ status: "cancelled", paymentLinkUrl: null, checkoutRef: null })
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, orig.id)));
    if (soldVouchers.length) {
      await tx.update(vouchers).set({ cancelledAt: new Date() }).where(and(eq(vouchers.organizationId, org), inArray(vouchers.id, soldVouchers.map((v) => v.id))));
    }
    // verkaufte Produkte wieder ins Lager (nur was beim Verkauf abgebucht wurde)
    const restoredProducts = await asInvoiceError(() => restoreSaleStock(tx, org, auth.user.id, orig.id, draft.id, today, origLines, opts.restockLineIds));
    if (credited.length) {
      // Teilbelege für eine neue Anrechnung freigeben; der Bezug zur stornierten Rechnung bleibt in invoice_credits
      // festgeschrieben (Neudruck mit Anrechnungszeilen, § 14 Abs. 5 S. 2 UStG)
      await tx
        .update(invoices)
        .set({ collectiveInvoiceId: null })
        .where(and(eq(invoices.organizationId, org), inArray(invoices.id, credited.map((d) => d.id))));
    }
    // Stornorechnung archivieren (das Original bleibt im Archiv unverändert)
    const archived = await archiveIssued(tx, org, draft.id, auth.user.id, pending);
    return {
      archived,
      id: draft.id,
      number,
      originalNumber: orig.number,
      refundCents: orig.paidCents - creditedCents,
      checkoutRef: orig.checkoutRef,
      releasedDeposits: creditedDeposits.length,
      releasedReceipts: creditedReceipts.length,
      restoredProducts,
    };
  }));
  await reportInvoiceArchivePending(org, result);
  if (result.checkoutRef) await deactivateProviderCheckout(org, result.checkoutRef);
  await audit({
    organizationId: org,
    userId: auth.user.id,
    action: "invoice.cancel",
    entity: "invoice",
    entityId: invoiceId,
    meta: {
      creditNoteId: result.id,
      creditNoteNumber: result.number,
      refundCents: result.refundCents,
      releasedDeposits: result.releasedDeposits,
      releasedReceipts: result.releasedReceipts,
      restoredProducts: result.restoredProducts,
    },
  });
  return result;
}

export type InvoiceFilter = "open" | "paid" | "all";

export async function listInvoices(auth: AuthContext, opts: { filter?: InvoiceFilter; q?: string; limit?: number } = {}) {
  assertCan(auth, "invoices.read");
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const where: SQL[] = [eq(invoices.organizationId, org), sql`${invoices.status} <> 'draft'`];
    if (opts.filter === "open") where.push(inArray(invoices.status, ["issued", "partially_paid"]));
    if (opts.filter === "paid") where.push(eq(invoices.status, "paid"));
    const q = opts.q?.trim();
    if (q) {
      const like = `%${q}%`;
      where.push(
        or(ilike(invoices.number, like), ilike(patients.lastName, like), ilike(patients.firstName, like), ilike(billingContacts.name, like))!,
      );
    }
    const rows = await tx
      .select({
        invoice: invoices,
        patientFirst: patients.firstName,
        patientLast: patients.lastName,
        billingName: billingContacts.name,
      })
      .from(invoices)
      .leftJoin(patients, eq(patients.id, invoices.patientId))
      .leftJoin(billingContacts, eq(billingContacts.id, invoices.billingContactId))
      .where(and(...where))
      .orderBy(desc(invoices.issuedAt), desc(invoices.number))
      .limit(opts.limit ?? 500);
    const list = rows.map((r) => ({
      ...r.invoice,
      name: r.billingName
        ? `${r.billingName}${r.patientLast ? ` (${[r.patientFirst, r.patientLast].filter(Boolean).join(" ")})` : ""}`
        : [r.patientFirst, r.patientLast].filter(Boolean).join(" ") || "–",
    }));
    // Summen in der Datenbank über ALLE Treffer, nicht nur über die angezeigten Zeilen.
    // Rechnungsbetrag: Anzahlungen sind in der späteren Sammelrechnung enthalten – nicht doppelt zählen. Angerechnete
    // normale Quittungen sind dagegen eigene Belege (Umsatz bei Zahlung): bei der Sammelrechnung nur den Rest zählen.
    // Gutscheinverkäufe sind keine Leistung – die steht auf der Rechnung, mit der der Gutschein eingelöst wird.
    const billed = sql`${invoices.status} <> 'cancelled' and ${invoices.kind} not in ('credit_note', 'deposit', 'voucher_sale')`;
    const outstanding = sql`${invoices.status} in ('issued', 'partially_paid')`;
    const [t] = await tx
      .select({
        count: sql<number>`count(*)::int`,
        totalCents: sql<string>`coalesce(sum(${invoices.totalCents} - (select coalesce(sum(r.total_cents), 0) from invoices r where r.organization_id = ${org} and r.collective_invoice_id = "invoices"."id" and r.kind = 'receipt')) filter (where ${billed}), 0)::bigint`,
        openCents: sql<string>`coalesce(sum(${invoices.totalCents} - ${invoices.paidCents}) filter (where ${outstanding} and ${invoices.totalCents} > 0), 0)::bigint`,
        refundCents: sql<string>`coalesce(sum(${invoices.paidCents} - ${invoices.totalCents}) filter (where ${outstanding} and ${invoices.totalCents} < 0), 0)::bigint`,
        paidCents: sql<string>`coalesce(sum((select sum(p.amount_cents) from payments p where p.organization_id = ${org} and p.invoice_id = "invoices"."id" and p.method <> 'voucher')), 0)::bigint`,
      })
      .from(invoices)
      .leftJoin(patients, eq(patients.id, invoices.patientId))
      .leftJoin(billingContacts, eq(billingContacts.id, invoices.billingContactId))
      .where(and(...where));
    return {
      rows: list,
      /** mehr Treffer als angezeigte Zeilen */
      truncated: t.count > list.length,
      totals: {
        count: t.count,
        totalCents: Number(t.totalCents),
        /** Geldeingänge (abzgl. Erstattungen) auf alle Treffer; eingelöste Gutscheine sind kein neuer Eingang */
        paidCents: Number(t.paidCents),
        /** offene Forderungen */
        openCents: Number(t.openCents),
        /** offene Erstattungen aus Stornorechnungen – getrennt, damit sie die Forderungen nicht mindern */
        refundCents: Number(t.refundCents),
      },
    };
  });
}

/** Lädt eine Rechnung mit allem, was Druckansicht und PDF brauchen (innerhalb von withOrg). */
export async function loadInvoiceBundle(tx: Tx, org: string, id: string) {
  const [inv] = await tx.select().from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, id)));
  if (!inv) return null;
  const lines = await tx.select().from(invoiceLines).where(and(eq(invoiceLines.organizationId, org), eq(invoiceLines.invoiceId, id))).orderBy(asc(invoiceLines.position));
  const pays = await tx
    .select({ payment: payments, voucherCode: vouchers.code, voucherPurpose: vouchers.purpose, voucherOrigin: vouchers.origin, voucherSale: sql<string | null>`(select s.number from invoices s where s.organization_id = ${org} and s.id = ${vouchers.soldInvoiceId})`, fiscal: fiscalTransactions })
    .from(payments)
    .leftJoin(vouchers, eq(vouchers.id, payments.voucherId))
    .leftJoin(fiscalTransactions, eq(fiscalTransactions.paymentId, payments.id))
    .where(and(eq(payments.organizationId, org), eq(payments.invoiceId, id)))
    .orderBy(asc(payments.paidAt));
  const o = await loadOrg(tx, org);
  const patient = inv.patientId
    ? await tx.select().from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, inv.patientId))).then((r) => r[0] ?? null)
    : null;
  const billing = inv.billingContactId
    ? await tx
        .select()
        .from(billingContacts)
        .where(and(eq(billingContacts.organizationId, org), eq(billingContacts.id, inv.billingContactId)))
        .then((r) => r[0] ?? null)
    : null;
  // Storno-Beziehung in beide Richtungen
  const related = await tx
    .select({ id: invoices.id, number: invoices.number, kind: invoices.kind, issuedAt: invoices.issuedAt, cancelsInvoiceId: invoices.cancelsInvoiceId })
    .from(invoices)
    .where(
      and(
        eq(invoices.organizationId, org),
        or(eq(invoices.cancelsInvoiceId, id), inv.cancelsInvoiceId ? eq(invoices.id, inv.cancelsInvoiceId) : sql`false`),
      ),
    );
  // Teilrechnungen: auf diese Rechnung angerechnete Anzahlungen und Quittungen (mit USt je Satz für den Ausweis nach
  // § 14 Abs. 5 UStG) bzw. (bei einer Anzahlung/Quittung) die Rechnung, auf die sie angerechnet ist. Maßgeblich ist
  // die festgeschriebene Anrechnung (invoice_credits) – sie bleibt nach einem Storno erhalten, während
  // collective_invoice_id für eine neue Anrechnung frei wird; dazu (Altbestand ohne Zeile) die aktuelle Verknüpfung.
  const creditedRows =
    inv.kind === "invoice" || inv.kind === "collective"
      ? await tx
          .select({ id: invoices.id, kind: invoices.kind, number: invoices.number, issuedAt: invoices.issuedAt, totalCents: invoices.totalCents, netCents: invoices.netCents, vatCents: invoices.vatCents })
          .from(invoices)
          .where(
            and(
              eq(invoices.organizationId, org),
              inArray(invoices.kind, ["deposit", "receipt"]),
              or(
                eq(invoices.collectiveInvoiceId, id),
                inArray(
                  invoices.id,
                  tx
                    .select({ id: invoiceCredits.creditedInvoiceId })
                    .from(invoiceCredits)
                    .where(and(eq(invoiceCredits.organizationId, org), eq(invoiceCredits.invoiceId, id))),
                ),
              ),
            ),
          )
          .orderBy(asc(invoices.issuedAt), asc(invoices.number))
      : [];
  const creditedLines = creditedRows.length
    ? await tx
        .select({ invoiceId: invoiceLines.invoiceId, totalCents: invoiceLines.totalCents, vatRate: invoiceLines.vatRate })
        .from(invoiceLines)
        .where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, creditedRows.map((d) => d.id))))
    : [];
  const credited = creditedRows.map((d) => ({
    ...d,
    vatGroups: computeTotals(creditedLines.filter((l) => l.invoiceId === d.id)).groups.map((g) => ({ rate: g.rate, grossCents: g.grossCents, netCents: g.netCents, vatCents: g.vatCents })),
  }));
  const creditedTo =
    (inv.kind === "deposit" || inv.kind === "receipt") && inv.collectiveInvoiceId
      ? await tx
          .select({ id: invoices.id, number: invoices.number, status: invoices.status })
          .from(invoices)
          .where(and(eq(invoices.organizationId, org), eq(invoices.id, inv.collectiveInvoiceId)))
          .then((r) => r[0] ?? null)
      : null;
  // Leistungstage: festgeschrieben (service_date … service_date_to); Altbelege wie früher live aus den Verknüpfungen
  const serviceDates = inv.serviceDateFixed ? serviceDays(inv) : await legacyLinkedDays(tx, org, inv.id);
  /** Positionen mit Termin-/Doku-Bezug → Überschrift „… zur Behandlung am …“ */
  const serviceLinked = lines.some((l) => !!l.appointmentId || !!l.treatmentRecordId);
  // Belegangaben wie beim Ausstellen (Momentaufnahme); Altbelege ohne Momentaufnahme: aktuelle Stammdaten
  const settings = (o.settings ?? {}) as Record<string, unknown>;
  const docSettings = readDocumentSettings(settings);
  const snap = readInvoiceSnapshot(inv.issuedSnapshot);
  const printed = withSnapshot(snap, {
    organization: o,
    patient,
    billingContact: billing,
    letter: { website: practiceWebsite(settings), qualification: docSettings.qualification, whatsapp: docSettings.whatsapp },
    booking: invoiceBookingLink(settings, { slug: o.slug, publicUrl: process.env.PUBLIC_URL }),
  });
  const archive = inv.status === "draft" ? null : await findInvoiceArchive(tx, org, id);
  const receipts = inv.status === "draft" ? [] : await paymentReceiptsFor(tx, org, id);
  const missingReceipts = inv.status === "draft" ? [] : await paymentsMissingReceipt(tx, org, id);
  return {
    invoice: inv,
    lines,
    /** angerechnete Anzahlungen und Quittungen (Teilrechnungen) */
    credited,
    serviceDates,
    serviceLinked,
    creditedTo,
    payments: pays.map((p) => ({
      ...p.payment,
      voucherCode: p.voucherCode,
      /** Einlösung eines in PodoHero verkauften Einzweckgutscheins: Nummer des Verkaufsbelegs (USt dort abgerechnet) */
      singleVoucherSale: p.voucherOrigin === "sold" && p.voucherPurpose === "single" ? (p.voucherSale ?? "") : null,
      fiscal: p.fiscal
        ? {
            vendor: p.fiscal.vendor,
            tssSerial: p.fiscal.tssSerial,
            txNumber: p.fiscal.txNumber,
            signatureCounter: p.fiscal.signatureCounter,
            signature: p.fiscal.signature,
            startedAt: p.fiscal.startedAt,
            finishedAt: p.fiscal.finishedAt,
            processType: p.fiscal.processType,
            isTest: p.fiscal.isTest,
          }
        : null,
    })),
    /** Praxisangaben für Beleg/Druckansicht (aus der Momentaufnahme); id/settings/slug bleiben aktuell */
    organization: printed.organization,
    /** Person (Belegangaben aus der Momentaufnahme; Kontaktwege für den Versand aktuell) */
    patient: printed.patient,
    billingContact: printed.billingContact,
    /** Website, Berufsbezeichnung, WhatsApp-Hinweis und Buchungshinweis wie auf dem Beleg */
    letter: printed.letter,
    booking: printed.booking,
    /** Belegangaben aus der Momentaufnahme beim Ausstellen (false = Altbeleg, aktuelle Stammdaten) */
    fromSnapshot: printed.fromSnapshot,
    /** Kleinunternehmer-Hinweis im Wortlaut des Belegs */
    smallBusinessNote: smallBusinessNoteFor(snap),
    /** Zuzahlungshinweis im Wortlaut des Belegs (null = früherer Beleg → bisheriger Wortlaut mit 10 €) */
    copaymentNote: copaymentNoteFor(snap),
    /** archiviertes Original (PDF) – null bei Altbelegen vor dem Beleg-Archiv */
    archive: archive
      ? {
          id: archive.id,
          sha256: archive.sha256,
          sizeBytes: archive.sizeBytes,
          createdAt: archive.createdAt,
          /** frühestes Ende der Aufbewahrung (Buchungsbeleg, 8 Jahre; Ablaufhemmung vorbehalten) – zur Laufzeit berechnet */
          retainUntil: bookingDocumentRetentionEnd(inv.issuedAt ?? archive.createdAt),
        }
      : null,
    /** Belege über Zahlungseingänge nach Ausstellung (Kassenbelege) */
    paymentReceipts: receipts,
    /** Kassenzahlungen nach Ausstellung ohne Zahlungsbeleg (Anlegen bei der Buchung gescheitert; auch bei TSE-Ausfall) */
    paymentsMissingReceipt: missingReceipts,
    cancelledBy: related.find((r) => r.cancelsInvoiceId === id) ?? null,
    cancels: related.find((r) => r.id === inv.cancelsInvoiceId) ?? null,
  };
}
/**
 * Leistungstage eines neuen Belegs (sortiert, ohne Doppelte): Behandlungstag der Doku, ohne Doku der Tag des Termins.
 * Ein Termin mit Doku zählt nicht zusätzlich – die Behandlung kann an einem anderen Tag stattgefunden haben als der
 * Termin (sonst stünde ein Leistungszeitraum statt des Behandlungstags auf dem Beleg).
 */
async function linkedServiceDays(tx: Tx, org: string, apptIds: string[], recIds: string[]): Promise<string[]> {
  if (!apptIds.length) return allLinkedDays(tx, org, [], recIds);
  const linked = await tx
    .select({ id: treatmentRecords.id, appointmentId: treatmentRecords.appointmentId })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.appointmentId, apptIds)))
    .orderBy(asc(treatmentRecords.treatedAt));
  const recs = new Set(recIds);
  const undocumented: string[] = [];
  for (const id of apptIds) {
    const mine = linked.filter((l) => l.appointmentId === id);
    if (!mine.length) undocumented.push(id);
    // Position nur mit Terminbezug: erste Doku zum Termin (wie billingFromSource)
    else if (!mine.some((l) => recIds.includes(l.id))) recs.add(mine[0].id);
  }
  return allLinkedDays(tx, org, undocumented, [...recs]);
}

/** Berliner Kalendertage der Termine/Doku-Einträge (sortiert, ohne Doppelte) */
async function allLinkedDays(tx: Tx, org: string, apptIds: string[], recIds: string[]): Promise<string[]> {
  const appts = apptIds.length
    ? await tx.select({ at: appointments.startsAt }).from(appointments).where(and(eq(appointments.organizationId, org), inArray(appointments.id, apptIds)))
    : [];
  const recs = recIds.length
    ? await tx.select({ at: treatmentRecords.treatedAt }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.id, recIds)))
    : [];
  return [...new Set([...appts, ...recs].map((r) => berlinDateIso(r.at)))].sort();
}

/** Altbelege (vor dem festgeschriebenen Leistungsdatum): Tage aus den verknüpften Positionen eines Belegs */
async function legacyLinkedDays(tx: Tx, org: string, invoiceId: string): Promise<string[]> {
  const rows = await tx
    .select({ appointmentId: invoiceLines.appointmentId, treatmentRecordId: invoiceLines.treatmentRecordId })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.organizationId, org), eq(invoiceLines.invoiceId, invoiceId)));
  const ids = (k: "appointmentId" | "treatmentRecordId") => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
  return allLinkedDays(tx, org, ids("appointmentId"), ids("treatmentRecordId"));
}

export type InvoiceBundle = NonNullable<Awaited<ReturnType<typeof loadInvoiceBundle>>>;

export async function getInvoice(auth: AuthContext, id: string) {
  assertCan(auth, "invoices.read");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(id).success) return null;
  const data = await withOrg(org, (tx) => loadInvoiceBundle(tx, org, id));
  if (data) await audit({ organizationId: org, userId: auth.user.id, action: "invoice.read", entity: "invoice", entityId: id });
  return data;
}

/**
 * Stammdaten für das Rechnungsformular.
 * `year`: Jahr der Sammelrechnung – die offenen normalen Quittungen dieses Jahres (der vorausgewählten Person) werden
 * zur Anrechnung angeboten; Standard laufendes Jahr. Für andere Personen lädt das Formular sie nach.
 */
export async function invoiceFormData(auth: AuthContext, preselectPatientId?: string | null, year?: number) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const cols = {
      id: patients.id,
      number: patients.number,
      firstName: patients.firstName,
      lastName: patients.lastName,
      billingContactId: patients.billingContactId,
      careHomeId: patients.careHomeId,
    };
    const recent = await (tx
        .select(cols)
        .from(patients)
        .where(and(eq(patients.organizationId, org), isNull(patients.archivedAt)))
        .orderBy(desc(patients.updatedAt))
        .limit(200));
    // Positionsauswahl: „häufig gebucht“ zuerst (gemeinsam mit der Terminbuchung, src/server/service-catalog.ts)
    const svc = await servicesByUsage(org, tx);
    const prods = await productsForInvoice(tx, org);
    const contacts = await (tx.select().from(billingContacts).where(eq(billingContacts.organizationId, org)).orderBy(asc(billingContacts.name)));
    const o = await (loadOrg(tx, org));
    // offene Anzahlungen (Quittungen) – werden auf Rechnung/Sammelrechnung derselben Person angerechnet
    const deposits = await tx
      .select({ id: invoices.id, patientId: invoices.patientId, number: invoices.number, issuedAt: invoices.issuedAt, totalCents: invoices.totalCents })
      .from(invoices)
      .where(and(eq(invoices.organizationId, org), eq(invoices.kind, "deposit"), eq(invoices.status, "paid"), isNull(invoices.collectiveInvoiceId)))
      .orderBy(asc(invoices.issuedAt));
    // offene normale Quittungen (Teilrechnungen) des Jahres – werden auf die Sammelrechnung angerechnet
    const receiptsYear = year ?? Number(berlinDateIso().slice(0, 4));
    const validPreselect = !!preselectPatientId && z.uuid().safeParse(preselectPatientId).success;
    const openReceipts = validPreselect ? await openReceiptsFor(tx, org, preselectPatientId!, receiptsYear) : [];
    // Leistung laut Quittung (eine Position je Quittung) – für die Übernahme in die Sammelrechnung – und Tag der Leistung
    const depLine = await depositServiceDays(tx, org, deposits.map((d) => d.id));
    let list = recent;
    if (validPreselect && !recent.some((p) => p.id === preselectPatientId)) {
      const extra = await tx.select(cols).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, preselectPatientId)));
      list = [...extra, ...recent];
    }
    list = [...list].sort((a, b) => a.lastName.localeCompare(b.lastName, "de") || (a.firstName ?? "").localeCompare(b.firstName ?? "", "de"));
    const docSettings = readDocumentSettings(o.settings as Record<string, unknown> | null);
    return {
      patients: list,
      services: svc.map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        priceCents: s.priceCents,
        vatRate: s.vatRate,
        requiresTherapeuticPurpose: s.requiresTherapeuticPurpose,
      })),
      products: prods,
      billingContacts: contacts.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
      smallBusiness: o.smallBusiness,
      defaultDueDays: docSettings.dueDays,
      therapeuticDefault: docSettings.therapeuticDefault,
      today: berlinDateIso(),
      receiptsYear,
      openReceipts,
      openDeposits: deposits
        .filter((d): d is typeof d & { patientId: string } => !!d.patientId)
        .map((d) => {
          const l = depLine.get(d.id);
          return {
            ...d,
            description: l?.description ?? "Anzahlung",
            vatRate: l?.vatRate ?? 0,
            appointmentId: l?.appointmentId ?? null,
            treatmentRecordId: l?.treatmentRecordId ?? null,
            serviceDay: l?.serviceDay ?? null,
            appointmentMissed: l?.appointmentMissed ?? false,
          };
        }),
    };
  });
}

/**
 * Übergabe an die Buchhaltung (lexoffice, Voucher-API). Das CRM bleibt führend für Nummern;
 * lexoffice erhält nur den Beleg (Beträge je Steuersatz), keine Positionstexte/medizinischen Details.
 * Der externe Aufruf läuft außerhalb der DB-Transaktion.
 */
export async function pushInvoiceToAccounting(auth: AuthContext, invoiceId: string): Promise<{ ok: boolean; message: string }> {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const prep = await withOrg(org, async (tx) => {
    const [inv] = await tx.select().from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
    if (!inv || inv.status === "draft" || !inv.number || !inv.issuedAt) throw new InvoiceError("Rechnung nicht gefunden oder nicht ausgestellt.");
    if (inv.kind === "deposit") throw new InvoiceError("Anzahlungen werden nicht einzeln übertragen – sie sind in der Sammelrechnung enthalten.");
    // Buchhaltung L1: Altbestand aus dem Import ist schon in der bisherigen Buchhaltung; nichts doppelt übertragen
    if (inv.source !== "crm") {
      throw new InvoiceError("Übernommene Altrechnung (Import) – sie wurde in deiner bisherigen Software bzw. Buchhaltung erfasst und wird nicht an lexoffice übertragen.");
    }
    if (inv.externalSyncedAt) throw new InvoiceError(`Diese Rechnung wurde bereits am ${dateDe(berlinDateIso(inv.externalSyncedAt))} an lexoffice übertragen.`);
    const lines = await tx
      .select({ totalCents: invoiceLines.totalCents, vatRate: invoiceLines.vatRate })
      .from(invoiceLines)
      .where(and(eq(invoiceLines.organizationId, org), eq(invoiceLines.invoiceId, invoiceId)));
    // Normale Quittungen sind eigene, schon einzeln zu übertragende Belege. Auf einer Sammelrechnung (bzw. deren
    // Stornorechnung) angerechnet, wird nur der Rest übertragen – sonst stünde der Umsatz doppelt in der Buchhaltung.
    let receiptIds: string[] = [];
    let sign = 1;
    if (inv.kind === "collective") {
      receiptIds = (
        await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(and(eq(invoices.organizationId, org), eq(invoices.collectiveInvoiceId, inv.id), eq(invoices.kind, "receipt")))
      ).map((r) => r.id);
    } else if (inv.kind === "credit_note") {
      const numbers = stornoReceiptNumbers(inv.notes);
      sign = -1;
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
    const receiptLines = receiptIds.length
      ? await tx
          .select({ totalCents: invoiceLines.totalCents, vatRate: invoiceLines.vatRate })
          .from(invoiceLines)
          .where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, receiptIds)))
      : [];
    const [conn] = await tx
      .select()
      .from(integrationConnections)
      .where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, "lexoffice")));
    const original = inv.cancelsInvoiceId
      ? await tx
          .select({ kind: invoices.kind, issuedAt: invoices.issuedAt, source: invoices.source })
          .from(invoices)
          .where(and(eq(invoices.organizationId, org), eq(invoices.id, inv.cancelsInvoiceId)))
          .then((r) => r[0] ?? null)
      : null;
    if (original && original.source !== "crm") {
      throw new InvoiceError("Storno einer übernommenen Altrechnung – bitte in der Buchhaltung manuell gegen den Originalbeleg buchen.");
    }
    return { inv, lines, receiptLines, sign, conn: conn ?? null, original };
  });
  const { inv, lines, receiptLines, sign, conn, original } = prep;
  const number = inv.number!;
  const groups = remainingVatGroups(
    computeTotals(lines).groups,
    computeTotals(receiptLines).groups.map((g) => ({ rate: g.rate, grossCents: g.grossCents * sign })),
  );
  if (receiptLines.length && groups.some((g) => Math.sign(g.grossCents) !== sign)) {
    throw new InvoiceError("Die angerechneten Quittungen passen nicht zu den Steuersätzen der Sammelrechnung – bitte manuell buchen.");
  }
  if (receiptLines.length && !groups.length) {
    const message = "Vollständig durch Quittungen bezahlt (diese werden einzeln übertragen) – nichts zu übertragen.";
    await withOrg(org, (tx) =>
      tx.insert(syncLog).values({ organizationId: org, provider: "lexoffice", direction: "push", entity: "invoice", entityId: inv.id, ok: true, message: `${number}: ${message}`.slice(0, 500) }),
    );
    await audit({ organizationId: org, userId: auth.user.id, action: "invoice.push_accounting", entity: "invoice", entityId: invoiceId, meta: { number, ok: true, skipped: "covered_by_receipts" } });
    return { ok: true, message };
  }

  let ok = true;
  let message: string;
  let externalId: string | null = null;
  try {
    const adapter = getAdapter("lexoffice", conn ? { provider: "lexoffice", status: conn.status, config: conn.config, secretEnc: conn.secretEnc, organizationId: org } : { status: "mock" });
    const res = await adapter.pushVoucher({
      invoiceId: inv.id,
      number,
      kind: inv.kind,
      date: inv.issuedAt!,
      serviceDate: accountingServiceDate(inv, original),
      dueDate: inv.dueAt,
      totalGrossCents: groups.reduce((s, g) => s + g.grossCents, 0),
      totalTaxCents: groups.reduce((s, g) => s + vatPortion(g.grossCents, g.rate), 0),
      lines: groups.map((g) => ({ grossCents: g.grossCents, vatRate: g.rate })),
      // Storno einer Zuzahlungsquittung: „Storno Zuzahlungsquittung …“ statt „Stornorechnung …“
      remark: accountingRemark(inv.kind, number, original?.kind, receiptLines.length > 0),
      // TODO: Kontakt (upsertContact) und PDF-Belegbild übergeben, sobald PDF-Erzeugung vorhanden ist
    });
    externalId = res.externalId;
    message = adapter.isMock ? "Schnittstelle im Testmodus – Beleg vorgemerkt" : "Beleg an lexoffice übertragen.";
    const taxHint = monthSpanTaxHint(inv, groups);
    if (taxHint) message += ` ${taxHint}`;
  } catch (e) {
    ok = false;
    message = e instanceof Error ? `Übertragung fehlgeschlagen: ${e.message}` : "Übertragung fehlgeschlagen.";
  }

  await withOrg(org, async (tx) => {
    await tx.insert(syncLog).values({
      organizationId: org,
      provider: "lexoffice",
      direction: "push",
      entity: "invoice",
      entityId: inv.id,
      ok,
      message: `${number}: ${message}`.slice(0, 500),
    });
    // externalRef/externalSyncedAt sind nicht durch den GoBD-Trigger gesperrt
    if (ok && externalId && conn?.status === "connected") {
      await tx
        .update(invoices)
        .set({ externalRef: externalId, externalSyncedAt: new Date() })
        .where(and(eq(invoices.organizationId, org), eq(invoices.id, inv.id)));
    }
  });
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.push_accounting", entity: "invoice", entityId: invoiceId, meta: { number, ok } });
  return { ok, message };
}
