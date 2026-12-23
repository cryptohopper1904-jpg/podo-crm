import "server-only";
import { sql } from "drizzle-orm";
import { organizations } from "@/db/schema";

/**
 * SET-Baustein für organizations.past_due_since, passend zum neuen Abo-Status (Logik-Review L-6):
 *  - Status „past_due“: Beginn des Verzugs festhalten – nur beim Wechsel in den Verzug. Weitere past_due-Meldungen
 *    (Wiederholungsversuche, neue Periode) verschieben ihn nicht. Ein Wert aus einem früheren, beendeten Verzug zählt
 *    nicht (der alte Status in der Zeile war dann nicht „past_due“).
 *  - anderer Status: Verzug beendet → leeren.
 *  - kein Status im Patch: nichts ändern.
 * In UPDATE … SET stehen die Spalten rechts für die Werte VOR der Änderung.
 */
export function pastDueSinceSet(status: string | undefined, at: Date = new Date()) {
  if (status === undefined) return {};
  if (status !== "past_due") return { pastDueSince: null };
  const t = sql`${at.toISOString()}::timestamptz`;
  return { pastDueSince: sql<Date>`case when ${organizations.subscriptionStatus} = 'past_due' then coalesce(${organizations.pastDueSince}, ${t}) else ${t} end` };
}
