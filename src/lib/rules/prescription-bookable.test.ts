import { describe, expect, it } from "vitest";
import { bookability, bookableOn, type BackdatablePrescription } from "./prescription-bookable";

const vo: BackdatablePrescription = {
  id: "v", issuedAt: "2026-10-26", urgent: false, units: 2, status: "active", expiredReason: null, diagnosisGroup: "DF", frequency: "1x alle 4-6 Wochen",
  startBy: "2026-11-23", reopenedAt: null, rulesVersion: null, importedOn: null, dates: ["2026-11-05"],
};
const today = "2026-12-15";
const reason = (o: Partial<BackdatablePrescription>, day = today) => (bookability({ ...vo, ...o }, day, today) as { reason?: string }).reason;

describe("bookability: Grund, warum eine Verordnung am Tag nicht buchbar ist", () => {
  it("nennt Ausstellungsdatum, Einheiten, Status und Frist", () => {
    expect(reason({}, "2026-10-25")).toMatch(/vor dem Ausstellungsdatum der Verordnung \(26\.10\.2026\)/);
    expect(reason({ dates: ["2026-11-05", "2026-12-01"] })).toMatch(/Alle 2 Einheiten/);
    expect(reason({ status: "cancelled" })).toMatch(/storniert/i);
    expect(reason({ status: "open", dates: [] })).toMatch(/bis 23\.11\.2026 beginnen/);
    expect(reason({ issuedAt: "2026-08-01", startBy: "2026-08-29", dates: ["2026-08-10"] })).toMatch(/mehr als 12 Wochen/);
    expect(reason({})).toBeUndefined();
    expect(bookableOn(vo, "2026-10-25", today)).toBeNull();
    expect(bookableOn(vo, today, today)).toMatchObject({ remaining: 1 });
  });
});
