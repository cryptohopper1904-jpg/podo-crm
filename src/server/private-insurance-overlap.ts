import "server-only";
import { and, asc, eq, gte, inArray, isNull, lt, ne, notInArray, or, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { appointments, invoiceLines, invoices, patients, prescriptions, treatmentRecords } from "@/db/schema";
import { recordOnPrescription } from "@/server/record-prescription-sql";
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinToUtc, dateDe, fullName } from "@/lib/format";
import { INVOICE_KIND_LABEL } from "@/lib/invoice-labels";
import { privateAckKey } from "@/lib/private-ack";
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
  /** Person und Leistungstag bzw. -zeitraum freier Behandlungspositionen (ohne Doku-/Terminbezug) */
  free: { patientId: string; from: string; to: string } | null,
): Promise<InsuranceTreatment[]> {
  const hits = units.own.filter(onPrescription).concat(units.others.filter((v) => onPrescription(v) && units.own.some((u) => !u.prescriptionId && unclearPair(u, v))));
  if (free) {
    const from = berlinToUtc(free.from, "00:00");
    const to = berlinToUtc(addDaysIso(free.to, 1), "00:00");
    const recs = await tx
      .select({ id: treatmentRecords.id })
      .from(treatmentRecords)
      .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.patientId, free.patientId), gte(treatmentRecords.treatedAt, from), lt(treatmentRecords.treatedAt, to)));
    const appts = await tx
      .select({ id: appointments.id })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.patientId, free.patientId), gte(appointments.startsAt, from), lt(appointments.startsAt, to)));
    const day = await loadDayUnits(tx, org, { recordIds: recs.map((r) => r.id), appointmentIds: appts.map((a) => a.id) });
    hits.push(...day.own.filter((u) => u.day >= free.from && u.day <= free.to && onPrescription(u)));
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

export type PrivateDocument = { /** „Verordnung:Beleg“ */ key: string; prescriptionId: string; /** Verordnung mit Person, für die Bestätigung im Abrechnungslauf */ prescription: string; id: string; number: string | null; label: string; day: string };

/**
 * Gültige private Belege zu den Behandlungen dieser Verordnungen (bzw. freie Behandlungspositionen am selben Tag oder im
 * Leistungszeitraum) – je Verordnung und Beleg ein Eintrag, weil eine Sammelrechnung mehrere Verordnungen betreffen kann.
 */
