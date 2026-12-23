import "server-only";
import { sql } from "drizzle-orm";
import { organizations } from "@/db/schema";

/**
 * SET-Baustein für organizations.past_due_since, passend zum neuen Abo-Status (Logik-Review L-6):
 *  - Status „past_due“: Beginn des Verzugs festhalten. Weitere past_due-Meldungen (Wiederholungsversuche, neue Periode)
 *    verschieben ihn nicht.
 *  - „active“/„trialing“: bezahlt bzw. neue Testphase → Verzug beendet, leeren. Nur diese beiden leeren ihn.
 *  - anderer Status (z. B. „canceled“, „paused“): Beginn behalten. Beendet Stripe das Abo nach den erfolglosen
 *    Zahlungsversuchen, begänne sonst eine zweite Kulanz ab dem Periodenende (accessMode in src/lib/plans.ts).
 *  - kein Status im Patch: nichts ändern.
 * Wer den Status ohne diesen Baustein direkt auf einen Stand ohne Verzug setzt (Kostenlos-Wechsel, Aktionscode,
 * Plattform-Konsole), schreibt pastDueSince: null dazu.
 */
export function pastDueSinceSet(status: string | undefined, at: Date = new Date()) {
  if (status === "active" || status === "trialing") return { pastDueSince: null };
  if (status !== "past_due") return {};
  return { pastDueSince: sql<Date>`coalesce(${organizations.pastDueSince}, ${at.toISOString()}::timestamptz)` };
}
