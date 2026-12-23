import { describe, expect, it } from "vitest";
import { SUPPORT_TARGET_MESSAGE, supportTargetProblem } from "./support-guard";

describe("Support-Zugang: Ziele von Schnittstellen nicht änderbar", () => {
  const old = { smtpHost: "smtp.praxis.example", smtpPort: "587", baseUrl: "https://api.anbieter.example", model: "a" };
  it("Ziel-Adressen und Webhook-Token sind im Support-Modus gesperrt", () => {
    for (const patch of [{ smtpHost: "smtp.angreifer.example" }, { baseUrl: "https://angreifer.example" }, { smtpPort: "2525" }, { imapHost: "imap.x.example" }, { pop3Host: "pop.x.example" }, { baseUrl: undefined }]) {
      expect(supportTargetProblem({ support: true, oldConfig: old, config: { ...old, ...patch }, rotateWebhookToken: false }), JSON.stringify(patch)).toBe(SUPPORT_TARGET_MESSAGE);
    }
    expect(supportTargetProblem({ support: true, oldConfig: old, config: old, rotateWebhookToken: true })).toBe(SUPPORT_TARGET_MESSAGE);
  });
  it("übrige Einstellungen bleiben für den Support änderbar; die Praxis selbst darf alles", () => {
    expect(supportTargetProblem({ support: true, oldConfig: old, config: { ...old, model: "b", fromAddress: "x@praxis.example" }, rotateWebhookToken: false })).toBeNull();
    expect(supportTargetProblem({ support: false, oldConfig: old, config: { ...old, smtpHost: "neu.example" }, rotateWebhookToken: true })).toBeNull();
  });
});