export async function privateDocumentsFor(tx: Tx, org: string, prescriptionIds: string[], /** nachträgliche Zuordnung: nur Belege zu dieser Behandlung, dabei auch freie Positionen mit 19 % und Belege ohne Leistungstag */ onlyRecordId?: string): Promise<PrivateDocument[]> {
  const recs = prescriptionIds.length
    ? await tx.select({ id: treatmentRecords.id }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), recordOnPrescription(prescriptionIds), onlyRecordId ? eq(treatmentRecords.id, onlyRecordId) : undefined))
    : [];
  if (!recs.length) return [];
  const { own, others } = await loadDayUnits(tx, org, { recordIds: recs.map((r) => r.id), appointmentIds: [] });
  const units = own.concat(others.filter((v) => !v.prescriptionId && own.some((u) => unclearPair(u, v))));
  const recIds = units.map((u) => u.recordId).filter((x): x is string => !!x);
  const apptIds = units.map((u) => u.appointmentId).filter((x): x is string => !!x);
  const refs: SQL[] = [];
  if (recIds.length) refs.push(inArray(invoiceLines.treatmentRecordId, recIds));
  if (apptIds.length) refs.push(inArray(invoiceLines.appointmentId, apptIds));
  // freie Position: Heilbehandlung (0 % – beim Zuordnen auch 19 %, kein Produkt) auf einem Beleg der Person
  refs.push(
    and(isNull(invoiceLines.treatmentRecordId), isNull(invoiceLines.appointmentId), eq(invoiceLines.lineKind, "service"), onlyRecordId ? undefined : eq(invoiceLines.vatRate, 0), ne(invoices.kind, "deposit"), inArray(invoices.patientId, [...new Set(own.map((u) => u.patientId))]))!,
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
  if (!rows.length) return [];
  const vos = new Map(
    (
      await tx
        .select({ id: prescriptions.id, issuedAt: prescriptions.issuedAt, firstName: patients.firstName, lastName: patients.lastName })
        .from(prescriptions)
        .innerJoin(patients, eq(patients.id, prescriptions.patientId))
        .where(and(eq(prescriptions.organizationId, org), inArray(prescriptions.id, prescriptionIds)))
    ).map((v) => [v.id, `${fullName(v)}, Verordnung vom ${dateDe(v.issuedAt)}`]),
  );
  const out = new Map<string, PrivateDocument>();
  for (const r of rows) {
    let hits: DayUnit[];
    if (r.recordId || r.appointmentId) {
      const unit = units.find((u) => (r.recordId && u.recordId === r.recordId) || (r.appointmentId && u.appointmentId === r.appointmentId));
      // Doku/Termin ohne Verordnung: alle Verordnungsbehandlungen desselben Tages, von denen sie nicht sicher zu trennen ist
      hits = !unit ? [] : own.includes(unit) ? [unit] : own.filter((u) => unclearPair(u, unit));
    } else {
      const from = r.fixed && r.serviceDate ? r.serviceDate : r.issuedAt;
      const to = r.fixed && r.serviceDate ? (r.serviceDateTo ?? r.serviceDate) : r.issuedAt;
      // Zuordnen: Ein leerer Leistungstag wird beim Ausstellen zum Belegdatum – der Beleg kann jede frühere Behandlung meinen
      const undated = !!onlyRecordId && from === to && from === r.issuedAt;
      hits = from && to ? own.filter((u) => u.patientId === r.patientId && (undated || u.day >= from) && u.day <= to).sort((a, b) => a.day.localeCompare(b.day)) : [];
    }
    for (const u of hits) {
      const prescriptionId = u.prescriptionId;
      if (!prescriptionId || !vos.has(prescriptionId)) continue;
      const key = privateAckKey(prescriptionId, r.id);
      if (!out.has(key)) out.set(key, { key, prescriptionId, prescription: vos.get(prescriptionId)!, id: r.id, number: r.number, label: INVOICE_KIND_LABEL[r.kind] ?? "Beleg", day: u.day });
    }
  }
  return [...out.values()];
}

/** Ohne Recht, Rechnungen zu lesen (Azubis): kein Beleg, keine Nummer, kein Tag – bestätigen müssen Berechtigte */
export const PRIVATE_DOCUMENTS_NEUTRAL =
  "Noch nicht abrechnungsreif: Vor der Abrechnung mit der Krankenkasse ist noch etwas zu prüfen. Bitte eine Person mit Zugriff auf Rechnungen „abrechnungsreif“ setzen lassen.";

export const PRIVATE_DOCUMENTS_NEUTRAL_LINK =
  "Die Behandlung lässt sich noch nicht zuordnen: Vorher ist bei der Abrechnung etwas zu prüfen. Bitte eine Person mit Zugriff auf Rechnungen zuordnen lassen.";

export function privateDocumentsQuestion(docs: PrivateDocument[]): string {
  const list = docs.slice(0, 5).map((d) => `${d.label} ${d.number ?? ""} (Behandlung vom ${dateDe(d.day)})`).join(", ");
  const n = new Set(docs.map((d) => d.id)).size;
  return `Es gibt schon ${n === 1 ? "einen privaten Beleg" : `${n} private Belege`} zu Behandlungstagen, die über die Krankenkasse abgerechnet werden sollen: ${list}${docs.length > 5 ? " …" : ""}. Wurde dieselbe Behandlung privat bezahlt, bitte zuerst den Beleg stornieren und das Geld zurückzahlen. Zusätzliche private Leistungen sind in Ordnung – dann unten bestätigen.`;
}
