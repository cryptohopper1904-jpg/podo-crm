import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { withOrg } from "@/db";
import { consents } from "@/db/schema";

/** Meldung, wenn die Person der KI-Verarbeitung widersprochen hat (Sprachbericht, Antwortvorschlag). */
export const AI_CONSENT_REFUSED_MESSAGE =
  "Diese Person hat der KI-Unterstützung nicht zugestimmt oder ihre Einwilligung widerrufen (Akte → Einwilligungen). Bitte ohne KI dokumentieren bzw. antworten.";

/** Dieselbe Ablehnung beim Auslesen eines Verordnungsfotos */
export const AI_CONSENT_REFUSED_OCR_MESSAGE =
  "Diese Person hat der KI-Unterstützung nicht zugestimmt oder ihre Einwilligung widerrufen (Akte → Einwilligungen). Das Foto wird nicht ausgelesen – bitte die Verordnung von Hand erfassen.";

/** Nachricht ohne zugeordnete Person: Ob sie der KI widersprochen hat, lässt sich nicht prüfen → kein Versand */
export const AI_NO_PATIENT_MESSAGE = "Bitte die Nachricht zuerst einer Person zuordnen: Erst dann lässt sich prüfen, ob sie der KI-Unterstützung widersprochen hat. Ohne Zuordnung geht die Nachricht nicht an die KI.";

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
