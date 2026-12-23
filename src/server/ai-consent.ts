import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { withOrg } from "@/db";
import { consents } from "@/db/schema";

/** Meldung, wenn die Person der KI-Verarbeitung widersprochen hat (Sprachbericht, Antwortvorschlag). */
export const AI_CONSENT_REFUSED_MESSAGE =
  "Diese Person hat der KI-Unterstützung nicht zugestimmt oder ihre Einwilligung widerrufen (Akte → Einwilligungen). Bitte ohne KI dokumentieren bzw. antworten.";

/**
 * Letzter Stand der Einwilligung „KI-Unterstützung“ (ai_processing) einer Person:
 * - "refused": ausdrücklich abgelehnt oder widerrufen (letzter Eintrag granted = false) → KEIN Versand an einen KI-Dienst
 * - "granted": zugestimmt
 * - "none": keine Angabe – Verhalten wie bisher (Verarbeitung auf Grundlage von AVV und Freigabe der Praxis).
 * Ob ohne Angabe eine Einwilligung nötig ist, wird noch juristisch geklärt; ein ausdrückliches Nein gilt in jedem Fall.
 */
export async function aiProcessingConsent(organizationId: string, patientId: string): Promise<"granted" | "refused" | "none"> {
  const [c] = await withOrg(organizationId, (tx) =>
    tx
      .select({ granted: consents.granted })
      .from(consents)
      .where(and(eq(consents.organizationId, organizationId), eq(consents.patientId, patientId), eq(consents.type, "ai_processing")))
      .orderBy(desc(consents.recordedAt), desc(consents.id))
      .limit(1),
  );
  if (!c) return "none";
  return c.granted ? "granted" : "refused";
}
