import { describe, expect, it } from "vitest";
import { consentVersion, declinedConsents, RECALL_CONSENT_TEXT, silentWithdrawals } from "./consents";

const row = (type: string, granted: boolean, day: number, via: string | null = "praxis") => ({ type, granted, via, recordedAt: new Date(Date.UTC(2026, 0, day)) });

describe("Einwilligungen", () => {
  it("ausdrückliches Nein: letzter Stand „nein“, aber nicht aus dem früheren Online-Bogen (leeres Kästchen)", () => {
    expect([...declinedConsents([row("sms_reminders", true, 1), row("sms_reminders", false, 2)])]).toEqual(["sms_reminders"]);
    expect(declinedConsents([row("sms_reminders", false, 1), row("sms_reminders", true, 2)]).size).toBe(0);
    expect(declinedConsents([row("sms_reminders", false, 1, "online-anamnese")]).size).toBe(0);
    // echtes Nein in der Praxis, danach leeres Kästchen: bleibt ein Nein
    expect([...declinedConsents([row("sms_reminders", false, 1), row("sms_reminders", false, 2, "online-anamnese")])]).toEqual(["sms_reminders"]);
  });

  it("möglicher stiller Widerruf: „ja“, danach „nein“ nur aus dem Online-Bogen", () => {
    expect(silentWithdrawals([row("sms_reminders", false, 3, "online-anamnese"), row("sms_reminders", true, 1)])).toEqual(["sms_reminders"]);
    expect(silentWithdrawals([row("sms_reminders", true, 1), row("sms_reminders", false, 2, "online-anamnese"), row("sms_reminders", false, 3, "online-anamnese")])).toEqual(["sms_reminders"]);
    // nie zugestimmt, in der Praxis widerrufen oder danach geklärt
    expect(silentWithdrawals([row("sms_reminders", false, 1, "online-anamnese")])).toEqual([]);
    expect(silentWithdrawals([row("sms_reminders", true, 1), row("sms_reminders", false, 2), row("sms_reminders", false, 3, "online-anamnese")])).toEqual([]);
    expect(silentWithdrawals([row("sms_reminders", true, 1), row("sms_reminders", false, 2, "online-anamnese"), row("sms_reminders", true, 3)])).toEqual([]);
    expect(silentWithdrawals([row("sms_reminders", true, 1), row("sms_reminders", false, 2, "online-anamnese"), row("sms_reminders", false, 3)])).toEqual([]);
  });

  it("Wortlaut nennt Freiwilligkeit und Widerruf und hat eine eigene, neue Version", () => {
    expect(RECALL_CONSENT_TEXT).toContain("Freiwillig, jederzeit widerrufbar.");
    expect(consentVersion("recall_notices", "1")).toBe("folgetermine-2026-12-b");
    expect(consentVersion("sms_reminders", "1")).toBe("1");
  });
});
