"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/session";
import { parseMoney } from "@/lib/format";
import {
  addPayments,
  cancelInvoice,
  createDeposit,
  createInvoice,
  depositInput,
  DuplicateInvoiceError,
  InvoiceError,
  OpenDepositError,
  PracticeDataError,
  invoiceInput,
  invoiceReceiver,
  openReceiptsForPatient,
  paymentInput,
} from "@/server/invoices";
import { pushInvoiceToAccounting, resolveAccounting } from "@/server/accounting";
import { createPaymentLink, sendPaymentLink, simulateTestPayment, startTerminalPayment } from "@/server/card-payments";
import { requestIdField } from "@/server/form-request";
import { sendInvoiceEmail } from "@/server/invoice-delivery";
import { ArchiveIntegrityError } from "@/server/document-archive";
import { createMissingPaymentReceipt, PaymentReceiptError, sendPaymentReceiptEmail } from "@/server/payment-receipts";
import { createDunnings, markDunningPosted, sendDunningEmail } from "@/server/dunning";
import { DUNNING_STAGE_LABEL, type DunningStage } from "@/lib/dunning";

export type InvoiceFormState = { error?: string; /** Feld zur Meldung – sie steht zusätzlich direkt daran */ field?: "patientId"; /** gleicher Beleg am selben Tag – „Trotzdem erstellen“ nötig */ duplicate?: { id: string; number: string | null; href?: string | null; label?: string }; /** Weg zum Beheben (z. B. offene Anzahlung, fehlende Praxisdaten) */ link?: { href: string; label: string } } | undefined;
export type SimpleState = { error?: string; success?: string } | undefined;

function parseJson(raw: FormDataEntryValue | null): unknown {
  try {
    return JSON.parse(String(raw ?? "[]"));
  } catch {
    return [];
  }
}

function errorMessage(e: unknown): string {
  if (e instanceof InvoiceError || e instanceof PaymentReceiptError || e instanceof ArchiveIntegrityError) return e.message;
  console.error(e);
  return "Speichern fehlgeschlagen. Bitte erneut versuchen.";
}

