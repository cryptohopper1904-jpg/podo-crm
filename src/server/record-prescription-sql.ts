import { inArray, or, sql, type SQL } from "drizzle-orm";
import { treatmentRecords } from "@/db/schema";

/**
 * Verordnung, auf die eine Behandlung zählt: beim Speichern gewählt (treatment_records.prescription_id, Teil der Hash-Kette)
 * oder nachträglich zugeordnet (record_prescription_links, Migration 0079). Wer Behandlungen einer Verordnung liest, nimmt
 * diese beiden Helfer, nie die Spalte direkt. Tabellenname ausgeschrieben: Drizzle lässt ihn in einfachen Abfragen weg.
 */
export const recordPrescriptionId = sql<string | null>`coalesce("treatment_records"."prescription_id", (select l.prescription_id from record_prescription_links l where l.record_id = "treatment_records"."id"))`;

/** Behandlungen dieser Verordnungen (ids nicht leer) */
export function recordOnPrescription(ids: string[]): SQL {
  const list = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  return or(inArray(treatmentRecords.prescriptionId, ids), sql`"treatment_records"."id" in (select l.record_id from record_prescription_links l where l.prescription_id in (${list}))`)!;
}
