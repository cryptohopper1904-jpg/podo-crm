import "server-only";
import { and, asc, eq, gte, inArray, isNull, lt, ne, notInArray, or, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { appointments, invoiceLines, invoices, treatmentRecords } from "@/db/schema";
import { recordPrescriptionId } from "@/server/record-prescription-sql";
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinDateIso, berlinToUtc } from "@/lib/format";

/**
 * Weicher Doppel-Schutz über den Leistungstag (ergänzt assertNotInvoiced in src/server/invoices.ts, das Belege nur über
 * Doku- oder Termin-ID findet): Wurde eine Doku ausdrücklich „ohne Termin“ gespeichert, obwohl die Person an diesem Tag
 * einen Termin hatte, wären beide einzeln abrechenbar. Gibt es für dieselbe Person am selben Leistungstag schon einen
 * gültigen Beleg zu einer anderen Doku bzw. einem anderen Termin, fragt createInvoice nach (DuplicateInvoiceError).
 *
 * Keine Rückfrage, wenn beide Seiten eindeutig verschiedene Termine an diesem Tag sind. Leistungstag = Behandlungstag
 * der Doku, ohne Doku der Tag des Termins. Nur Datum und Bezüge werden gelesen, keine medizinischen Inhalte.
 */
export type DayUnit = {
  patientId: string;
  day: string;
  recordId: string | null;
  appointmentId: string | null;
  /** Verordnung der Doku; ohne Doku die des Termins */
  prescriptionId: string | null;
  /** Status des Termins, solange keine Doku vorliegt (null = dokumentiert) */
  openStatus: string | null;
  /** eigener Termin am Leistungstag */
  clear: boolean;
  own: boolean;
};

/** Kennung einer Leistung: Doku, ohne Doku der Termin */
export const unitId = (u: DayUnit) => u.recordId ?? u.appointmentId!;
/** Lassen sich zwei Leistungen desselben Tages nicht sicher unterscheiden? (nicht beide mit eigenem Termin an dem Tag) */
export const unclearPair = (a: DayUnit, b: DayUnit) => a.patientId === b.patientId && a.day === b.day && !(a.clear && b.clear);

export type SameDayDocument = { id: string; number: string | null; kind: string; day: string };

/** Leistungen zu den angegebenen Dokus/Terminen (`own`) und alle weiteren derselben Personen an denselben Tagen (`others`) */
export async function loadDayUnits(tx: Tx, org: string, input: { recordIds: string[]; appointmentIds: string[] }): Promise<{ own: DayUnit[]; others: DayUnit[] }> {
  const recCols = { id: treatmentRecords.id, patientId: treatmentRecords.patientId, treatedAt: treatmentRecords.treatedAt, appointmentId: treatmentRecords.appointmentId, prescriptionId: recordPrescriptionId };
  const recsWhere = (cond: SQL | undefined) => tx.select(recCols).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), cond));
  const apptsWhere = (cond: SQL | undefined) =>
    tx.select({ id: appointments.id, patientId: appointments.patientId, startsAt: appointments.startsAt, prescriptionId: appointments.prescriptionId, status: appointments.status }).from(appointments).where(and(eq(appointments.organizationId, org), cond));
  type Rec = Awaited<ReturnType<typeof recsWhere>>[number];
  type Appt = Awaited<ReturnType<typeof apptsWhere>>[number];
  const recs = new Map<string, Rec>();
  const appts = new Map<string, Appt>();
  const addRecs = (list: Rec[]) => list.forEach((r) => recs.set(r.id, r));
  const addAppts = (list: Appt[]) => list.forEach((a) => appts.set(a.id, a));
  /** Doku zu bekannten Terminen und Termine zu bekannten Dokus nachladen */
  const complete = async () => {
    if (appts.size) addRecs(await recsWhere(inArray(treatmentRecords.appointmentId, [...appts.keys()])));
    const lacking = [...recs.values()].map((r) => r.appointmentId).filter((id): id is string => !!id && !appts.has(id));
    if (lacking.length) addAppts(await apptsWhere(inArray(appointments.id, lacking)));
  };

  // 1) Leistungen dieses Belegs
  if (input.recordIds.length) addRecs(await recsWhere(inArray(treatmentRecords.id, input.recordIds)));
  if (input.appointmentIds.length) addAppts(await apptsWhere(inArray(appointments.id, input.appointmentIds)));
  await complete();
  const ownRecs = new Set(recs.keys());
  const ownAppts = new Set(appts.keys());
  const units = (): DayUnit[] => {
    const documented = new Set([...recs.values()].map((r) => r.appointmentId));
    const out: DayUnit[] = [];
    for (const r of recs.values()) {
      const day = berlinDateIso(r.treatedAt);
      const a = r.appointmentId ? appts.get(r.appointmentId) : undefined;
      out.push({ patientId: r.patientId, day, recordId: r.id, appointmentId: r.appointmentId, prescriptionId: r.prescriptionId, openStatus: null, clear: !!a && berlinDateIso(a.startsAt) === day, own: ownRecs.has(r.id) || (!!r.appointmentId && ownAppts.has(r.appointmentId)) });
    }
    for (const a of appts.values()) {
      if (!a.patientId || documented.has(a.id)) continue;
      out.push({ patientId: a.patientId, day: berlinDateIso(a.startsAt), recordId: null, appointmentId: a.id, prescriptionId: a.prescriptionId, openStatus: a.status, clear: true, own: ownAppts.has(a.id) });
    }
    return out;
  };
  const own = units();
  if (!own.length) return { own, others: [] };

  // 2) andere Leistungen derselben Personen im selben Zeitraum
  const pids = [...new Set(own.map((u) => u.patientId))];
  const days = own.map((u) => u.day).sort();
  const from = berlinToUtc(days[0], "00:00");
  const to = berlinToUtc(addDaysIso(days.at(-1)!, 1), "00:00");
  addRecs(await recsWhere(and(inArray(treatmentRecords.patientId, pids), gte(treatmentRecords.treatedAt, from), lt(treatmentRecords.treatedAt, to))));
  addAppts(await apptsWhere(and(inArray(appointments.patientId, pids), gte(appointments.startsAt, from), lt(appointments.startsAt, to))));
  await complete();
  return { own, others: units().filter((v) => !v.own && own.some((u) => u.patientId === v.patientId && u.day === v.day)) };
}

