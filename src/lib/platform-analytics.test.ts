import { describe, expect, it } from "vitest";
import { analyze, attention, mrrCents, type PracticeFacts, stageOf } from "./platform-analytics";
import { EXTRA_SEAT_CENTS, PLANS } from "./plans";

const now = new Date("2027-01-15T12:00:00Z");
const day = (n: number) => new Date(now.getTime() + n * 86_400_000);
const fact = (o: Partial<PracticeFacts> = {}): PracticeFacts => ({
  organizationId: "1", practiceName: "Praxis", plan: "trial", subscriptionStatus: "trialing", stripeSubscriptionId: null, seats: 1, trialEndsAt: day(25),
  createdAt: day(-5), cancelAtPeriodEnd: false, excluded: false, contractsOpen: false, setupOpen: false, hasAppointment: false, hasInvoice: false,
  lastLoginAt: day(-1), startedMonths: [], endedMonths: [], ...o,
});
const paid = (o: Partial<PracticeFacts> = {}) => fact({ plan: "praxis", subscriptionStatus: "active", stripeSubscriptionId: "sub", seats: 3, ...o });

describe("Betreiber-Auswertung", () => {
  it("ordnet jede Praxis genau einem Stand zu", () => {
    expect(stageOf(paid(), now)).toBe("paying");
    expect(stageOf(paid({ cancelAtPeriodEnd: true }), now)).toBe("leaving");
    expect(stageOf(paid({ subscriptionStatus: "past_due" }), now)).toBe("overdue");
    expect(stageOf(paid({ stripeSubscriptionId: null }), now)).toBe("manual");
    expect(stageOf(paid({ subscriptionStatus: "canceled" }), now)).toBe("ended");
    expect(stageOf(fact(), now)).toBe("trial");
    // Aktionscode: Tarif-Umfang während der Testphase, noch kein Abo
    expect(stageOf(fact({ plan: "praxis" }), now)).toBe("trial");
    expect(stageOf(fact({ trialEndsAt: day(-1) }), now)).toBe("expired");
    expect(stageOf(fact({ plan: "free", subscriptionStatus: "none" }), now)).toBe("free");
  });
  it("Monatsumsatz: Listenpreis samt Zusatzplätzen, nur mit laufendem Stripe-Abo", () => {
    expect(mrrCents(paid(), now)).toBe(PLANS.praxis.priceCents + EXTRA_SEAT_CENTS);
    for (const p of [paid({ stripeSubscriptionId: null }), paid({ subscriptionStatus: "paused" }), paid({ subscriptionStatus: "canceled" }), fact({ plan: "praxis" }), fact()]) expect(mrrCents(p, now)).toBe(0);
  });
  it("zählt Intern und Demo nirgends mit und trennt gefährdeten Umsatz", () => {
    const a = analyze(
      [
        paid({ startedMonths: ["2027-01"], hasAppointment: true, hasInvoice: true }),
        paid({ cancelAtPeriodEnd: true, createdAt: day(-40) }),
        fact({ contractsOpen: true }),
        fact({ trialEndsAt: day(-3), createdAt: day(-40) }),
        paid({ excluded: true }),
      ],
      ["2026-12", "2027-01"], now, (d) => d.toISOString().slice(0, 7),
    );
    const price = PLANS.praxis.priceCents + EXTRA_SEAT_CENTS;
    expect(a).toMatchObject({ practices: 4, excluded: 1, mrrCents: 2 * price, mrrAtRiskCents: price, trialsDecided: 3, trialsBooked: 2 });
    expect(Object.values(a.stages).reduce((s, n) => s + n, 0)).toBe(4);
    expect(a.funnel.map((f) => f.count)).toEqual([4, 3, 1, 1, 2]);
    expect(a.months).toEqual([{ month: "2026-12", created: 2, started: 0, ended: 0 }, { month: "2027-01", created: 2, started: 1, ended: 0 }]);
  });
  it("Buchungsquote: auch später Gekündigte zählen als gebucht, laufende Testphasen und Handtarife nicht mit", () => {
    const a = analyze([paid({ subscriptionStatus: "canceled", startedMonths: ["2026-05"] }), fact(), paid({ stripeSubscriptionId: null }), fact({ trialEndsAt: day(-3) })], [], now, () => "");
    expect(a).toMatchObject({ trialsDecided: 2, trialsBooked: 1 });
  });
  it("Nachfassen: Dringendes zuerst, abgelaufene und unauffällige Praxen nicht", () => {
    expect(attention(fact(), now).hints).toEqual([]);
    expect(attention(fact({ trialEndsAt: day(-1), lastLoginAt: null, createdAt: day(-60) }), now).hints).toEqual([]);
    expect(attention(fact({ trialEndsAt: day(1) }), now).hints).toEqual(["Testphase endet in 1 Tag"]);
    expect(attention(fact({ contractsOpen: true, setupOpen: true, createdAt: day(-8), lastLoginAt: null }), now).hints).toEqual(["Verträge seit 8 Tagen offen", "noch nie angemeldet"]);
    const a = analyze([paid({ practiceName: "Ruhig", lastLoginAt: day(-30), createdAt: day(-90) }), paid({ practiceName: "Offen", subscriptionStatus: "past_due" })], [], now, () => "");
    expect(a.attention.map((x) => x.practiceName)).toEqual(["Offen", "Ruhig"]);
  });
});
