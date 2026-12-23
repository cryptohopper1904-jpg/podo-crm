import { describe, expect, it } from "vitest";
import { PROVIDER_CATALOG } from "./catalog";
import { SUPPORT_EDITABLE_CONFIG_KEYS, SUPPORT_TARGET_MESSAGE, supportTargetProblem } from "./support-guard";

const same = { secretChanged: false, rotateWebhookToken: false };

describe("Support-Zugang: Geheimnisse und Ziele von Schnittstellen nicht änderbar", () => {
  const old = { smtpHost: "smtp.praxis.example", smtpPort: "587", baseUrl: "https://api.anbieter.example", model: "a" };
  it("Ziel-Adressen, Webhook-Token und jedes Geheimnis sind im Support-Modus gesperrt", () => {
    for (const patch of [{ smtpHost: "smtp.angreifer.example" }, { baseUrl: "https://angreifer.example" }, { smtpPort: "2525" }, { imapHost: "imap.x.example" }, { pop3Host: "pop.x.example" }, { baseUrl: undefined }]) {
      expect(supportTargetProblem({ support: true, oldConfig: old, config: { ...old, ...patch }, ...same }), JSON.stringify(patch)).toBe(SUPPORT_TARGET_MESSAGE);
    }
    expect(supportTargetProblem({ support: true, oldConfig: old, config: old, ...same, rotateWebhookToken: true })).toBe(SUPPORT_TARGET_MESSAGE);
    expect(supportTargetProblem({ support: true, oldConfig: old, config: old, ...same, secretChanged: true })).toBe(SUPPORT_TARGET_MESSAGE);
  });
  it("jedes Konfigurationsfeld des Katalogs außer Modell und SMS-Absendername ist gesperrt (u. a. merchantCode, phoneNumberId, verifyToken)", () => {
    const fields = [...new Set(PROVIDER_CATALOG.flatMap((p) => p.configFields.map((f) => f.name)))];
    expect(fields).toEqual(expect.arrayContaining(["merchantCode", "phoneNumberId", "verifyToken", "readerId", "fromAddress"]));
    const editable = fields.filter((f) => supportTargetProblem({ support: true, oldConfig: { [f]: "alt" }, config: { [f]: "neu" }, ...same }) === null);
    expect(editable.sort()).toEqual([...SUPPORT_EDITABLE_CONFIG_KEYS].sort());
  });
  it("übrige Einstellungen bleiben für den Support änderbar; die Praxis selbst darf alles", () => {
    expect(supportTargetProblem({ support: true, oldConfig: old, config: { ...old, model: "b" }, ...same })).toBeNull();
    expect(supportTargetProblem({ support: false, oldConfig: old, config: { ...old, smtpHost: "neu.example" }, secretChanged: true, rotateWebhookToken: true })).toBeNull();
  });
});
