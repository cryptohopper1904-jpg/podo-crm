/** Webhook-Eingang: Fehlversuche je Anschluss gedrosselt (wie /api/voice), gültige Zustellungen unberührt. */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({ conn: null as null | Record<string, unknown>, stored: 0 }));
vi.mock("@/server/integrations", () => ({ loadConnection: vi.fn(async () => st.conn) }));
vi.mock("@/server/webhooks", () => ({
  bodyHash: () => "h",
  isUuid: (v: unknown) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v),
  processWebhookEvent: vi.fn(async () => undefined),
  storeWebhookEvent: vi.fn(async () => {
    st.stored++;
    return null;
  }),
}));
vi.mock("@/integrations/webhooks", () => ({ handleLexofficeWebhook: () => ({ externalId: "x" }), handleSumupWebhook: () => ({ externalId: "x" }) }));
import { NextRequest } from "next/server";
import { encryptSecret } from "@/lib/secrets";
import { GET, POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const TOKEN = "ein-zufaelliges-webhook-token-123";
const post = (ip: string, token: string | null, org = ORG) => {
  const url = new URL(`https://praxis.example/api/webhooks/sms?org=${org}`);
  if (token) url.searchParams.set("token", token);
  return POST(new NextRequest(url, { method: "POST", body: "{}", headers: { "content-type": "application/json", "x-forwarded-for": ip } }), { params: Promise.resolve({ provider: "sms" }) } as never);
};

describe("POST/GET /api/webhooks/[provider] – Drosselung der Fehlversuche", () => {
  beforeEach(() => {
    st.stored = 0;
    st.conn = { provider: "sms", status: "connected", config: {}, secretEnc: encryptSecret(JSON.stringify({ webhookToken: TOKEN }), ORG), organizationId: ORG };
  });

  it("30 Fehlversuche in 10 Minuten → danach 429, auch mit richtigem Token; anderer Anschluss unberührt", async () => {
    const ip = "198.51.100.200";
    for (let i = 0; i < 30; i++) expect((await post(ip, "falsch")).status).toBe(401);
    expect((await post(ip, "falsch")).status).toBe(429);
    expect((await post(ip, TOKEN)).status).toBe(429);
    expect(st.stored).toBe(0);
    expect((await post("198.51.100.201", TOKEN)).status).toBe(200);
    expect(st.stored).toBe(1);
  });

  it("gültige Zustellungen zählen nicht als Fehlversuch", async () => {
    const ip = "198.51.100.210";
    for (let i = 0; i < 60; i++) expect((await post(ip, TOKEN)).status).toBe(200);
  });

  it("fehlendes Token und die WhatsApp-Verifizierung zählen als Fehlversuch; ungültige Praxis-IDs teilen sich einen Eimer je Anschluss", async () => {
    const ip = "198.51.100.220";
    for (let i = 0; i < 20; i++) expect((await post(ip, null)).status).toBe(401);
    const get = () => GET(new NextRequest(`https://praxis.example/api/webhooks/whatsapp?org=${ORG}&hub.mode=subscribe&hub.verify_token=x`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ provider: "whatsapp" }) } as never);
    for (let i = 0; i < 10; i++) expect((await get()).status).toBe(401);
    expect((await get()).status).toBe(429);
    for (let i = 0; i < 30; i++) expect((await post(ip, TOKEN, `keine-uuid-${i}`)).status).toBe(401);
    expect((await post(ip, TOKEN, "keine-uuid")).status).toBe(429);
  });

  it("falsches Geheimnis einer Praxis sperrt die Zustellung an eine andere Praxis vom selben Anbieter-Anschluss nicht", async () => {
    const ip = "198.51.100.230";
    const OTHER = "22222222-2222-4222-8222-222222222222";
    for (let i = 0; i < 31; i++) await post(ip, "falsch", OTHER);
    expect((await post(ip, "falsch", OTHER)).status).toBe(429);
    expect((await post(ip, TOKEN)).status).toBe(200);
  });
});
