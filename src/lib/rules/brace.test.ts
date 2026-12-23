import { describe, expect, it } from "vitest";
import { braceEndProblem, checkBracePhotos } from "./brace";

describe("Spangen-Pflichtfotos", () => {
  it("verlangt Vorher-Foto beim Setzen", () => {
    expect(checkBracePhotos("set", []).ok).toBe(false);
    expect(checkBracePhotos("set", ["brace_before"]).ok).toBe(true);
  });
  it("akzeptiert Begründung statt Foto", () => {
    expect(checkBracePhotos("remove", [], "Kamera defekt, wird nachgereicht").ok).toBe(true);
    expect(checkBracePhotos("remove", [], "x").ok).toBe(false);
  });
  it("Kontrolle braucht kein Pflichtfoto", () => {
    expect(checkBracePhotos("check", []).ok).toBe(true);
  });
});

describe("Abschluss der Spange", () => {
  it("nicht vor dem Tag des Setzens; am selben Tag erlaubt", () => {
    expect(braceEndProblem("2026-12-18", "2026-12-17")).toMatch(/erst am 18\.12\.2026 gesetzt.*nicht am 17\.12\.2026/);
    expect(braceEndProblem("2026-12-18", "2026-12-18")).toBeNull();
    expect(braceEndProblem("2026-12-18", "2027-01-02")).toBeNull();
  });
});
