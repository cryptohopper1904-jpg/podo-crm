import "server-only";
import { and, count, desc, eq } from "drizzle-orm";
import type { Tx } from "@/db";
import { recordAddenda, treatmentRecords, users } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";

/**
 * Letzter Behandlungseintrag einer Person für „Letzter Befund“ (Akte und neue Doku). Nur mit Leserecht für
 * Behandlungsdaten – ohne dieses Recht null, damit die Seite nichts davon anzeigen kann.
 */
export async function lastFinding(auth: Pick<AuthContext, "can" | "organization">, tx: Tx, patientId: string) {
  if (!auth.can("medical.read")) return null;
  const org = auth.organization.id;
  const [r] = await tx
    .select({
      id: treatmentRecords.id,
      treatedAt: treatmentRecords.treatedAt,
      findings: treatmentRecords.findings,
      servicesText: treatmentRecords.servicesText,
      reaction: treatmentRecords.reaction,
      recommendation: treatmentRecords.recommendation,
      footPoints: treatmentRecords.footPoints,
      author: users.name,
    })
    .from(treatmentRecords)
    .innerJoin(users, eq(users.id, treatmentRecords.authorId))
    .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.patientId, patientId)))
    .orderBy(desc(treatmentRecords.treatedAt), desc(treatmentRecords.createdAt))
    .limit(1);
  if (!r) return null;
  const [n] = await tx.select({ n: count() }).from(recordAddenda).where(and(eq(recordAddenda.organizationId, org), eq(recordAddenda.recordId, r.id)));
  return { ...r, addenda: n?.n ?? 0 };
}

export type LastFinding = NonNullable<Awaited<ReturnType<typeof lastFinding>>>;
