import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { LEGAL_REF_SECONDS, signLegalRef, verifyLegalRef } from "./legal-ref";

describe("Verweis auf Impressum/Datenschutzhinweise aus einem persönlichen Link", () => {
  const key = randomBytes(32);
  const org = "11111111-1111-4111-8111-111111111111";
  const now = Date.UTC(2026, 11, 24);

  it("gilt nur für die eigene Praxis, nur bis zum Ablauf und nur mit gültiger Signatur", () => {
    const ref = signLegalRef(org, { now, key });
    expect(ref).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(ref).not.toContain(org);
    expect(verifyLegalRef(org, ref, { now, key })).toBe(true);
    expect(verifyLegalRef("22222222-2222-4222-8222-222222222222", ref, { now, key })).toBe(false);
    expect(verifyLegalRef(org, ref, { now: now + LEGAL_REF_SECONDS * 1000, key })).toBe(false);
    expect(verifyLegalRef(org, ref, { now, key: randomBytes(32) })).toBe(false);
    const [exp, sig] = ref.split(".");
    expect(verifyLegalRef(org, `${Number(exp) + 60}.${sig}`, { now, key })).toBe(false);
    for (const bad of [null, "", "x", "1.2.3", `${exp}.`, "a".repeat(500)]) expect(verifyLegalRef(org, bad, { now, key })).toBe(false);
  });
});
