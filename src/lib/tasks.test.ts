import { describe, expect, it } from "vitest";
import { isIsoDate, taskDue } from "./tasks";

describe("Aufgaben: Fälligkeit", () => {
  it("ordnet relativ zu heute ein", () => {
    expect(taskDue(null, "2026-03-04")).toBe("none");
    expect(taskDue("2026-03-03", "2026-03-04")).toBe("overdue");
    expect(taskDue("2026-03-04", "2026-03-04")).toBe("today");
    expect(taskDue("2026-03-05", "2026-03-04")).toBe("later");
    expect(taskDue("2025-12-31", "2026-01-01")).toBe("overdue");
  });
  it("prüft Kalenderdaten", () => {
    expect(isIsoDate("2026-02-28")).toBe(true);
    expect(isIsoDate("2028-02-29")).toBe(true);
    expect(isIsoDate("2026-02-31")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("04.03.2026")).toBe(false);
    expect(isIsoDate(undefined)).toBe(false);
  });
});
