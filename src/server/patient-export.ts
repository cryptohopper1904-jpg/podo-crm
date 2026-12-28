import "server-only";
import { and, asc, eq, getTableColumns, inArray } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { withOrg, type Tx } from "@/db";
import {
  anamneses, appointments, appointmentServices, braceEpisodes, consents, followUpRequests, gkvDeductions, invoiceCredits, invoiceDunnings, invoiceLines, invoices, media,
  messages, patientLinks, patients, paymentReceipts, payments, prescriptionChanges, prescriptionCorrections, prescriptions, recordAddenda, recordPrescriptionLinks,
  reminderLog, tasks, therapyReports, treatmentRecords, treatmentSignatures, voiceCalls, vouchers, waitlist,
} from "@/db/schema";
import type { Permission } from "@/lib/auth/permissions";
import { STRIPPED_COLUMNS, stripRow } from "@/lib/practice-export";
import { mapSequential } from "@/lib/seq";

type PatientTable = PgTable & { id: PgColumn; organizationId: PgColumn; patientId: PgColumn };
type Section = { key: string; table: PatientTable; needs?: Permission };

/**
 * Alle Tabellen mit direktem Personenbezug (patient_id) und ihr Name in der Auskunft. patient-export.test.ts gleicht die
 * Liste mit dem Datenbankschema ab: Eine neue Tabelle mit patient_id muss hier stehen, sonst wäre die Auskunft unvollständig.
 * `needs`: zusätzliches Recht über patients.read + medical.read hinaus (Azubis haben weder Rechnungs- noch Nachrichtenrecht).
 */
export const PATIENT_SECTIONS: readonly Section[] = [
  { key: "einwilligungen", table: consents },
  { key: "anamnesen", table: anamneses },
  { key: "termine", table: appointments },
  { key: "warteliste", table: waitlist },
  { key: "behandlungen", table: treatmentRecords },
  { key: "unterschriften", table: treatmentSignatures },
  { key: "spangen", table: braceEpisodes },
  { key: "medien", table: media },
  { key: "verordnungen", table: prescriptions },
  { key: "verordnungsaenderungen", table: prescriptionChanges },
  { key: "verordnungszuordnungen", table: recordPrescriptionLinks },
  { key: "therapieberichte", table: therapyReports },
  { key: "folgeverordnungen", table: followUpRequests },
  { key: "absetzungen", table: gkvDeductions, needs: "invoices.read" },
  { key: "abrechnungskorrekturen", table: prescriptionCorrections, needs: "invoices.read" },
  { key: "rechnungen", table: invoices, needs: "invoices.read" },
  { key: "erinnerungen", table: reminderLog },
  { key: "persoenlicheLinks", table: patientLinks },
  { key: "aufgaben", table: tasks },
  { key: "nachrichten", table: messages, needs: "messages.read" },
  { key: "telefonate", table: voiceCalls, needs: "messages.read" },
] as unknown as Section[];

const MISSING_NOTE: Partial<Record<Permission, string>> = {
  "invoices.read": "Rechnungen, Zahlungen und Abrechnungskorrekturen",
  "messages.read": "Nachrichten und Telefonate",
};

/** Zeilen ohne Speicherpfade und Zugangs-Hashes (wie im Praxis-Export) */
function clean(table: PgTable, rows: Record<string, unknown>[]) {
  const keys = Object.entries(getTableColumns(table)).filter(([, c]) => STRIPPED_COLUMNS.has(c.name)).map(([k]) => k);
  return rows.map((r) => stripRow(r, keys) as Record<string, unknown>);
}

const childRows = (tx: Tx, org: string, table: PgTable, orgCol: PgColumn, col: PgColumn, ids: string[]) =>
  ids.length ? (tx.select().from(table).where(and(eq(orgCol, org), inArray(col, ids))) as Promise<Record<string, unknown>[]>) : Promise.resolve([]);

