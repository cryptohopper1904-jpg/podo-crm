import "server-only";
import { and, asc, eq, gte, inArray, isNotNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { appointments, archiveCatchupAttempts, billingContacts, invoiceLines, invoices, messages, patients, treatmentRecords } from "@/db/schema";
import { MailNotConfiguredError, MailSendError } from "@/integrations/mail/mail";
import { describeError } from "@/integrations/test-connection";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso, berlinToUtc, dateDe, money } from "@/lib/format";
import { NOT_BILLING_KINDS, invoiceDocLabel } from "@/lib/invoice-labels";
import { invoicePdfFilename, renderInvoicePdf, type InvoicePdfData } from "@/lib/invoice-pdf";
import { dueImmediately, invoiceAsIssued, isReceiptLike, showsDueDate } from "@/lib/invoice-view";
import { ArchivePendingError, archivePdf, findInvoiceArchive, readArchivedPdf, withArchiveCleanup, type PendingFiles } from "./document-archive";
import { log } from "@/lib/log";
import { loadLogos } from "./practice-logos";
import { logSync } from "./integrations";
import { mailMessagingPort } from "./mail";
import { InvoiceError, loadInvoiceBundle, type InvoiceBundle } from "./invoices";
import { billingCheck, loadServiceSource } from "./appointment-billing";
import { recordPrescriptionId } from "./record-prescription-sql";
import { billableServices } from "@/lib/documented-services";
import { isPrivateOnly } from "@/lib/features";
import { IMPORTED_INVOICE_LOCKED } from "@/lib/invoice-labels";

/** Welche Fassung ausgeliefert wurde (Audit, Anzeige) */
export type InvoicePdfVariant = "archive" | "storno" | "reproduction";

/**
 * PDF einer Rechnung für einen Mandanten. Mit `patientId` (Patientenportal) wird zusätzlich geprüft,
 * dass die Rechnung genau dieser Person gehört. Entwürfe werden nie ausgeliefert.
 *
 * Ausgeliefert wird (Download, E-Mail-Anhang, Patientenportal):
 *  - das archivierte Original (byte-gleich wie beim Ausstellen, Prüfsumme geprüft) – Normalfall;
 *  - bei einer stornierten Rechnung der Neudruck wie ausgestellt (festgeschriebene Angaben, Anrechnungen, Zahlungen
 *    beim Ausstellen) mit Vermerk „STORNIERT durch Stornorechnung Nr. … vom …“ und ohne GiroCode
 *    (`original: true` liefert stattdessen das archivierte Original);
 *  - nur bei Altbelegen ohne Archiv (vor Einführung) eine Neuerzeugung, gekennzeichnet als „Reproduktion“ (Fußnote).
 * Belege ab Einführung des Archivs, deren Ablage gescheitert ist, werden zuerst nachgeholt (aus den festgeschriebenen
 * Angaben archiviert, dann das Archiv ausgeliefert). Scheitert auch das, wird abgelehnt (ArchivePendingError) –
 * es wird nie eine unarchivierte Fassung ausgehändigt.
 */
