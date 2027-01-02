import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { withOrg } from "@/db";
import { consents, invoices, messages, patients, billingContacts } from "@/db/schema";
import { IntegrationHttpError } from "@/integrations/errors";
import { getAdapter } from "@/integrations/registry";
import { describeError } from "@/integrations/test-connection";
import type { MessagingProvider, NormalizedWebhookEvent, PaymentPort } from "@/integrations/types";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { money } from "@/lib/format";
import { adapterFor, loadConnection, logSync } from "./integrations";
import { InvoiceError } from "./invoices";
import { IMPORTED_INVOICE_LOCKED } from "@/lib/invoice-labels";
import { isCheckoutLink, markCheckoutOff, retireCheckout, switchOffCheckout } from "./checkout-off";
import { processSumupEvent } from "./webhooks";

/**
 * SumUp direkt aus der Rechnung: Kartenzahlung am Solo-Terminal und Zahlungslink.
 * Das Ergebnis kommt per Webhook (src/app/api/webhooks/[provider]) und wird über
 * processSumupEvent → recordProviderPayment idempotent gebucht. Beschreibung an SumUp: nur Rechnungsnummer.
 */

async function loadOpenInvoice(org: string, invoiceId: string) {
  const [inv] = await withOrg(org, (tx) => tx.select().from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId))));
  if (!inv) throw new InvoiceError("Rechnung nicht gefunden.");
  if (inv.status !== "issued" && inv.status !== "partially_paid") throw new InvoiceError("Die Rechnung ist nicht offen.");
  // Altbestand aus dem Import: offen ist er in der bisherigen Software – keine Kartenzahlung/kein Zahlungslink (Buchhaltung P1)
  if (inv.source !== "crm") throw new InvoiceError(IMPORTED_INVOICE_LOCKED);
  const open = inv.totalCents - inv.paidCents;
  if (open <= 0) throw new InvoiceError("Kein offener Betrag.");
  return { inv, open };
}

async function sumupPort(org: string) {
  const conn = await loadConnection(org, "sumup");
  try {
    return { port: getAdapter("sumup", conn ?? { status: "disconnected" }), conn };
  } catch (e) {
    throw new InvoiceError(`SumUp ist nicht eingerichtet (Einstellungen → Schnittstellen). ${describeError(e)}`.slice(0, 300));
  }
}

