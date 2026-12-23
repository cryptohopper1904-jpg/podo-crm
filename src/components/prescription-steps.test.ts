import { describe, expect, it } from "vitest";
import { PRESCRIPTION_STEPS, prescriptionStep } from "./prescription-steps";
import { STATUS_LABEL } from "@/lib/rules/prescription";

describe("Weg der Verordnung", () => {
  it("jeder Schritt entspricht genau einem Status und heißt auch so", () => {
    const steps = (["open", "active", "completed", "billing_ready", "billed"] as const).map((s) => prescriptionStep(s));
    expect(steps).toEqual([1, 2, 3, 4, 5]);
    expect(PRESCRIPTION_STEPS.map((s) => s.text)).toEqual(["erfasst", STATUS_LABEL.active, STATUS_LABEL.completed, STATUS_LABEL.billing_ready, STATUS_LABEL.billed]);
  });
  it("„bezahlt“ ist kein Schritt (kein Status belegt eine Auszahlung)", () => {
    expect(PRESCRIPTION_STEPS.some((s) => /bezahlt/i.test(`${s.label} ${s.where}`))).toBe(false);
  });
});