export async function invoicePdfForOrg(org: string, invoiceId: string, opts: { patientId?: string; original?: boolean; userId?: string | null } = {}) {
  if (!z.uuid().safeParse(invoiceId).success) return null;
  const bundle = await withOrg(org, (tx) => loadInvoiceBundle(tx, org, invoiceId));
  if (!bundle || bundle.invoice.status === "draft") return null;
  if (opts.patientId !== undefined && bundle.invoice.patientId !== opts.patientId) return null;
  const filename = invoicePdfFilename(bundle.invoice);
  let archived = !!bundle.archive;
  const cancelled = bundle.invoice.status === "cancelled" && bundle.invoice.kind !== "credit_note";
  // Beleg mit Momentaufnahme, aber ohne Archiv (Ablage beim Ausstellen gescheitert): jetzt nachholen
  if (!archived && bundle.fromSnapshot) {
    try {
      archived = await ensureInvoiceArchived(org, invoiceId, opts.userId ?? null);
    } catch (e) {
      log.error("invoice.archive_retry_failed", { error: e, invoiceId });
    }
  }
  if (archived && (!cancelled || opts.original)) {
    const row = await withOrg(org, (tx) => findInvoiceArchive(tx, org, invoiceId));
    if (!row) throw new InvoiceError("Archivierter Beleg nicht gefunden.");
    return { bytes: await readArchivedPdf(row), filename, bundle, variant: "archive" as InvoicePdfVariant };
  }
  // Beleg ab Einführung des Archivs ohne Archiv-PDF: nicht unarchiviert aushändigen (auch nicht als „Original“).
  // Ausnahme: Neudruck einer stornierten Rechnung mit Stornovermerk (ungültig gekennzeichnet, keine Zahlungsaufforderung).
  if (!archived && bundle.fromSnapshot && (!cancelled || opts.original)) throw new ArchivePendingError();
  const data = await invoicePdfData(bundle);
  const bytes = await renderInvoicePdf({
    ...data,
    cancellation: cancelled ? { number: bundle.cancelledBy?.number ?? null, issuedAt: bundle.cancelledBy?.issuedAt ?? null } : null,
    reproduction: archived ? null : { generatedAt: new Date(), fromSnapshot: bundle.fromSnapshot },
  });
  return { bytes, filename, bundle, variant: (cancelled ? "storno" : "reproduction") as InvoicePdfVariant };
}

/**
 * Belegdaten + Praxis-Angaben für das PDF: Logos, Website, Berufsbezeichnung, WhatsApp-Hinweis und
 * Buchungshinweis – wie beim Ausstellen festgehalten (Momentaufnahme; Altbelege: aktuelle Einstellungen).
 * Fehlt etwas, sieht der Beleg aus wie ohne. `tx`: in einer laufenden Transaktion (Archivierung beim Ausstellen).
 */
export async function invoicePdfData(bundle: InvoiceBundle, tx?: Tx): Promise<InvoicePdfData> {
  const o = bundle.organization;
  const logos = await loadLogos(o.id, tx);
  return {
    ...bundle,
    organization: { ...o, ...bundle.letter },
    logos,
    booking: bundle.booking,
  };
}

/**
 * Archiv eines ausgestellten Belegs nachholen (Ablage beim Ausstellen gescheitert). Nur für Belege mit Momentaufnahme
 * (ab Einführung des Beleg-Archivs) – Altbelege bleiben „Reproduktion“. Idempotent, gegen gleichzeitiges Nachholen
 * per Advisory-Lock gesperrt. true = danach archiviert.
 */
