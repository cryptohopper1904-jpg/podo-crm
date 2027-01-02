import { describe, expect, it } from "vitest";
import { currentStep, mustGuide, nextStep, ONBOARDING_STEPS, onboardingPercent, type OnboardingProgress } from "./onboarding";
import { legalPending } from "./legal";

describe("Einrichtung neuer Praxen", () => {
  it("führt durch alle Schritte bis „Fertig“, der Merker guided zählt nicht als Schritt", () => {
    const p: OnboardingProgress = { guided: true };
    const seen: string[] = [];
    for (let s = currentStep(p); s.key !== "done"; s = currentStep(p)) {
      seen.push(s.key);
      p[s.key] = true;
    }
    expect(seen).toEqual(["view", "practice", "invoice", "hours", "services", "cash", "team", "import", "integrations", "tour"]);
    expect(onboardingPercent(p)).toBe(100);
    expect(onboardingPercent({ guided: true })).toBe(0);
    expect(nextStep("tour").key).toBe("done");
    expect(new Set(ONBOARDING_STEPS.map((s) => s.slug)).size).toBe(ONBOARDING_STEPS.length);
  });
  it("leitet nur neue Praxen hin: nicht im Bestand, nicht nach „Später“ und nicht nach „Fertig“", () => {
    expect(mustGuide({ guided: true, view: true })).toBe(true);
    for (const p of [undefined, null, {}, { view: true }, { guided: true, done: true }]) expect(mustGuide(p)).toBe(false);
  });
  it("Vertragssperre nur bei ausdrücklichem Merker", () => {
    expect(legalPending({ legalPending: true })).toBe(true);
    for (const s of [null, {}, { legalPending: "true" }, { legalPending: false }]) expect(legalPending(s)).toBe(false);
  });
});
