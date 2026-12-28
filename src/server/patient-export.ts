import "server-only";
import { and, asc, eq, getTableColumns, inArray, isNotNull, or } from "drizzle-orm";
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
 * Alle Tabellen mit direktem Personenbezug (patient_id) und ihr Name in der Auskunft. patient-export.db.test.ts gleicht die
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

/** Was die Praxis vor der Herausgabe wissen muss (steht in jeder Datei) */
const EXPORT_NOTES = [
  "Enthalten ist, was der Person zugeordnet ist. Nicht zugeordnete Nachrichten, Anrufe und Termine, eingetragene Zugriffe und PDF-Belege fehlen.",
  "Fotos, Unterschriften und Aufnahmen stehen nur als Liste darin und sind bei Bedarf getrennt beizufügen.",
  "Vor der Herausgabe prüfen, ob Freitexte, Nachrichten oder Telefonate Angaben über andere Personen enthalten (Art. 15 Abs. 4 DSGVO).",
  "Zur Auskunft gehören außerdem die Angaben nach Art. 15 Abs. 1 und 2 DSGVO: Zwecke, Empfänger, Speicherdauer, Rechte, Beschwerderecht, Herkunft der Daten.",
];

/**
 * Eigene Posten auf Rechnungen, die auf einen anderen Empfänger laufen (Pflegeheim-Sammelrechnung ohne patient_id): nur die
 * Positionen zu Behandlungen/Terminen dieser Person samt dabei angewendeter Produkte – nie die ganze Rechnung (andere Bewohner:innen).
 */
async function collectiveLines(tx: Tx, org: string, recordIds: string[], appointmentIds: string[], own: Set<string>) {
  const mine = [recordIds.length ? inArray(invoiceLines.treatmentRecordId, recordIds) : undefined, appointmentIds.length ? inArray(invoiceLines.appointmentId, appointmentIds) : undefined].filter((c) => c !== undefined);
  if (!mine.length) return [];
  const direct = (await tx.select().from(invoiceLines).where(and(eq(invoiceLines.organizationId, org), or(...mine)))).filter((l) => !own.has(l.invoiceId));
  if (!direct.length) return [];
  const invoiceIds = [...new Set(direct.map((l) => l.invoiceId))];
  const heads = new Map((await tx.select({ id: invoices.id, number: invoices.number, issuedAt: invoices.issuedAt, status: invoices.status }).from(invoices).where(and(eq(invoices.organizationId, org), inArray(invoices.id, invoiceIds)))).map((h) => [h.id, h]));
  // Stornoposten tragen keinen Bezug zur Behandlung: Nummer des Stornobelegs über die Rechnung
  const cancelled = new Map((await tx.select({ of: invoices.cancelsInvoiceId, number: invoices.number }).from(invoices).where(and(eq(invoices.organizationId, org), inArray(invoices.cancelsInvoiceId, invoiceIds)))).map((c) => [c.of, c.number]));
  const applied = await tx.select().from(invoiceLines).where(and(eq(invoiceLines.organizationId, org), inArray(invoiceLines.invoiceId, invoiceIds), isNotNull(invoiceLines.treatmentPosition)));
  const positions = new Set(direct.map((l) => `${l.invoiceId}:${l.position}`));
  return [...direct, ...applied.filter((l) => positions.has(`${l.invoiceId}:${l.treatmentPosition}`))].map((l) => {
    const h = heads.get(l.invoiceId);
    return { ...l, rechnungsnummer: h?.number ?? null, rechnungsdatum: h?.issuedAt ?? null, rechnungsstatus: h?.status ?? null, stornobeleg: cancelled.get(l.invoiceId) ?? null };
  });
}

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
 * Aufnahmen stehen als Liste mit Prüfsumme darin, nicht als Datei. Fehlt ein Recht, fehlt der Teil ganz (keine leere Liste, die wie
 * „nichts gespeichert“ aussähe), `unvollstaendig` ist gesetzt und `hinweise` nennt ihn.
 * null = Person nicht gefunden.
 */
export async function patientExport(org: { id: string; name: string }, patientId: string, can: (p: Permission) => boolean) {
  return withOrg(org.id, async (tx) => {
    const [person] = await tx.select().from(patients).where(and(eq(patients.organizationId, org.id), eq(patients.id, patientId)));
    if (!person) return null;
    const sections: Record<string, Record<string, unknown>[]> = {};
    await mapSequential([...PATIENT_SECTIONS], async ({ key, table, needs }) => {
      if (needs && !can(needs)) return;
      const rows = await tx.select().from(table).where(and(eq(table.organizationId, org.id), eq(table.patientId, patientId))).orderBy(asc(table.id));
      sections[key] = clean(table, rows as Record<string, unknown>[]);
    });
    const ids = (key: string) => (sections[key] ?? []).map((r) => r.id as string);
    const child = (table: PgTable & { organizationId: PgColumn }, col: PgColumn, list: string[]) => childRows(tx, org.id, table, table.organizationId, col, list).then((r) => clean(table, r));

    const services = groupBy(await child(appointmentServices, appointmentServices.appointmentId, ids("termine")), "appointmentId");
    sections.termine = sections.termine.map((a) => ({ ...a, leistungen: services(a.id) }));

    const addenda = groupBy(await child(recordAddenda, recordAddenda.recordId, ids("behandlungen")), "recordId");
    const linked = groupBy(sections.verordnungszuordnungen, "recordId");
    sections.behandlungen = sections.behandlungen.map((r) => ({ ...r, nachtraege: addenda(r.id), verordnungZugeordnet: linked(r.id)[0] ?? null }));

    if (can("invoices.read")) {
      const inv = ids("rechnungen");
      const lines = groupBy(await child(invoiceLines, invoiceLines.invoiceId, inv), "invoiceId");
      const paid = groupBy(await child(payments, payments.invoiceId, inv), "invoiceId");
      const receipts = groupBy(await child(paymentReceipts, paymentReceipts.invoiceId, inv), "invoiceId");
      const dunnings = groupBy(await child(invoiceDunnings, invoiceDunnings.invoiceId, inv), "invoiceId");
      const credits = groupBy(await child(invoiceCredits, invoiceCredits.invoiceId, inv), "invoiceId");
      const sold = groupBy(await child(vouchers, vouchers.soldInvoiceId, inv), "soldInvoiceId");
      sections.rechnungen = sections.rechnungen.map((i) => ({ ...i, positionen: lines(i.id), zahlungen: paid(i.id), zahlungsbelege: receipts(i.id), mahnungen: dunnings(i.id), anrechnungen: credits(i.id), gutscheine: sold(i.id) }));
      sections.positionenAufSammelrechnungen = await collectiveLines(tx, org.id, ids("behandlungen"), ids("termine"), new Set(inv));
    }
    // KI-Antwortvorschläge sind nie verschickte Entwürfe
    sections.nachrichten?.forEach((m) => delete m.aiSuggestion);

    const missing = [...new Set(PATIENT_SECTIONS.flatMap((s) => (s.needs && !can(s.needs) ? [s.needs] : [])))].map((p) => MISSING_NOTE[p] ?? p);
    return {
      exportiertAm: new Date().toISOString(),
      praxis: org.name,
      unvollstaendig: missing.length > 0,
      hinweise: [
        ...(missing.length ? [`Nicht enthalten, weil die Berechtigung fehlt: ${missing.join("; ")}. Den Export durch eine Person mit diesen Rechten erstellen lassen.`] : []),
        ...EXPORT_NOTES,
      ],
      person,
      ...sections,
    };
  });
}