export async function ensureInvoiceArchived(org: string, invoiceId: string, userId: string | null = null): Promise<boolean> {
  return withArchiveCleanup(org, (pending) =>
    withOrg(org, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`beleg-archiv:${invoiceId}`}, 0))`);
      const [inv] = await tx
        .select({ status: invoices.status, number: invoices.number, snapshot: invoices.issuedSnapshot })
        .from(invoices)
        .where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
      if (!inv || inv.status === "draft" || !inv.number || !inv.snapshot) return false;
      // Nachhol-Versuche (Cron-Backoff) entfernen – egal, welcher Weg archiviert hat
      const clearAttempt = () =>
        tx
          .delete(archiveCatchupAttempts)
          .where(and(eq(archiveCatchupAttempts.organizationId, org), eq(archiveCatchupAttempts.targetKind, "invoice"), eq(archiveCatchupAttempts.targetId, invoiceId)));
      if (await findInvoiceArchive(tx, org, invoiceId)) {
        await clearAttempt();
        return true;
      }
      const row = await archiveInvoicePdf(tx, org, invoiceId, userId, pending);
      // erfolgreiches Nachholen protokollieren (GoBD: Nachvollziehbarkeit, wann das Archiv-PDF entstand) – in derselben
      // Transaktion: kein Archiv-PDF ohne Protokolleintrag
      await audit({ organizationId: org, userId, action: "invoice.archive_catchup", entity: "invoice", entityId: invoiceId, meta: { number: inv.number, sha256: row.sha256 } }, tx);
      await clearAttempt();
      return true;
    }),
  );
}

/**
 * Beleg-Archiv: PDF des eben ausgestellten Belegs (im Stand der Ausstellung, inkl. TSE-Angaben der Zahlungen beim
 * Ausstellen) erzeugen und verschlüsselt archivieren – in der Transaktion des Ausstellens (createInvoice,
 * createDeposit, cancelInvoice).
 */
export async function archiveInvoicePdf(tx: Tx, org: string, invoiceId: string, userId: string | null, pending: PendingFiles) {
  const bundle = await loadInvoiceBundle(tx, org, invoiceId);
  if (!bundle || !bundle.invoice.number || !bundle.invoice.issuedAt) throw new InvoiceError("Beleg zum Archivieren nicht gefunden.");
  const data = await invoicePdfData(bundle, tx);
  // Nachholen für eine inzwischen stornierte Rechnung: das Original zeigt den Stand der Ausstellung (nicht „storniert“)
  if (data.invoice.status === "cancelled" && data.invoice.kind !== "credit_note") data.invoice = { ...data.invoice, status: "issued" };
  // Erzeugungszeitpunkt: beim Nachholen (> 10 min nach dem Ausstellen) dezenter Vermerk auf dem PDF
  const bytes = await renderInvoicePdf({ ...data, generatedAt: new Date() });
  return archivePdf(
    tx,
    org,
    { kind: "invoice", invoiceId, bytes, filename: invoicePdfFilename(bundle.invoice), userId },
    pending,
  );
}

export function pdfResponseHeaders(filename: string, disposition: "inline" | "attachment" = "inline") {
  return {
    "Content-Type": "application/pdf",
    "Content-Disposition": `${disposition}; filename="${filename}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
}

/**
 * Text der Begleit-E-Mail – nur Belegdaten, keine Leistungen/Diagnosen. Das PDF zeigt den Stand bei Ausstellung;
 * der Begleittext nennt den aktuellen Stand (spätere Zahlungen aus `payments`).
 */