/** Leistungen desselben Belegs, die am selben Tag nicht sicher zu unterscheiden sind – je Person und Tag eine Gruppe */
export function sameDayGroups(own: DayUnit[]): DayUnit[][] {
  const byDay = new Map<string, DayUnit[]>();
  for (const u of own) byDay.set(`${u.patientId}|${u.day}`, [...(byDay.get(`${u.patientId}|${u.day}`) ?? []), u]);
  return [...byDay.values()].filter((g) => g.some((a, i) => g.slice(i + 1).some((b) => unclearPair(a, b)))).sort((a, b) => a[0].day.localeCompare(b[0].day));
}

export async function sameDayDocuments(tx: Tx, org: string, units: { own: DayUnit[]; others: DayUnit[] }, /** hier angerechnete Quittungen/Anzahlungen */ creditedIds: string[]): Promise<SameDayDocument[]> {
  const others = units.others.filter((v) => units.own.some((u) => unclearPair(u, v)));
  if (!others.length) return [];

  // gültige Belege dazu (Anzahlungen nur, solange sie offen sind – angerechnete stehen auf der Rechnung)
  const recIds = others.map((v) => v.recordId).filter((x): x is string => !!x);
  const apptIds = others.map((v) => v.appointmentId).filter((x): x is string => !!x);
  const refs: SQL[] = [];
  if (recIds.length) refs.push(inArray(invoiceLines.treatmentRecordId, recIds));
  if (apptIds.length) refs.push(inArray(invoiceLines.appointmentId, apptIds));
  const rows = await tx
    .select({ id: invoices.id, number: invoices.number, kind: invoices.kind, recordId: invoiceLines.treatmentRecordId, appointmentId: invoiceLines.appointmentId })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        eq(invoiceLines.organizationId, org),
        eq(invoices.organizationId, org),
        or(...refs),
        inArray(invoices.kind, ["invoice", "receipt", "collective", "deposit"]),
        notInArray(invoices.status, ["cancelled", "draft"]),
        or(ne(invoices.kind, "deposit"), and(eq(invoices.status, "paid"), isNull(invoices.collectiveInvoiceId))),
        ...(creditedIds.length ? [notInArray(invoices.id, creditedIds)] : []),
      ),
    )
    .orderBy(asc(invoices.issuedAt), asc(invoices.number));
  const out = new Map<string, SameDayDocument>();
  for (const r of rows) {
    const v = others.find((x) => (r.recordId && x.recordId === r.recordId) || (r.appointmentId && x.appointmentId === r.appointmentId));
    if (v && !out.has(r.id)) out.set(r.id, { id: r.id, number: r.number, kind: r.kind, day: v.day });
  }
  return [...out.values()];
}