const groupBy = (rows: Record<string, unknown>[], key: string) => {
  const m = new Map<unknown, Record<string, unknown>[]>();
  for (const r of rows) m.set(r[key], [...(m.get(r[key]) ?? []), r]);
  return (id: unknown) => m.get(id) ?? [];
};

/**
 * Auskunft über eine Person (Art. 15 DSGVO, Kopie nach § 630g BGB, maschinenlesbar nach Art. 20). Fotos, Unterschriften und
 * Aufnahmen stehen als Liste mit Prüfsumme darin, nicht als Datei. Fehlt ein Recht, nennt `hinweis`, was nicht enthalten ist.
 * null = Person nicht gefunden.
 */
export async function patientExport(org: { id: string; name: string }, patientId: string, can: (p: Permission) => boolean) {
  return withOrg(org.id, async (tx) => {
    const [person] = await tx.select().from(patients).where(and(eq(patients.organizationId, org.id), eq(patients.id, patientId)));
    if (!person) return null;
    const sections: Record<string, Record<string, unknown>[]> = {};
    await mapSequential([...PATIENT_SECTIONS], async ({ key, table, needs }) => {
      const rows = needs && !can(needs) ? [] : await tx.select().from(table).where(and(eq(table.organizationId, org.id), eq(table.patientId, patientId))).orderBy(asc(table.id));
      sections[key] = clean(table, rows as Record<string, unknown>[]);
    });
    const ids = (key: string) => sections[key].map((r) => r.id as string);
    const child = (table: PgTable & { organizationId: PgColumn }, col: PgColumn, list: string[]) => childRows(tx, org.id, table, table.organizationId, col, list).then((r) => clean(table, r));

    const services = groupBy(await child(appointmentServices, appointmentServices.appointmentId, ids("termine")), "appointmentId");
    sections.termine = sections.termine.map((a) => ({ ...a, leistungen: services(a.id) }));

    const addenda = groupBy(await child(recordAddenda, recordAddenda.recordId, ids("behandlungen")), "recordId");
    const linked = groupBy(sections.verordnungszuordnungen, "recordId");
    sections.behandlungen = sections.behandlungen.map((r) => ({ ...r, nachtraege: addenda(r.id), verordnungZugeordnet: linked(r.id)[0] ?? null }));

    const inv = ids("rechnungen");
    const lines = groupBy(await child(invoiceLines, invoiceLines.invoiceId, inv), "invoiceId");
    const paid = groupBy(await child(payments, payments.invoiceId, inv), "invoiceId");
    const receipts = groupBy(await child(paymentReceipts, paymentReceipts.invoiceId, inv), "invoiceId");
    const dunnings = groupBy(await child(invoiceDunnings, invoiceDunnings.invoiceId, inv), "invoiceId");
    const credits = groupBy(await child(invoiceCredits, invoiceCredits.invoiceId, inv), "invoiceId");
    const sold = groupBy(await child(vouchers, vouchers.soldInvoiceId, inv), "soldInvoiceId");
    sections.rechnungen = sections.rechnungen.map((i) => ({ ...i, positionen: lines(i.id), zahlungen: paid(i.id), zahlungsbelege: receipts(i.id), mahnungen: dunnings(i.id), anrechnungen: credits(i.id), gutscheine: sold(i.id) }));

    const missing = [...new Set(PATIENT_SECTIONS.flatMap((s) => (s.needs && !can(s.needs) ? [s.needs] : [])))].map((p) => MISSING_NOTE[p] ?? p);
    return {
      exportiertAm: new Date().toISOString(),
      praxis: org.name,
      ...(missing.length ? { hinweis: `Nicht enthalten, weil die Berechtigung fehlt: ${missing.join("; ")}. Für eine vollständige Auskunft den Export durch eine Person mit diesen Rechten erstellen lassen.` } : {}),
      person,
      ...sections,
    };
  });
}