export function invoiceEmailText(b: Pick<InvoiceBundle, "invoice" | "organization"> & { payments?: InvoiceBundle["payments"]; recipientName?: string | null; cancels?: InvoiceBundle["cancels"] }) {
  const inv = b.invoice;
  const o = b.organization;
  // Storno einer Zuzahlungsquittung: „Storno Zuzahlungsquittung“, nicht „Stornorechnung“ (Paket-B-Nachzug)
  const label = invoiceDocLabel(inv.kind, b.cancels?.kind);
  const open = inv.totalCents - inv.paidCents;
  const lines = [
    "Guten Tag,",
    "",
    `anbei erhalten Sie Ihre ${label} ${inv.number} vom ${dateDe(inv.issuedAt)} über ${money(inv.totalCents)} als PDF.`,
  ];
  const paidLater = invoiceAsIssued(inv, b.payments ?? []).laterPayments.reduce((s, p) => s + p.amountCents, 0);
  if (showsDueDate(inv) && open > 0) {
    const when = dueImmediately(inv) ? "sofort" : `bis zum ${dateDe(inv.dueAt)}`;
    if (paidLater > 0) {
      lines.push(
        `Bereits eingegangen: ${money(inv.paidCents)}. Bitte nur den Restbetrag von ${money(open)} ${when} unter Angabe der Rechnungsnummer überweisen – Betrag und GiroCode im PDF entsprechen dem Stand bei Ausstellung.`,
      );
    } else lines.push(`Bitte überweisen Sie den offenen Betrag von ${money(open)} ${when} unter Angabe der Rechnungsnummer.`);
    if (inv.paymentLinkUrl) lines.push(`Alternativ können Sie bequem online bezahlen: ${inv.paymentLinkUrl}`);
  } else if (inv.status === "paid" && !isReceiptLike(inv.kind) && inv.kind !== "credit_note" && inv.totalCents > 0) {
    // Beleg bleibt wie ausgestellt (ggf. mit Zahlungsaufforderung) – der aktuelle Stand steht im Begleittext
    lines.push("Der Rechnungsbetrag ist bereits vollständig bei uns eingegangen – vielen Dank. Sie müssen nichts mehr überweisen.");
  }
  lines.push("", "Bei Fragen erreichen Sie uns gern" + (o.phone ? ` unter ${o.phone}` : "") + ".", "", "Mit freundlichen Grüßen", o.legalName ?? o.name);
  return { subject: `${label} ${inv.number} – ${o.name}`, body: lines.join("\n") };
}

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** Rechnung per E-Mail (MessagingPort email_imap) mit PDF-Anhang an den Rechnungsempfänger bzw. die Person senden. */
export async function sendInvoiceEmail(auth: AuthContext, invoiceId: string) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  // Herkunft VOR der PDF-Erzeugung prüfen (Code-Review Runde 3): für Altbestand kein PDF rendern/archivieren
  if (z.uuid().safeParse(invoiceId).success) {
    const [src] = await withOrg(org, (tx) =>
      tx.select({ source: invoices.source }).from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId))),
    );
    if (src && src.source !== "crm") throw new InvoiceError(IMPORTED_INVOICE_LOCKED);
  }
  const pdf = await invoicePdfForOrg(org, invoiceId, { userId: auth.user.id });
  if (!pdf) throw new InvoiceError("Rechnung nicht gefunden oder nicht ausgestellt.");
  const { bundle } = pdf;
  // Altbestand aus dem Import wurde in der bisherigen Software ausgestellt und verschickt (Buchhaltung P1)
  if (bundle.invoice.source !== "crm") throw new InvoiceError(IMPORTED_INVOICE_LOCKED);
  const to = (bundle.billingContact?.email || bundle.patient?.email || "").trim();
  if (!to) throw new InvoiceError("Keine E-Mail-Adresse beim Rechnungsempfänger bzw. in der Patientenakte hinterlegt.");
  if (!EMAIL_RE.test(to)) throw new InvoiceError("Die hinterlegte E-Mail-Adresse ist ungültig.");
  const { subject, body } = invoiceEmailText(bundle);

  let externalId: string;
  let mock = false;
  try {
    // MailPort (SMTP der Praxis / Plattform-SMTP / Testmodus) – Drosselung und Fehler-Audit in ./mail
    const port = await mailMessagingPort(org, { purpose: "invoice", userId: auth.user.id, entity: "invoice", entityId: invoiceId });
    mock = port.isMock;
    externalId = (await port.send({ to, subject, body, attachments: [{ filename: pdf.filename, contentType: "application/pdf", data: pdf.bytes }] })).externalId;
  } catch (e) {
    await logSync(org, "email_imap", { direction: "out", ok: false, message: `Rechnung ${bundle.invoice.number}: ${describeError(e)}`, entity: "invoice", entityId: invoiceId });
    // sichere Meldung (ohne Zugangsdaten) direkt anzeigen
    throw new InvoiceError(`E-Mail-Versand fehlgeschlagen: ${e instanceof MailSendError || e instanceof MailNotConfiguredError ? e.message : "Details im Synchronisationsprotokoll."}`);
  }
  await withOrg(org, async (tx) => {
    // sent_at/sent_to sind nicht durch den GoBD-Trigger gesperrt
    await tx.update(invoices).set({ sentAt: new Date(), sentTo: to }).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId)));
    await tx.insert(messages).values({
      organizationId: org,
      patientId: bundle.invoice.patientId,
      channel: "email",
      direction: "outbound",
      toAddress: to,
      subject,
      body: `${body}\n\n[Anhang: ${pdf.filename}]`,
      status: "answered",
      externalId,
      threadKey: to,
    });
  });
  await logSync(org, "email_imap", { direction: "out", ok: true, message: `Rechnung ${bundle.invoice.number}: ${mock ? "Testmodus – nicht wirklich versendet" : "versendet"}`, entity: "invoice", entityId: invoiceId });
  await audit({ organizationId: org, userId: auth.user.id, action: "invoice.send_email", entity: "invoice", entityId: invoiceId, meta: { mock } });
  return { to, mock };
}

// ───────────── Sammelrechnung Pflegeheim ─────────────

