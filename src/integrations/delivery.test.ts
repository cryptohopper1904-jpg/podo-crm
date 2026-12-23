import { describe, expect, it } from "vitest";
import { deliveryUnclear } from "./delivery";
import { IntegrationHttpError, IntegrationNotConfiguredError } from "./errors";
import { toMailError } from "./mail/mail";
import { SmsAdapter, WhatsAppAdapter } from "./messaging/messaging";

const err = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error("x"), { code, ...extra });
const fetchFailed = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: err(code) });
const sms = { channel: "sms", to: "+491700000000", body: "Hallo" } as never;

describe("Ausgang eines fehlgeschlagenen Versands", () => {
  it("sicher nicht übergeben → darf wiederholt werden", () => {
    for (const e of [
      new Error("irgendwas"),
      new IntegrationNotConfiguredError("sms"),
      new IntegrationHttpError("sms", 401, "", "POST", "/sms"),
      fetchFailed("ECONNREFUSED"),
      fetchFailed("ENOTFOUND"),
      fetchFailed("UND_ERR_CONNECT_TIMEOUT"),
      toMailError(err("EAUTH", { responseCode: 535 })),
      toMailError(err("EENVELOPE", { responseCode: 550 })),
      toMailError(err("ETIMEDOUT", { timeoutType: "CONNECT_TIMEOUT" })),
      toMailError(err("ESOCKET", { originalCode: "ECONNREFUSED" })),
      toMailError(err("ECONNECTION", { responseCode: 421 })),
    ])
      expect(deliveryUnclear(e), String(e)).toBe(false);
  });
  it("womöglich schon übergeben → nicht wiederholen", () => {
    for (const e of [
      new DOMException("timeout", "TimeoutError"),
      fetchFailed("ECONNRESET"),
      fetchFailed("UND_ERR_HEADERS_TIMEOUT"),
      new IntegrationHttpError("sms", 504, "", "POST", "/sms"),
      toMailError(err("ETIMEDOUT", { timeoutType: "SOCKET_TIMEOUT" })),
      toMailError(err("ECONNECTION")),
      toMailError(err("ESOCKET", { originalCode: "ECONNRESET" })),
    ])
      expect(deliveryUnclear(e), String(e)).toBe(true);
  });
  it("SMS: bei 504 kein zweiter Versand innerhalb desselben Aufrufs", async () => {
    let n = 0;
    const port = new SmsAdapter({ apiKey: "test", fetch: async () => (n++, new Response("", { status: 504 })) });
    await expect(port.send(sms)).rejects.toBeInstanceOf(IntegrationHttpError);
    expect(n).toBe(1);
  });
  it("angenommen, aber Antwort nicht lesbar bzw. ohne Kennung → unklar", async () => {
    const s = new SmsAdapter({ apiKey: "test", fetch: async () => new Response("<html>", { status: 200 }) });
    expect(deliveryUnclear(await s.send(sms).catch((e) => e))).toBe(true);
    const w = new WhatsAppAdapter({ accessToken: "test", phoneNumberId: "1", fetch: async () => new Response("{}", { status: 200 }) });
    expect(deliveryUnclear(await w.send(sms).catch((e) => e))).toBe(true);
  });
});
