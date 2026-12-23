import "server-only";
import { and, asc, eq, gte, inArray, isNull, lt, ne, notInArray, or, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { appointments, invoiceLines, invoices, prescriptions, treatmentRecords } from "@/db/schema";
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinToUtc, dateDe } from "@/lib/format";
import { INVOICE_KIND_LABEL } from "@/lib/invoice-labels";
import { loadDayUnits, unclearPair, type DayUnit } from "./same-day-billing";

/**
 * Privat gegen Kasse: Dieselbe Behandlung darf nicht privat UND über die Verordnung abgerechnet werden. Zusätzliche
 * private Leistungen am selben Tag sind zulässig, deshalb in beide Richtungen eine Rückfrage statt einer Sperre:
 *  - privater Beleg (createInvoice) zu einer Behandlung, die über eine Verordnung läuft
 *  - „abrechnungsreif“/Abrechnungslauf (src/server/prescriptions.ts), wenn es dazu schon einen privaten Beleg gibt
 * Zugeordnet wird über Doku/Termin; ohne Bezug (freie Position, Doku „ohne Termin“) über Person und Leistungstag.
 */
export type InsuranceTreatment = { prescriptionId: string; patientId: string; issuedAt: string; day: string };

/** Läuft die Leistung über eine Verordnung? Ohne Doku nur, solange der Termin nicht abgesagt/versäumt ist. */
const onPrescription = (u: DayUnit) => !!u.prescriptionId && u.openStatus !== "cancelled" && u.openStatus !== "no_show";

/** Verordnungen, über die die Leistungen eines privaten Belegs schon laufen (je Verordnung ein Eintrag) */
export async function insuranceTreatmentsFor(
  tx: Tx,
  org: string,
  units: { own: DayUnit[]; others: DayUnit[] },
  /** Person und Leistungstag freier Behandlungspositionen (ohne Doku-/Terminbezug) */
  free: { patientId: string; day: string } | null,
): Promise<InsuranceTreatment[]> {
  const hits = units.own.filter(onPrescription).concat(units.others.filter((v) => onPrescription(v) && units.own.some((u) => !u.prescriptionId && unclearPair(u, v))));
  if (free) {
    const from = berlinToUtc(free.day, "00:00");
    const to = berlinToUtc(addDaysIso(free.day, 1), "00:00");
    const recs = await tx
      .select({ id: treatmentRecords.id })
      .from(treatmentRecords)
      .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.patientId, free.patientId), gte(treatmentRecords.treatedAt, from), lt(treatmentRecords.treatedAt, to)));
    const appts = await tx
      .select({ id: appointments.id })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.patientId, free.patientId), gte(appointments.startsAt, from), lt(appointments.startsAt, to)));
    const day = await loadDayUnits(tx, org, { recordIds: recs.map((r) => r.id), appointmentIds: appts.map((a) => a.id) });
    hits.push(...day.own.filter((u) => u.day === free.day && onPrescription(u)));
  }
  if (!hits.length) return [];
  const vos = await tx
    .select({ id: prescriptions.id, patientId: prescriptions.patientId, issuedAt: prescriptions.issuedAt, status: prescriptions.status })
    .from(prescriptions)
    .where(and(eq(prescriptions.organizationId, org), inArray(prescriptions.id, [...new Set(hits.map((u) => u.prescriptionId!))]), ne(prescriptions.status, "cancelled")))
    .orderBy(asc(prescriptions.issuedAt), asc(prescriptions.id));
  return vos.flatMap((v) => {
    // abgelaufene Verordnung: nur schon dokumentierte Behandlungen laufen noch über sie, neue Termine werden privat bezahlt
    const days = hits.filter((u) => u.prescriptionId === v.id && (v.status !== "expired" || u.openStatus === null)).map((u) => u.day).sort();
    return days.length ? [{ prescriptionId: v.id, patientId: v.patientId, issuedAt: v.issuedAt, day: days[0] }] : [];
  });
}

export function insuranceQuestion(list: InsuranceTreatment[]): string {
  const what =
    list.length === 1
      ? `Die Behandlung vom ${dateDe(list[0].day)} läuft über die Verordnung vom ${dateDe(list[0].issuedAt)} – die Krankenkasse bezahlt sie.`
      : `${list.length} Behandlungen laufen über Verordnungen (${list.slice(0, 5).map((c) => `Behandlung ${dateDe(c.day)}, Verordnung vom ${dateDe(c.issuedAt)}`).join("; ")}${list.length > 5 ? " …" : ""}) – die Krankenkasse bezahlt sie.`;
  return `${what} Privat abgerechnet werden dürfen nur zusätzliche Leistungen, die nicht auf der Verordnung stehen. Ist das hier eine zusätzliche Leistung?`;
}