const webhookUrl = (org: string) => (process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL.replace(/\/$/, "")}/api/webhooks/sumup?org=${org}` : undefined);

const READER = "reader:";

/**
 * Stand eines früheren Terminal-Starts. „over“: abgeschlossen (nicht bezahlt oder schon gebucht), „unclear“: läuft noch oder
 * SumUp antwortet nicht, „unbookable“: bezahlt, passt aber nicht zum offenen Betrag (Meldung liegt im Posteingang).
 */
async function earlierTerminalPayment(org: string, port: PaymentPort, objectId: string): Promise<"booked" | "over" | "unclear" | "unbookable"> {
  // Testmodus: Der Mock meldet jede Zahlung sofort als bezahlt; gebucht wird dort nur über „Testzahlung simulieren“
  if (port.isMock) return "unclear";
  try {
    const { status } = await port.getTransaction(objectId, "client_transaction_id");
    if (status === "failed" || status === "cancelled") return "over";
    // auch „refunded“ fragt nach: SumUp kann damit eine Teilerstattung meinen, der Rest wäre dann bezahlt
    if (status !== "paid") return "unclear";
    // bezahlt, aber die Meldung von SumUp ist noch nicht da: über denselben Weg buchen wie der Webhook
    const booked = await processSumupEvent(org, { provider: "sumup", externalId: `terminal:${objectId}`, type: "solo.transaction.updated", objectId, status, needsFetch: true, raw: null }, { port });
    return booked === "gebucht" ? "booked" : booked === "bereits gebucht" ? "over" : booked.startsWith("nicht zugeordnet") ? "unbookable" : "unclear";
  } catch (e) {
    await logSync(org, "sumup", { direction: "in", ok: false, message: `Stand der letzten Terminal-Zahlung: ${describeError(e)}` });
    return "unclear";
  }
}

/**
 * Betrag an das Solo-Terminal senden. Gab es für die Rechnung schon Starts (Doppelklick, Verbindungsabbruch, zweites Gerät),
 * wird erst bei SumUp nachgesehen: bezahlt → gebucht statt neu gestartet; der letzte unklar → Rückfrage. `confirmRef` ist der
 * Start, den die Person am Terminal geprüft hat – ein inzwischen neuerer fragt wieder nach.
 */
export async function startTerminalPayment(auth: AuthContext, invoiceId: string, opts: { confirmRef?: string | null; port?: PaymentPort } = {}) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const { inv, open } = await loadOpenInvoice(org, invoiceId);
  const { port: configuredPort, conn } = await sumupPort(org);
  const port = opts.port ?? configuredPort;
  const configured = typeof conn?.config?.readerId === "string" ? (conn.config.readerId as string).trim() : "";
  const readerId = configured || (port.isMock ? "mock-reader" : "");
  if (!readerId) throw new InvoiceError("Bitte die Terminal-ID (Reader ID) des Solo-Terminals unter Einstellungen → Schnittstellen → SumUp hinterlegen.");
  // vor Migration 0082 stand der letzte Start nur in checkout_ref
  const legacy = inv.checkoutRef?.startsWith(READER) ? inv.checkoutRef.slice(READER.length) : null;
  const refs = inv.terminalRefs.length || !legacy ? inv.terminalRefs : [legacy];
  const last = refs.at(-1);
  let confirm = false;
  for (const ref of refs.slice(-5).reverse()) {
    const earlier = await earlierTerminalPayment(org, port, ref);
    if (earlier === "booked") return { status: "booked" as const, mock: port.isMock };
    if (earlier === "unbookable")
      throw new InvoiceError("Für diese Rechnung ist bei SumUp schon eine Kartenzahlung eingegangen, die nicht zum offenen Betrag passt. Bitte nicht noch einmal kassieren: Im Posteingang steht, was zu prüfen ist.");
    // ältere unklare Starts hat die Person bei einem späteren Start schon geprüft
    if (earlier === "unclear" && ref === last && opts.confirmRef !== ref) confirm = true;
  }
  const row = and(eq(invoices.organizationId, org), eq(invoices.id, inv.id));
  // Start VOR dem Aufruf vermerken – nur, wenn sich seit dem Laden nichts geändert hat (Zahlung gebucht, storniert, anderer
  // Start). Sonst ginge der alte Betrag noch einmal ans Terminal.
  const claim = `start-${randomUUID()}`;
  const claimed = confirm
    ? []
    : await withOrg(org, (tx) =>
        tx
          .update(invoices)
          .set({ terminalRefs: legacy && !inv.terminalRefs.length ? [legacy, claim] : sql`array_append(${invoices.terminalRefs}, ${claim})` })
          .where(and(row, eq(invoices.status, inv.status), eq(invoices.paidCents, inv.paidCents), sql`cardinality(${invoices.terminalRefs}) = ${inv.terminalRefs.length}`))
          .returning({ id: invoices.id }),
      );
  if (!claimed.length) {
    const [now] = await withOrg(org, (tx) => tx.select({ paidCents: invoices.paidCents, status: invoices.status }).from(invoices).where(row));
    if (now?.status !== "cancelled" && (now?.paidCents ?? 0) > inv.paidCents) return { status: "booked" as const, mock: port.isMock };
    if (confirm) return { status: "confirm" as const, ref: last!, mock: port.isMock };
    throw new InvoiceError("Die Rechnung hat sich gerade geändert, zum Beispiel durch einen Start an einem anderen Gerät. Bitte am Terminal nachsehen und die Seite neu laden.");
  }
  const settle = (set: { terminalRefs: SQL; checkoutRef?: SQL }) => withOrg(org, (tx) => tx.update(invoices).set(set).where(row));
  let clientTransactionId: string;
  try {
    ({ clientTransactionId } = await port.startTerminalPayment({
      readerId,
      amountCents: open,
      description: `Rechnung ${inv.number}`,
      reference: inv.id,
      returnUrl: webhookUrl(org),
    }));
  } catch (e) {
    // Von SumUp abgelehnt (4xx): am Terminal steht nichts. Sonst (Zeitüberschreitung, 5xx) bleibt der Vermerk → Rückfrage.
    const refused = e instanceof IntegrationHttpError && e.status >= 400 && e.status < 500 && e.status !== 408;
    if (refused) await settle({ terminalRefs: sql`array_remove(${invoices.terminalRefs}, ${claim})` });
    await logSync(org, "sumup", { direction: "out", ok: false, message: `Terminal: ${describeError(e)}`, entity: "invoice", entityId: inv.id });
    throw new InvoiceError(
      refused
        ? "Terminal-Zahlung konnte nicht gestartet werden (Details im Synchronisationsprotokoll)."
        : "Keine Antwort von SumUp. Bitte am Terminal nachsehen, ob der Betrag dort steht, bevor du es noch einmal versuchst.",
    );
  }
  await settle({
    terminalRefs: sql`array_replace(${invoices.terminalRefs}, ${claim}, ${clientTransactionId})`,
    // ein Zahlungslink (auch einer, der eben erst entstand) bleibt vermerkt, damit ihn ein Storno abschalten kann
    checkoutRef: sql`case when ${invoices.checkoutRef} like 'checkout:%' then ${invoices.checkoutRef} else ${`${READER}${clientTransactionId}`} end`,
  });
  await logSync(org, "sumup", { direction: "out", ok: true, message: `Terminal-Zahlung ${money(open)} gestartet${port.isMock ? " (Testmodus)" : ""}`, entity: "invoice", entityId: inv.id });
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.terminal_start", entity: "invoice", entityId: inv.id, meta: { amountCents: open, mock: port.isMock } });
  return { status: "started" as const, mock: port.isMock, amountCents: open };
}

export async function createPaymentLink(auth: AuthContext, invoiceId: string, opts: { port?: PaymentPort } = {}) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const { inv, open } = await loadOpenInvoice(org, invoiceId);
  const port = opts.port ?? (await sumupPort(org)).port;
  await assertOldLinkUnpaid(org, port, inv.id, inv.checkoutRef);
  // SumUp verlangt eindeutige checkout_reference → Rechnungs-ID + Zufallssuffix (Zuordnung über die ersten 36 Zeichen)
  const reference = `${inv.id}.${randomBytes(4).toString("hex")}`;
  let res: Awaited<ReturnType<typeof port.createCheckout>>;
  try {
    res = await port.createCheckout({ reference, amountCents: open, description: `Rechnung ${inv.number}`, returnUrl: webhookUrl(org) });
  } catch (e) {
    await logSync(org, "sumup", { direction: "out", ok: false, message: `Zahlungslink: ${describeError(e)}`, entity: "invoice", entityId: inv.id });
    throw new InvoiceError("Zahlungslink konnte nicht erzeugt werden (Details im Synchronisationsprotokoll).");
  }
  if (!res.url) throw new InvoiceError("SumUp hat keinen Zahlungslink geliefert (Hosted Checkout im SumUp-Konto aktivieren).");
  if (!isAllowedPaymentUrl(res.url, port.isMock)) {
    await logSync(org, "sumup", { direction: "out", ok: false, message: "Zahlungslink mit unerwarteter Adresse verworfen", entity: "invoice", entityId: inv.id });
    throw new InvoiceError("SumUp hat einen ungültigen Zahlungslink geliefert.");
  }
  // Nur eintragen, wenn die Rechnung noch denselben offenen Betrag hat. Sonst (storniert, Zahlung gebucht) den neuen Link
  // gleich abschalten. Ersetzt er einen älteren, wird der alte abgeschaltet: Es gilt immer nur ein Link je Rechnung.
  const newRef = `checkout:${res.checkoutId}`;
  const row = and(eq(invoices.organizationId, org), eq(invoices.id, inv.id));
  const saved = await withOrg(org, async (tx) => {
    const [now] = await tx.select({ status: invoices.status, paidCents: invoices.paidCents, checkoutRef: invoices.checkoutRef }).from(invoices).where(row).for("update");
    const ok = !!now && (now.status === "issued" || now.status === "partially_paid") && now.paidCents === inv.paidCents;
    if (!ok) await tx.update(invoices).set({ checkoutOffRefs: markCheckoutOff(newRef) }).where(row);
    else await tx.update(invoices).set({ paymentLinkUrl: res.url, checkoutRef: newRef, checkoutOffRefs: markCheckoutOff(now.checkoutRef) }).where(row);
    return { ok, off: !ok || isCheckoutLink(now.checkoutRef) };
  });
  if (saved.off) await switchOffCheckout(org, inv.id, opts);
  // Beim Abschalten kann sich herausstellen, dass der alte Link eben bezahlt wurde: Dann hat die Buchung den neuen schon wieder entfernt
  const [after] = saved.ok ? await withOrg(org, (tx) => tx.select({ checkoutRef: invoices.checkoutRef }).from(invoices).where(row)) : [];
  if (after?.checkoutRef !== newRef) throw new InvoiceError("Die Rechnung hat sich gerade geändert, zum Beispiel durch eine Zahlung oder einen Storno. Bitte die Seite neu laden.");
  await logSync(org, "sumup", { direction: "out", ok: true, message: `Zahlungslink über ${money(open)} erzeugt${port.isMock ? " (Testmodus)" : ""}`, entity: "invoice", entityId: inv.id });
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.payment_link", entity: "invoice", entityId: inv.id, meta: { amountCents: open, mock: port.isMock } });
  return { url: res.url, mock: port.isMock };
}

/**
 * Bisheriger Link schon bezahlt, die Meldung von SumUp aber noch nicht da? Dann buchen bzw. melden wie der Webhook und abbrechen –
 * sonst bekäme die Person einen zweiten Link für dieselbe Rechnung. Im Testmodus meldet der Mock jede Zahlung als bezahlt.
 */
async function assertOldLinkUnpaid(org: string, port: PaymentPort, invoiceId: string, ref: string | null) {
  if (port.isMock || !isCheckoutLink(ref)) return;
  let result: string;
  try {
    result = await processSumupEvent(org, { provider: "sumup", externalId: `link:${ref}`, type: "CHECKOUT_STATUS_CHANGED", objectId: ref.slice("checkout:".length), status: null, needsFetch: true, raw: null }, { port });
  } catch (e) {
    // unbekannter Link oder SumUp nicht erreichbar: Das Abschalten des alten Links prüft es noch einmal
    await logSync(org, "sumup", { direction: "in", ok: false, message: `Stand des bisherigen Zahlungslinks: ${describeError(e)}`, entity: "invoice", entityId: invoiceId });
    return;
  }
  if (result === "gebucht") throw new InvoiceError("Über den bisherigen Zahlungslink ist gerade eine Zahlung eingegangen, sie ist jetzt gebucht. Bitte die Seite neu laden.");
  if (!result.startsWith("nicht zugeordnet")) return;
  // verbrauchten Link von der Rechnung nehmen: Nach der Klärung lässt sich ein neuer erzeugen
  await withOrg(org, (tx) => tx.update(invoices).set({ paymentLinkUrl: null, checkoutRef: null }).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId), eq(invoices.checkoutRef, ref))));
  throw new InvoiceError("Über den bisherigen Zahlungslink ist schon eine Zahlung eingegangen, die nicht zum offenen Betrag passt. Bitte zuerst im Posteingang nachsehen und sie klären. Danach kannst du einen neuen Link erzeugen.");
}

/** Nur https-Links von SumUp (bzw. der Mock-Domain im Testmodus) speichern und ausliefern. */
export function isAllowedPaymentUrl(url: string, mock: boolean): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host === "sumup.com" || host.endsWith(".sumup.com")) return true;
  return mock && host === "pay.example.invalid";
}

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const validPhone = (p: string) => /^\+?[\d\s()/-]{6,25}$/.test(p) && p.replace(/\D/g, "").length >= 7 && p.replace(/\D/g, "").length <= 15;

const PROVIDER: Record<"email" | "sms" | "whatsapp", MessagingProvider> = { email: "email_imap", sms: "sms", whatsapp: "whatsapp" };

/** Zahlungslink versenden – Text nur mit Rechnungsnummer und Betrag, keine Leistungen. */
export async function sendPaymentLink(auth: AuthContext, invoiceId: string, channel: "email" | "sms" | "whatsapp") {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const data = await withOrg(org, async (tx) => {
    const [inv] = await tx.select().from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
    if (!inv) return null;
    const [p] = inv.patientId ? await tx.select().from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, inv.patientId))) : [];
    const [b] = inv.billingContactId ? await tx.select().from(billingContacts).where(and(eq(billingContacts.organizationId, org), eq(billingContacts.id, inv.billingContactId))) : [];
    let whatsappOk = false;
    if (p && channel === "whatsapp") {
      const [c] = await tx
        .select({ granted: consents.granted })
        .from(consents)
        .where(and(eq(consents.organizationId, org), eq(consents.patientId, p.id), eq(consents.type, "whatsapp")))
        .orderBy(desc(consents.recordedAt))
        .limit(1);
      whatsappOk = c?.granted === true;
    }
    return { inv, p: p ?? null, b: b ?? null, whatsappOk };
  });
  if (!data) throw new InvoiceError("Rechnung nicht gefunden.");
  const { inv, p, b } = data;
  if (!inv.paymentLinkUrl) throw new InvoiceError("Bitte zuerst einen Zahlungslink erzeugen.");
  if (inv.status !== "issued" && inv.status !== "partially_paid") throw new InvoiceError("Die Rechnung ist nicht offen.");
  // Altbestand aus dem Import: offen ist er in der bisherigen Software – keine Kartenzahlung/kein Zahlungslink (Buchhaltung P1)
  if (inv.source !== "crm") throw new InvoiceError(IMPORTED_INVOICE_LOCKED);
  let to: string | null = null;
  if (channel === "email") to = b?.email || p?.email || null;
  else {
    if (!p) throw new InvoiceError("SMS/WhatsApp nur an die Person selbst – bitte per E-Mail senden.");
    if (channel === "whatsapp" && !data.whatsappOk) throw new InvoiceError("Keine WhatsApp-Einwilligung hinterlegt.");
    to = p.phoneMobile;
  }
  to = to?.trim() || null;
  if (!to) throw new InvoiceError(channel === "email" ? "Keine E-Mail-Adresse hinterlegt." : "Keine Mobilnummer hinterlegt.");
  if (channel === "email" ? !EMAIL_RE.test(to) : !validPhone(to)) throw new InvoiceError("Die hinterlegte Empfängeradresse ist ungültig.");
  if (!isAllowedPaymentUrl(inv.paymentLinkUrl, true)) throw new InvoiceError("Der gespeicherte Zahlungslink ist ungültig – bitte neu erzeugen.");
  const open = inv.totalCents - inv.paidCents;
  const body = `Zahlungslink für Rechnung ${inv.number} über ${money(open)} (${auth.organization.name}): ${inv.paymentLinkUrl}`;
  const subject = `Zahlungslink zu Rechnung ${inv.number}`;
  let externalId: string;
  let mock = false;
  try {
    const port = await adapterFor(org, PROVIDER[channel]);
    mock = port.isMock;
    externalId = (await port.send({ to, body, subject: channel === "email" ? subject : undefined })).externalId;
  } catch (e) {
    await logSync(org, PROVIDER[channel], { direction: "out", ok: false, message: describeError(e), entity: "invoice", entityId: inv.id });
    throw new InvoiceError("Versand fehlgeschlagen (Details im Synchronisationsprotokoll).");
  }
  await withOrg(org, (tx) =>
    tx.insert(messages).values({
      organizationId: org,
      patientId: p?.id ?? null,
      channel,
      direction: "outbound",
      toAddress: to,
      subject: channel === "email" ? subject : null,
      body,
      status: "answered",
      externalId,
      threadKey: to,
    }),
  );
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.payment_link_send", entity: "invoice", entityId: inv.id, meta: { channel, mock } });
  return { mock };
}

/**
 * Nur im Testmodus: simuliert die erfolgreiche Zahlung und läuft dabei durch denselben Code wie
 * ein echter SumUp-Webhook (processSumupEvent → getTransaction → recordProviderPayment).
 */
export async function simulateTestPayment(auth: AuthContext, invoiceId: string) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  const { port } = await sumupPort(org);
  if (!port.isMock) throw new InvoiceError("Testzahlungen sind nur im Testmodus möglich.");
  // Testbuchungen landen in payments (external_ref „sumup:mock_…“) – in Produktion nur mit ausdrücklicher Freigabe
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_TEST_PAYMENTS !== "true") {
    throw new InvoiceError("Testzahlungen sind in Produktion deaktiviert (ALLOW_TEST_PAYMENTS=true für eine Testpraxis).");
  }
  const { inv } = await loadOpenInvoice(org, invoiceId);
  let ref = inv.checkoutRef;
  if (!ref) {
    await createPaymentLink(auth, invoiceId);
    ref = (await withOrg(org, (tx) => tx.select({ r: invoices.checkoutRef }).from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)))))[0]?.r ?? null;
  }
  if (!ref) throw new InvoiceError("Kein Checkout vorhanden.");
  const [kind, ...rest] = ref.split(":");
  const objectId = rest.join(":");
  const ev: NormalizedWebhookEvent = {
    provider: "sumup",
    externalId: `simulated:${ref}`,
    type: kind === "reader" ? "solo.transaction.updated" : "CHECKOUT_STATUS_CHANGED",
    objectId,
    status: null,
    needsFetch: true,
    raw: { simulated: true },
  };
  const result = await processSumupEvent(org, ev, { port });
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.simulate_payment", entity: "invoice", entityId: inv.id, meta: { result } });
  return result;
}
