/** Einwilligung „KI-Unterstützung“ (Sicherheitsprüfung M2): der letzte Eintrag zählt, je Praxis getrennt. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("aiProcessingConsent (DB)", () => {
  const fx = fixtures(TEST_DB ?? "");
  let mod: typeof import("./ai-consent");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    mod = await import("./ai-consent");
  });
  afterAll(async () => {
    await fx.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("keine Angabe → none; Zustimmung → granted; Widerruf danach → refused; erneute Zustimmung → granted", async () => {
    const org = await fx.org();
    const p = await fx.patient(org);
    expect(await mod.aiProcessingConsent(org, p)).toBe("none");
    // andere Einwilligungsarten zählen nicht
    await fx.consent(org, p, "whatsapp", false);
    expect(await mod.aiProcessingConsent(org, p)).toBe("none");
    const at = (min: number) => new Date(Date.now() - min * 60_000);
    const add = (granted: boolean, min: number) =>
      fx.asOrg(org, (c) => c.query("insert into consents (organization_id, patient_id, type, granted, recorded_at) values ($1,$2,'ai_processing',$3,$4)", [org, p, granted, at(min)]));
    await add(true, 30);
    expect(await mod.aiProcessingConsent(org, p)).toBe("granted");
    await add(false, 20);
    expect(await mod.aiProcessingConsent(org, p)).toBe("refused");
    await add(true, 10);
    expect(await mod.aiProcessingConsent(org, p)).toBe("granted");
  });

  it("Ablehnung in Praxis A gilt nicht für eine Person in Praxis B", async () => {
    const a = await fx.org();
    const b = await fx.org();
    const pa = await fx.patient(a);
    const pb = await fx.patient(b);
    await fx.consent(a, pa, "ai_processing", false);
    expect(await mod.aiProcessingConsent(a, pa)).toBe("refused");
    expect(await mod.aiProcessingConsent(b, pb)).toBe("none");
    // fremde Person im falschen Praxis-Kontext: nichts sichtbar
    expect(await mod.aiProcessingConsent(b, pa)).toBe("none");
  });
});