export type CollectiveSuggestionLine = { treatmentRecordId: string; serviceId: string | null; description: string; quantity: number; unitPriceCents: number | null; vatRate: number };

function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { from: berlinToUtc(`${month}-01`, "00:00"), to: berlinToUtc(next, "00:00") };
}

/** date-Spalte (YYYY-MM-DD) oder Zeitpunkt → Kalendertag in Berlin */
const isoDay = (d: string | Date) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : berlinDateIso(new Date(d)));

/** Kennung einer Vorschlagszeile: „Nachname, Vorname, TT.MM.JJJJ“ – dient auch der Doppelt-Erkennung. */
export const collectiveLineKey = (p: { lastName: string; firstName: string | null }, day: Date) =>
  `${[p.lastName, p.firstName].filter(Boolean).join(", ")}, ${dateDe(day)}`;

/**
 * Vorschlag für eine Sammelrechnung an ein Pflegeheim: je Behandlung (Doku-Eintrag) der Bewohner:innen
 * (patients.care_home_id = Pflegeheim) im gewählten Monat die dokumentierten Leistungen (Katalogpreis), ohne erkannte Leistung
 * in der Doku die des verknüpften Termins, sonst Freitext ohne Preis. Behandlungen auf Verordnung: nur private
 * Zusatzleistungen – den Rest bezahlt die Krankenkasse.
 *
 * „Noch nicht abgerechnet“: übersprungen wird ein Eintrag, wenn
 *  - eine nicht stornierte Rechnung bereits eine Position mit diesem Doku-Eintrag oder seinem Termin hat, oder
 *  - (Altbestand ohne Bezug) für die Person am selben Tag bereits eine eigene Rechnung ausgestellt wurde.
 * createInvoice prüft die Doppelabrechnung zusätzlich verbindlich.
 * Aus der Doku werden nur Datum, Termin, Verordnungsbezug und Katalogleistungen gelesen, keine medizinischen Inhalte.
 */
