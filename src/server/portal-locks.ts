import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/db";
import { calendarFeedEvents } from "@/db/schema";
import { SYNCED_SOURCES } from "@/lib/appointment-edit";
import { invoicedAppointmentIdsInTx } from "./appointment-invoiced";

/** Meldung für Patient:innen, wenn ein Termin online weder abgesagt noch verschoben werden kann (Sie-Form) */
export const PORTAL_LOCKED_MSG = "Dieser Termin kann online nicht abgesagt oder verschoben werden. Bitte rufen Sie die Praxis an.";

/**
 * Welche Termine sind für Absage/Verschieben im Portal gesperrt? Dieselben Sperren wie in der Praxis-Oberfläche
 * (changeAppointmentStatus, appointmentEditLock – Logik-Review L-7):
 *  - Termine aus Doctolib oder dem Kalender-Abo (Quelle bzw. Verknüpfung über calendar_feed_events): Sie werden in der
 *    Quelle geändert; eine Absage nur in PodoHero bliebe dort bestehen und käme als Konflikt zurück.
 *  - abgerechnete Termine und Termine mit Anzahlung (invoicedAppointmentIdsInTx mit Anzahlungen): Der Beleg hängt am
 *    Termin; beim Verschieben im Portal entstünde ein neuer Termin ohne die Anzahlung.
 */
export async function portalLockedAppointmentIds(tx: Tx, org: string, appts: readonly { id: string; source: string }[]): Promise<Set<string>> {
  const locked = new Set(appts.filter((a) => (SYNCED_SOURCES as readonly string[]).includes(a.source)).map((a) => a.id));
  const rest = appts.filter((a) => !locked.has(a.id)).map((a) => a.id);
  if (!rest.length) return locked;
  const feed = await tx
    .select({ appointmentId: calendarFeedEvents.appointmentId })
    .from(calendarFeedEvents)
    .where(and(eq(calendarFeedEvents.organizationId, org), inArray(calendarFeedEvents.appointmentId, rest)));
  for (const f of feed) if (f.appointmentId) locked.add(f.appointmentId);
  for (const id of await invoicedAppointmentIdsInTx(tx, org, rest, { deposits: true })) locked.add(id);
  return locked;
}
