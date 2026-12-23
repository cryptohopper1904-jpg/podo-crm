import { describe, expect, it } from "vitest";
import { setupTokenRejected } from "./setup-token";

describe("Einrichtungs-Code (zeitkonstant, fail closed)", () => {
  it("gesetzter Code: nur exakt derselbe Wert passt", () => {
    expect(setupTokenRejected("abc123def456ghij", "abc123def456ghij", "production")).toBe(false);
    for (const bad of ["abc123def456ghiJ", "abc123def456ghi", "abc123def456ghij ", "", undefined, null]) expect(setupTokenRejected(bad, "abc123def456ghij", "production"), String(bad)).toBe(true);
  });
  it("ohne Code: in Produktion abgelehnt, in der Entwicklung erlaubt", () => {
    expect(setupTokenRejected("egal", undefined, "production")).toBe(true);
    expect(setupTokenRejected("", "", "production")).toBe(true);
    expect(setupTokenRejected(undefined, undefined, "development")).toBe(false);
  });
});