export type PrivateDocument = { id: string; number: string | null; label: string; day: string };

/** Gültige private Belege zu den Behandlungen dieser Verordnungen (bzw. freie Behandlungspositionen am selben Tag) */
export async function privateDocumentsFor(tx: Tx, org: string, prescriptionIds: string[]): Promise<PrivateDocument[]> {
  const recs = prescriptionIds.length
    ? await tx.select({ id: treatmentRecords.id }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.prescriptionId, prescriptionIds)))
    : [];
  if (!recs.length) return [];
  const { own, others } = await loadDayUnits(tx, org, { recordIds: recs.map((r) => r.id), appointmentIds: [] });
  const units = own.concat(others.filter((v) => !v.prescriptionId && own.some((u) => unclearPair(u, v))));
  const recIds = units.map((u) => u.recordId).filter((x): x is string => !!x);
  const apptIds = units.map((u) => u.appointmentId).filter((x): x is string => !!x);
  const refs: SQL[] = [];
  if (recIds.length) refs.push(inArray(invoiceLines.treatmentRecordId, recIds));
  if (apptIds.length) refs.push(inArray(invoiceLines.appointmentId, apptIds));
  // freie Position: Heilbehandlung (0 %, kein Produkt) auf einem Beleg der Person mit genau einem Leistungstag
  refs.push(
    and(isNull(invoiceLines.treatmentRecordId), isNull(invoiceLines.appointmentId), eq(invoiceLines.lineKind, "service"), eq(invoiceLines.vatRate, 0), ne(invoices.kind, "deposit"), inArray(invoices.patientId, [...new Set(own.map((u) => u.patientId))]))!,
  );
  const rows = await tx
    .select({
      id: invoices.id,
      number: invoices.number,
      kind: invoices.kind,
      patientId: invoices.patientId,
      issuedAt: invoices.issuedAt,
      serviceDate: invoices.serviceDate,
      serviceDateTo: invoices.serviceDateTo,
      fixed: invoices.serviceDateFixed,
      recordId: invoiceLines.treatmentRecordId,
      appointmentId: invoiceLines.appointmentId,
    })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        eq(invoiceLines.organizationId, org),
        eq(invoices.organizationId, org),
        or(...refs),
        inArray(invoices.kind, ["invoice", "receipt", "collective", "deposit"]),
        notInArray(invoices.status, ["cancelled", "draft"]),
        // Anzahlungen nur, solange sie offen sind – angerechnete stehen auf der Rechnung
        or(ne(invoices.kind, "deposit"), and(eq(invoices.status, "paid"), isNull(invoices.collectiveInvoiceId))),
      ),
    )
    .orderBy(asc(invoices.issuedAt), asc(invoices.number));
  const out = new Map<string, PrivateDocument>();
  for (const r of rows) {
    let day: string | null = null;
    if (r.recordId || r.appointmentId) day = units.find((u) => (r.recordId && u.recordId === r.recordId) || (r.appointmentId && u.appointmentId === r.appointmentId))?.day ?? null;
    else {
      const single = r.fixed && r.serviceDate ? (r.serviceDateTo && r.serviceDateTo !== r.serviceDate ? null : r.serviceDate) : r.issuedAt;
      day = single && own.some((u) => u.patientId === r.patientId && u.day === single) ? single : null;
    }
    if (day && !out.has(r.id)) out.set(r.id, { id: r.id, number: r.number, label: INVOICE_KIND_LABEL[r.kind] ?? "Beleg", day });
  }
  return [...out.values()];
}

export function privateDocumentsQuestion(docs: PrivateDocument[]): string {
  const list = docs.slice(0, 5).map((d) => `${d.label} ${d.number ?? ""} (Behandlung vom ${dateDe(d.day)})`).join(", ");
  return `Es gibt schon ${docs.length === 1 ? "einen privaten Beleg" : `${docs.length} private Belege`} zu Behandlungstagen, die über die Krankenkasse abgerechnet werden sollen: ${list}${docs.length > 5 ? " …" : ""}. Wurde dieselbe Behandlung privat bezahlt, bitte zuerst den Beleg stornieren und das Geld zurückzahlen. Zusätzliche private Leistungen sind in Ordnung – dann unten bestätigen.`;
}
