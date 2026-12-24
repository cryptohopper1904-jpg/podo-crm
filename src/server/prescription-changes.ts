import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/db";
import { prescriptionChanges, users } from "@/db/schema";
import type { ChangedValue, ChangeKind, HistoryEntry } from "@/lib/rules/prescription-history";

/**
 * Änderungsvermerk einer Verordnung schreiben (append-only, Migration 0079) – in derselben Transaktion wie die Änderung.
 * Alte und neue Werte sind Gesundheitsangaben: nur hier, nie im audit_log.
 */
export async function addPrescriptionChange(
  tx: Tx,
  ctx: { org: string; userId: string },
  c: { prescriptionId: string; patientId: string; kind: ChangeKind; note?: string | null; values?: ChangedValue[]; doctorChangedOn?: string | null; typo?: boolean },
): Promise<void> {
  await tx.insert(prescriptionChanges).values({
    organizationId: ctx.org,
    prescriptionId: c.prescriptionId,
    patientId: c.patientId,
    kind: c.kind,
    note: c.note?.trim().slice(0, 500) || null,
    values: c.values ?? [],
    doctorChangedOn: c.doctorChangedOn ?? null,
    typo: !!c.typo,
    createdBy: ctx.userId,
  });
}

/** Änderungsvermerke je Verordnung, älteste zuerst (Akte) */
export async function prescriptionChangesFor(tx: Tx, org: string, ids: string[]): Promise<Map<string, HistoryEntry[]>> {
  const map = new Map<string, HistoryEntry[]>();
  if (!ids.length) return map;
  const rows = await tx
    .select({ c: prescriptionChanges, by: users.name })
    .from(prescriptionChanges)
    .leftJoin(users, eq(users.id, prescriptionChanges.createdBy))
    .where(and(eq(prescriptionChanges.organizationId, org), inArray(prescriptionChanges.prescriptionId, ids)))
    .orderBy(asc(prescriptionChanges.createdAt), asc(prescriptionChanges.id));
  for (const { c, by } of rows) {
    const entry: HistoryEntry = { id: c.id, at: c.createdAt.toISOString(), by: by ?? "–", kind: c.kind as ChangeKind, note: c.note, values: c.values, doctorChangedOn: c.doctorChangedOn, typo: c.typo };
    map.set(c.prescriptionId, [...(map.get(c.prescriptionId) ?? []), entry]);
  }
  return map;
}