export async function collectiveSuggestion(auth: AuthContext, billingContactId: string, month: string) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(billingContactId).success) return null;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) month = berlinDateIso().slice(0, 7);
  const { from, to } = monthRange(month);
  const result = await withOrg(org, async (tx) => {
    const [contact] = await tx.select().from(billingContacts).where(and(eq(billingContacts.organizationId, org), eq(billingContacts.id, billingContactId)));
    if (!contact) return null;
    const residents = await tx
      .select({ id: patients.id, firstName: patients.firstName, lastName: patients.lastName })
      .from(patients)
      .where(and(eq(patients.organizationId, org), eq(patients.careHomeId, billingContactId)));
    if (!residents.length) return { contact, lines: [] as CollectiveSuggestionLine[], skipped: 0, insured: 0, check: { fromAppointment: 0, otherText: 0 }, records: 0 };
    const byId = new Map(residents.map((r) => [r.id, r]));
    const recs = await tx
      .select({ id: treatmentRecords.id, patientId: treatmentRecords.patientId, treatedAt: treatmentRecords.treatedAt, appointmentId: treatmentRecords.appointmentId, prescriptionId: recordPrescriptionId, servicesText: treatmentRecords.servicesText })
      .from(treatmentRecords)
      .where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.patientId, [...byId.keys()]), gte(treatmentRecords.treatedAt, from), lt(treatmentRecords.treatedAt, to)))
      .orderBy(asc(treatmentRecords.treatedAt));
    const apptIds = [...new Set(recs.map((r) => r.appointmentId).filter((x): x is string => !!x))];
    const src = await loadServiceSource(tx, org, apptIds);
    const privateOnly = isPrivateOnly(auth.organization);
    // Verordnung kann auch nur am Termin vermerkt sein
    const apptPrescription = new Set(
      apptIds.length
        ? (await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.organizationId, org), inArray(appointments.id, apptIds), isNotNull(appointments.prescriptionId)))).map((a) => a.id)
        : [],
    );
    // bereits abgerechnet? → exakt über invoice_lines.treatment_record_id (nicht stornierte Rechnungen)
    const recIds = recs.map((r) => r.id);
    // … oder über den verknüpften Termin (Quittung vor der Doku, Behandlung evtl. an einem anderen Tag)
    const billedRows = recIds.length
      ? await tx
          .select({ recordId: invoiceLines.treatmentRecordId, appointmentId: invoiceLines.appointmentId })
          .from(invoiceLines)
          .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
          .where(and(eq(invoiceLines.organizationId, org), or(inArray(invoiceLines.treatmentRecordId, recIds), ...(apptIds.length ? [inArray(invoiceLines.appointmentId, apptIds)] : [])), notInArray(invoices.status, ["cancelled", "draft"]), ne(invoices.kind, "deposit")))
      : [];
    const billed = new Set(billedRows.map((b) => b.recordId));
    const billedAppts = new Set(billedRows.map((b) => b.appointmentId).filter(Boolean));
    // Zusatz-Heuristik für Altbestand ohne Behandlungsbezug: eigene Rechnung der Person am Behandlungstag
    const own = await tx
      .select({ patientId: invoices.patientId, issuedAt: invoices.issuedAt })
      .from(invoices)
      .where(and(eq(invoices.organizationId, org), inArray(invoices.patientId, [...byId.keys()]), notInArray(invoices.status, ["cancelled", "draft"]), notInArray(invoices.kind, [...NOT_BILLING_KINDS])));
    const ownKeys = new Set(own.filter((o) => o.issuedAt).map((o) => `${o.patientId}|${isoDay(o.issuedAt!)}`));

    const lines: CollectiveSuggestionLine[] = [];
    let skipped = 0;
    /** Behandlungen auf Verordnung ohne private Zusatzleistung (bezahlt die Krankenkasse) */
    let insured = 0;
    const proposed: { appointmentId: string | null; documentedText: string | null; prescription: boolean }[] = [];
    for (const r of recs) {
      const p = byId.get(r.patientId)!;
      if (billed.has(r.id) || (r.appointmentId && billedAppts.has(r.appointmentId)) || ownKeys.has(`${r.patientId}|${berlinDateIso(r.treatedAt)}`)) {
        skipped++;
        continue;
      }
      const key = collectiveLineKey(p, r.treatedAt);
      const item = {
        appointmentId: r.appointmentId,
        documentedText: r.servicesText,
        prescription: !privateOnly && !!(r.prescriptionId || (r.appointmentId && apptPrescription.has(r.appointmentId))),
      };
      const { services: svc } = billableServices({ documentedText: item.documentedText, booked: src.booked.get(r.appointmentId ?? "") ?? [], catalog: src.catalog, prescription: item.prescription });
      if (item.prescription && !svc.length) {
        insured++;
        continue;
      }
      proposed.push(item);
      if (svc.length) {
        for (const x of svc) lines.push({ treatmentRecordId: r.id, serviceId: x.serviceId, description: `${key}: ${x.name}`, quantity: Number(x.quantity) || 1, unitPriceCents: x.priceCents, vatRate: x.vatRate });
      } else {
        lines.push({ treatmentRecordId: r.id, serviceId: null, description: `${key}: Behandlung`, quantity: 1, unitPriceCents: null, vatRate: 0 });
      }
    }
    return { contact, lines, skipped, insured, check: billingCheck(proposed, src), records: recs.length };
  });
  if (result) await audit({ organizationId: org, userId: auth.user.id, action: "invoice.collective_suggest", entity: "billing_contact", entityId: billingContactId, meta: { month, lines: result.lines.length, skipped: result.skipped } });
  return result ? { ...result, month, contact: { id: result.contact.id, name: result.contact.name, kind: result.contact.kind } } : null;
}

export async function careHomes(auth: AuthContext) {
  assertCan(auth, "invoices.read");
  const org = auth.organization.id;
  return withOrg(org, (tx) =>
    tx
      .select({ id: billingContacts.id, name: billingContacts.name })
      .from(billingContacts)
      .where(and(eq(billingContacts.organizationId, org), eq(billingContacts.kind, "care_home")))
      .orderBy(asc(billingContacts.name)),
  );
}