export async function createInvoiceAction(_: InvoiceFormState, form: FormData): Promise<InvoiceFormState> {
  const auth = await requireAuth("invoices.write");
  // zuerst die Person: ihr Feld steht oben im Formular (dieselbe Regel prüft createInvoice noch einmal)
  if (!form.get("patientId")) {
    if (form.get("kind") !== "collective") return { error: "Bitte eine Patient:in wählen.", field: "patientId" };
    if (!form.get("billingContactId")) return { error: "Für eine Sammelrechnung bitte eine Patient:in oder einen Rechnungsempfänger (z. B. Pflegeheim) wählen.", field: "patientId" };
  }
  const parsed = invoiceInput.safeParse({
    kind: form.get("kind"),
    patientId: form.get("patientId"),
    billingContactId: form.get("billingContactId"),
    serviceDate: form.get("serviceDate"),
    serviceDateTo: form.get("serviceDateTo"),
    dueDays: form.get("dueDays") || undefined,
    therapeuticConfirmed: form.get("therapeuticConfirmed") === "on",
    therapeuticSource: form.get("therapeuticSource") === "setting" ? "setting" : "manual",
    notes: form.get("notes"),
    lines: parseJson(form.get("lines")),
    payments: parseJson(form.get("payments")),
    depositIds: parseJson(form.get("depositIds")),
    receiptIds: parseJson(form.get("receiptIds")),
    collectiveYear: form.get("collectiveYear") ?? undefined,
    duplicateAck: form.get("duplicateAck"),
    requestId: form.get("requestId"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  let id: string;
  try {
    id = (await createInvoice(auth, parsed.data)).id;
  } catch (e) {
    if (e instanceof DuplicateInvoiceError) return { error: e.message, duplicate: e.duplicate };
    if (e instanceof OpenDepositError) return { error: e.message, link: { href: `/rechnungen/${e.deposit.id}`, label: `Anzahlung ${e.deposit.number} öffnen` } };
    if (e instanceof PracticeDataError) return { error: e.message, link: e.link };
    return { error: errorMessage(e) };
  }
  revalidatePath("/rechnungen");
  if (parsed.data.patientId) revalidatePath(`/kunden/${parsed.data.patientId}`);
  redirect(`/rechnungen/${id}`);
}

/** Offene (bezahlte, noch nicht angerechnete) Quittungen einer Person im Jahr – für die Sammelrechnung im Formular. */
export async function openReceiptsAction(patientId: string, year: number) {
  const auth = await requireAuth("invoices.write");
  if (typeof patientId !== "string" || typeof year !== "number") return [];
  return openReceiptsForPatient(auth, patientId, year);
}

/** Hinterlegter Rechnungsempfänger bzw. Pflegeheim einer im Formular gewählten Person (null = nicht gefunden). */
export async function invoiceReceiverAction(patientId: string) {
  const auth = await requireAuth("invoices.write");
  return typeof patientId === "string" ? invoiceReceiver(auth, patientId) : null;
}

/** Anzahlung (Vorauszahlung vor der Behandlung) – aus einem künftigen Termin oder ohne Termin; wird später angerechnet. */
export async function createDepositAction(_: InvoiceFormState, form: FormData): Promise<InvoiceFormState> {
  const auth = await requireAuth("invoices.write");
  const parsed = depositInput.safeParse({
    patientId: form.get("patientId"),
    appointmentId: form.get("appointmentId"),
    treatmentRecordId: form.get("treatmentRecordId"),
    description: form.get("description"),
    amountCents: parseMoney(String(form.get("amount") ?? "")) ?? 0,
    vatRate: form.get("vatRate") ?? 0,
    method: form.get("method"),
    notes: form.get("notes"),
    registerReceiptNo: form.get("registerReceiptNo"),
    requestId: form.get("requestId"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  let id: string;
  try {
    id = (await createDeposit(auth, parsed.data)).id;
  } catch (e) {
    if (e instanceof PracticeDataError) return { error: e.message, link: e.link };
    return { error: errorMessage(e) };
  }
  revalidatePath("/rechnungen");
  revalidatePath(`/kunden/${parsed.data.patientId}`);
  if (parsed.data.appointmentId) revalidatePath(`/kalender/termin/${parsed.data.appointmentId}`);
  redirect(`/rechnungen/${id}`);
}

export async function addPaymentAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const invoiceId = String(form.get("invoiceId") ?? "");
  const parsed = z.array(paymentInput).min(1, "Bitte eine Zahlung angeben.").safeParse(parseJson(form.get("payments")));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const requestId = requestIdField.safeParse(form.get("requestId"));
  if (!requestId.success) return { error: requestId.error.issues[0]?.message };
  let receipts: { id: string }[] = [];
  let receiptFailed = false;
  try {
    const r = await addPayments(auth, invoiceId, parsed.data, { requestId: requestId.data });
    receipts = r.receipts;
    receiptFailed = r.receiptFailed;
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath(`/rechnungen/${invoiceId}`);
  revalidatePath("/rechnungen");
  // Zahlung gebucht, aber Zahlungsbeleg nicht angelegt: deutliche Warnung oben auf der Rechnungsseite (kein Formular
  // mehr offen – sonst würde die Zahlung womöglich ein zweites Mal erfasst)
  if (receiptFailed && z.uuid().safeParse(invoiceId).success) redirect(`/rechnungen/${invoiceId}?zahlungsbeleg=fehlt`);
  // Kassenvorgang: Zahlungsbeleg direkt zum Aushändigen anbieten (Drucken/PDF/E-Mail oben auf der Rechnungsseite)
  if (receipts.length && z.uuid().safeParse(invoiceId).success) redirect(`/rechnungen/${invoiceId}?beleg=${receipts.map((r) => r.id).join(",")}`);
  return { success: "Zahlung erfasst." };
}

export async function createMissingReceiptAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  const paymentId = z.uuid().safeParse(form.get("paymentId"));
  if (!id.success || !paymentId.success) return { error: "Zahlung nicht gefunden." };
  let receipt: { id: string; number: string };
  try {
    receipt = await createMissingPaymentReceipt(auth, id.data, paymentId.data);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  refresh(id.data);
  redirect(`/rechnungen/${id.data}?beleg=${receipt.id}`);
}

export async function cancelInvoiceAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const invoiceId = String(form.get("invoiceId") ?? "");
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  const requestId = requestIdField.safeParse(form.get("requestId"));
  if (!requestId.success) return { error: requestId.error.issues[0]?.message };
  let creditId: string;
  try {
    // „Ware zurück ins Lager?“ je Produktposition – ohne Auswahlfeld (Beleg ohne Produkte) alle
    const restockLineIds = form.get("restockChoice") === "1" ? form.getAll("restockLine").map(String) : undefined;
    creditId = (await cancelInvoice(auth, invoiceId, reason, { restockLineIds, requestId: requestId.data })).id;
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath("/rechnungen");
  redirect(`/rechnungen/${creditId}`);
}

export async function pushToLexofficeAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const invoiceId = String(form.get("invoiceId") ?? "");
  try {
    const r = await pushInvoiceToAccounting(auth, invoiceId);
    revalidatePath(`/rechnungen/${invoiceId}`);
    return r.ok ? { success: r.message } : { error: r.message };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** Ausgang einer unklaren Übertragung nach Blick in lexoffice festhalten */
export async function resolveAccountingAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  const found = String(form.get("found") ?? "");
  if (!id.success || (found !== "ja" && found !== "nein")) return { error: "Bitte angeben, ob der Beleg in lexoffice vorhanden ist." };
  try {
    const success = await resolveAccounting(auth, id.data, found === "ja");
    revalidatePath(`/rechnungen/${id.data}`);
    revalidatePath("/rechnungen");
    return { success };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export type LinkState = { error?: string; success?: string; url?: string } | undefined;

const invoiceIdOf = (form: FormData) => z.uuid().safeParse(form.get("invoiceId"));

function refresh(id: string) {
  revalidatePath(`/rechnungen/${id}`);
  revalidatePath("/rechnungen");
}

export async function sendInvoiceEmailAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  if (!id.success) return { error: "Rechnung nicht gefunden." };
  try {
    const r = await sendInvoiceEmail(auth, id.data);
    refresh(id.data);
    return { success: r.mock ? `Testmodus: E-Mail an ${r.to} vorbereitet, aber nicht wirklich versendet.` : `Rechnung an ${r.to} gesendet.` };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function sendPaymentReceiptEmailAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  const receiptId = z.uuid().safeParse(form.get("receiptId"));
  if (!id.success || !receiptId.success) return { error: "Zahlungsbeleg nicht gefunden." };
  try {
    const r = await sendPaymentReceiptEmail(auth, id.data, receiptId.data);
    refresh(id.data);
    return { success: r.mock ? `Testmodus: E-Mail an ${r.to} vorbereitet, aber nicht wirklich versendet.` : `Zahlungsbeleg an ${r.to} gesendet.` };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export type TerminalState = { error?: string; success?: string; confirmRef?: string } | undefined;

export async function startTerminalAction(_: TerminalState, form: FormData): Promise<TerminalState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  if (!id.success) return { error: "Rechnung nicht gefunden." };
  try {
    const confirmRef = form.get("confirmRef");
    const r = await startTerminalPayment(auth, id.data, { confirmRef: typeof confirmRef === "string" ? confirmRef : null });
    if (r.status === "confirm") return { confirmRef: r.ref };
    refresh(id.data);
    if (r.status === "booked") return { success: "Für diese Rechnung ist schon eine Zahlung eingegangen und gebucht. Es wurde nichts neu gestartet. Mit eigener Praxiskasse: bitte dort zusätzlich erfassen." };
    return {
      success: r.mock
        ? "Testmodus: Terminal-Zahlung vorgemerkt. Mit „Testzahlung simulieren“ als bezahlt buchen."
        : "Betrag wurde an das Terminal gesendet. Die Zahlung wird nach Bestätigung durch SumUp automatisch gebucht.",
    };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function createPaymentLinkAction(_: LinkState, form: FormData): Promise<LinkState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  if (!id.success) return { error: "Rechnung nicht gefunden." };
  try {
    const r = await createPaymentLink(auth, id.data);
    refresh(id.data);
    return { url: r.url, success: r.mock ? "Testmodus: Link ist nicht echt bezahlbar." : "Zahlungslink erzeugt." };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function sendPaymentLinkAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  const channel = z.enum(["email", "sms", "whatsapp"]).safeParse(form.get("channel"));
  if (!id.success || !channel.success) return { error: "Eingaben prüfen." };
  try {
    const r = await sendPaymentLink(auth, id.data, channel.data);
    return { success: r.mock ? "Testmodus: Nachricht gespeichert, aber nicht wirklich versendet." : "Zahlungslink versendet." };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function simulatePaymentAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = invoiceIdOf(form);
  if (!id.success) return { error: "Rechnung nicht gefunden." };
  try {
    const r = await simulateTestPayment(auth, id.data);
    refresh(id.data);
    return r === "gebucht" ? { success: "Testzahlung gebucht." } : { error: `Testzahlung nicht gebucht: ${r}` };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

// ───────────── Mahnwesen ─────────────

export type DunningActionState = { error?: string; success?: string; skipped?: string[] } | undefined;

/** Für die ausgewählten Rechnungen die jeweils fällige nächste Mahnstufe erstellen. */
export async function createDunningsAction(_: DunningActionState, form: FormData): Promise<DunningActionState> {
  const auth = await requireAuth("invoices.write");
  const ids = z.array(z.uuid()).max(200).safeParse(form.getAll("invoiceId"));
  if (!ids.success || !ids.data.length) return { error: "Bitte mindestens eine Rechnung auswählen." };
  try {
    const r = await createDunnings(auth, ids.data);
    revalidatePath("/rechnungen/mahnungen");
    for (const c of r.created) revalidatePath(`/rechnungen/${c.invoiceId}`);
    const skipped = r.skipped.map((s) => `${s.number ?? "Rechnung"}: ${s.reason}`);
    if (!r.created.length) return { error: "Keine Mahnung erstellt.", skipped };
    const counts = new Map<DunningStage, number>();
    for (const c of r.created) counts.set(c.stage, (counts.get(c.stage) ?? 0) + 1);
    const text = [...counts].map(([stage, n]) => `${n}× ${DUNNING_STAGE_LABEL[stage]}`).join(", ");
    return { success: `Erstellt: ${text}. Jetzt als PDF drucken oder per E-Mail senden.`, skipped };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

const dunningIdOf = (form: FormData) => z.uuid().safeParse(form.get("dunningId"));

export async function sendDunningEmailAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = dunningIdOf(form);
  if (!id.success) return { error: "Mahnung nicht gefunden." };
  try {
    const r = await sendDunningEmail(auth, id.data);
    refresh(r.invoiceId);
    revalidatePath("/rechnungen/mahnungen");
    return { success: r.mock ? `Testmodus: nicht versendet (E-Mail an ${r.to} nur simuliert, kein Versandvermerk gesetzt).` : `An ${r.to} gesendet.` };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function markDunningPostedAction(_: SimpleState, form: FormData): Promise<SimpleState> {
  const auth = await requireAuth("invoices.write");
  const id = dunningIdOf(form);
  if (!id.success) return { error: "Mahnung nicht gefunden." };
  try {
    const r = await markDunningPosted(auth, id.data);
    refresh(r.invoiceId);
    revalidatePath("/rechnungen/mahnungen");
    return { success: "Als per Post versendet vermerkt." };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}
