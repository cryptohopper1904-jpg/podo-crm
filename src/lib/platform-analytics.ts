/**
 * Auswertung für den Betreiber (/admin/analytics): reine Rechenregeln, ohne Datenbank.
 * Grundlage sind Abo-Felder der Praxen und wenige Zeitpunkte – nie Patientendaten (src/server/platform-analytics.ts).
 */
import { isPaidPlan, monthlyPriceCents } from "./plans";
import { hasRunningSubscription } from "./subscription-cancel";

const DAY = 86_400_000;
/** ohne Anmeldung so lange → „ruhig“ */
export const QUIET_DAYS = 21;
export const TRIAL_SOON_DAYS = 14;
/** Einrichtung bzw. Verträge so lange offen → nachfassen */
export const SETUP_STUCK_DAYS = 7;

export const STAGES = {
  paying: "Zahlend",
  leaving: "Gekündigt zum Periodenende",
  overdue: "Zahlung offen oder pausiert",
  manual: "Bezahltarif ohne Stripe-Abo",
  trial: "In der Testphase",
  expired: "Testphase abgelaufen",
  free: "Kostenlos",
  ended: "Beendet",
} as const;
export type Stage = keyof typeof STAGES;

export type PracticeFacts = {
  organizationId: string;
  practiceName: string;
  plan: string;
  subscriptionStatus: string;
  stripeSubscriptionId: string | null;
  seats: number;
  trialEndsAt: Date | null;
  createdAt: Date;
  cancelAtPeriodEnd: boolean;
  /** Betreiber-, Pilot- und Demo-Praxen zählen nirgends mit */
  excluded: boolean;
  contractsOpen: boolean;
  /** neue Praxis mit geführter Einrichtung, noch nicht fertig */
  setupOpen: boolean;
  hasAppointment: boolean;
  hasInvoice: boolean;
  lastLoginAt: Date | null;
  /** Monate („YYYY-MM“), in denen ein Stripe-Abo begann bzw. endete */
  startedMonths: string[];
  endedMonths: string[];
};

export function stageOf(p: PracticeFacts, now: Date): Stage {
  if (p.plan === "free") return "free";
  if (hasRunningSubscription(p)) {
    if (p.subscriptionStatus === "past_due" || p.subscriptionStatus === "paused") return "overdue";
    return p.cancelAtPeriodEnd ? "leaving" : "paying";
  }
  if (p.subscriptionStatus === "trialing" || (p.plan === "trial" && p.subscriptionStatus === "none")) {
    return !p.trialEndsAt || p.trialEndsAt > now ? "trial" : "expired";
  }
  return p.subscriptionStatus === "active" && isPaidPlan(p.plan) ? "manual" : "ended";
}

/** Monatlicher Netto-Listenpreis eines laufenden Stripe-Abos; pausierte Abos und alles ohne Stripe: 0 */
export function mrrCents(p: PracticeFacts, now: Date): number {
  const stage = stageOf(p, now);
  if (!["paying", "leaving", "overdue"].includes(stage) || p.subscriptionStatus === "paused" || !isPaidPlan(p.plan)) return 0;
  return monthlyPriceCents(p.plan, p.seats);
}

export type AttentionItem = { organizationId: string; practiceName: string; hints: string[] };

const daysSince = (d: Date, now: Date) => Math.floor((now.getTime() - d.getTime()) / DAY);

/** Wo lohnt sich ein Anruf? Dringendes zuerst. */
export function attention(p: PracticeFacts, now: Date): { rank: number; hints: string[] } {
  const stage = stageOf(p, now);
  const hints: string[] = [];
  let rank = 9;
  const add = (r: number, text: string) => {
    rank = Math.min(rank, r);
    hints.push(text);
  };
  if (stage === "overdue") add(0, p.subscriptionStatus === "paused" ? "Abo pausiert" : "Zahlung offen");
  if (stage === "leaving") add(1, "Abo gekündigt zum Periodenende");
  if (stage === "trial" && p.trialEndsAt) {
    const left = Math.ceil((p.trialEndsAt.getTime() - now.getTime()) / DAY);
    if (left <= TRIAL_SOON_DAYS) add(2, left === 1 ? "Testphase endet in 1 Tag" : `Testphase endet in ${left} Tagen`);
  }
  if (stage === "expired" || stage === "ended") return { rank, hints };
  const age = daysSince(p.createdAt, now);
  if (p.contractsOpen && age >= SETUP_STUCK_DAYS) add(3, `Verträge seit ${age} Tagen offen`);
  else if (p.setupOpen && age >= SETUP_STUCK_DAYS) add(4, "Einrichtung nicht abgeschlossen");
  if (p.lastLoginAt) {
    const quiet = daysSince(p.lastLoginAt, now);
    if (quiet >= QUIET_DAYS) add(5, `seit ${quiet} Tagen keine Anmeldung`);
  } else if (age >= SETUP_STUCK_DAYS) add(5, "noch nie angemeldet");
  return { rank, hints };
}

export type Analytics = {
  practices: number;
  excluded: number;
  stages: Record<Stage, number>;
  mrrCents: number;
  /** davon gekündigt bzw. mit offener Zahlung */
  mrrAtRiskCents: number;
  /** Praxen ohne laufende Testphase (ohne von Hand gesetzte Tarife) und davon jemals mit Abo */
  trialsDecided: number;
  trialsBooked: number;
  funnel: { label: string; count: number }[];
  months: { month: string; created: number; started: number; ended: number }[];
  attention: AttentionItem[];
};

export function analyze(all: PracticeFacts[], months: string[], now: Date, monthOf: (d: Date) => string): Analytics {
  const list = all.filter((p) => !p.excluded);
  const stages = Object.fromEntries(Object.keys(STAGES).map((k) => [k, 0])) as Record<Stage, number>;
  let mrr = 0;
  let risk = 0;
  for (const p of list) {
    const stage = stageOf(p, now);
    stages[stage]++;
    const m = mrrCents(p, now);
    mrr += m;
    if (stage !== "paying") risk += m;
  }
  const booked = (p: PracticeFacts) => p.startedMonths.length > 0 || hasRunningSubscription(p);
  const running = list.filter((p) => hasRunningSubscription(p));
  const n = (f: (p: PracticeFacts) => boolean) => list.filter(f).length;
  return {
    practices: list.length,
    excluded: all.length - list.length,
    stages,
    mrrCents: mrr,
    mrrAtRiskCents: risk,
    trialsDecided: n((p) => booked(p) || !["trial", "manual"].includes(stageOf(p, now))),
    trialsBooked: n(booked),
    funnel: [
      { label: "Praxis angelegt", count: list.length },
      { label: "Verträge angenommen", count: n((p) => !p.contractsOpen) },
      { label: "Erster Termin", count: n((p) => p.hasAppointment) },
      { label: "Erste Rechnung", count: n((p) => p.hasInvoice) },
      { label: "Abo läuft", count: running.length },
    ],
    months: months.map((month) => ({
      month,
      created: n((p) => monthOf(p.createdAt) === month),
      started: n((p) => p.startedMonths.includes(month)),
      ended: n((p) => p.endedMonths.includes(month)),
    })),
    attention: list
      .map((p) => ({ p, ...attention(p, now) }))
      .filter((x) => x.hints.length)
      .sort((a, b) => a.rank - b.rank || a.p.practiceName.localeCompare(b.p.practiceName, "de"))
      .map(({ p, hints }) => ({ organizationId: p.organizationId, practiceName: p.practiceName, hints })),
  };
}
