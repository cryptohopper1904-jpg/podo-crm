import "server-only";
import { sql } from "drizzle-orm";
import { organizations } from "@/db/schema";

/**
 * Ende des bisherigen Vertrags bzw. der Testphase, wenn es beim Eintreffen eines neuen Abos schon vorbei ist – sonst null.
 * Ab hier läuft die Kulanz bereits: Ein neues Abo, dessen erste Zahlung noch offen ist, verlängert sie nicht.
 * Kostenlos/Intern (Status „none“) und laufende Abos haben kein solches Ende.
 */
export function lapsedSince(org: { subscriptionStatus: string; currentPeriodEnd: Date | null; trialEndsAt: Date | null }, at: Date): Date | null {
  const end =
    org.subscriptionStatus === "trialing"
      ? org.trialEndsAt
      : org.subscriptionStatus === "canceled" || org.subscriptionStatus === "paused"
        ? (org.currentPeriodEnd ?? org.trialEndsAt)
        : null;
  return end && end <= at ? end : null;
}

/**
 * SET-Baustein für organizations.past_due_since, passend zum neuen Abo-Status (Logik-Review L-6):
 *  - `paid` (belegte Zahlung, siehe BillingUpdate.paid) mit „active“/„trialing“: Verzug beendet, leeren.
 *  - „active“/„trialing“ OHNE belegte Zahlung: Beginn behalten. Bei Lastschrift meldet Stripe ein neues Abo sofort als
 *    aktiv, obwohl die Zahlung noch läuft; scheitert sie, begänne die Kulanz sonst von vorn. War der alte Vertrag schon
 *    zu Ende (`lapsed`), wird dieses Ende vorgemerkt – solange das Abo aktiv ist, wirkt es nicht (accessMode).
 *  - „past_due“: Beginn des Verzugs festhalten. Weitere past_due-Meldungen (Wiederholungsversuche, neue Periode)
 *    verschieben ihn nicht.
 *  - anderer Status (z. B. „canceled“, „paused“): Beginn behalten. Beendet Stripe das Abo nach den erfolglosen
 *    Zahlungsversuchen, begänne sonst eine zweite Kulanz ab dem Periodenende (accessMode in src/lib/plans.ts).
 *  - kein Status im Patch: nichts ändern.
 * Wer den Status ohne diesen Baustein direkt auf einen Stand ohne Verzug setzt (Aktionscode,
 * Plattform-Konsole), schreibt pastDueSince: null dazu. Der Wechsel in den Kostenlos-Tarif behält den Beginn bzw. merkt das
 * Ende des alten Vertrags vor. Schreiben geht nur über withBillingWrite (Migration 0074).
 */
export function pastDueSinceSet(status: string | undefined, opts: { at?: Date; paid?: boolean; lapsed?: Date | null } = {}) {
  const keepOr = (d: Date) => ({ pastDueSince: sql<Date>`coalesce(${organizations.pastDueSince}, ${d.toISOString()}::timestamptz)` });
  if (status === "active" || status === "trialing") return opts.paid ? { pastDueSince: null } : opts.lapsed ? keepOr(opts.lapsed) : {};
  if (status === "past_due") return keepOr(opts.lapsed ?? opts.at ?? new Date());
  return {};
}
