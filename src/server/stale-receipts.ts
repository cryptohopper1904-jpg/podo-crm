import "server-only";
import { and, asc, eq, inArray, notInArray, or } from "drizzle-orm";
import type { Tx } from "@/db";
import { invoiceLines, invoices, treatmentRecords } from "@/db/schema";
import { berlinDateIso } from "@/lib/format";

export type StaleReceipt = { id: string; number: string | null; kind: string; serviceDate: string; serviceDateTo: string | null };

/**
 * Gültige Belege zu dieser Behandlung (über die Doku oder ihren Termin), deren festgeschriebenes Leistungsdatum nicht zum
 * dokumentierten Behandlungstag passt – z. B. Quittung am Termintag, dokumentiert ist die Behandlung an einem anderen Tag.
 * Der Beleg bleibt unverändert (GoBD); berichtigt wird per Storno und Neuausstellung.
 */
export async function staleReceiptsFor(tx: Tx, org: string, recordId: string): Promise<StaleReceipt[]> {
  const [r] = await tx
    .select({ treatedAt: treatmentRecords.treatedAt, appointmentId: treatmentRecords.appointmentId })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.id, recordId)));
  if (!r) return [];
  const day = berlinDateIso(r.treatedAt);
  const rows = await tx
    .selectDistinct({ id: invoices.id, number: invoices.number, kind: invoices.kind, serviceDate: invoices.serviceDate, serviceDateTo: invoices.serviceDateTo })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        eq(invoiceLines.organizationId, org),
        eq(invoices.organizationId, org),
        or(eq(invoiceLines.treatmentRecordId, recordId), ...(r.appointmentId ? [eq(invoiceLines.appointmentId, r.appointmentId)] : [])),
        inArray(invoices.kind, ["invoice", "receipt", "collective"]),
        notInArray(invoices.status, ["cancelled", "draft"]),
        eq(invoices.serviceDateFixed, true),
      ),
    )
    .orderBy(asc(invoices.number));
  return rows.flatMap((x) => (x.serviceDate && (day < x.serviceDate || day > (x.serviceDateTo ?? x.serviceDate)) ? [{ ...x, serviceDate: x.serviceDate }] : []));
}
