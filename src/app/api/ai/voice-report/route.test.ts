/** Sprachbericht: bei abgelehnter/widerrufener KI-Einwilligung geht nichts an Transkription oder KI (Sicherheitsprüfung M2). */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({ consent: "none" as "none" | "granted" | "refused", adapters: 0, audits: [] as string[], user: "u1" }));
vi.mock("@/lib/auth/session", () => ({
  getAuth: vi.fn(async () => ({ organization: { id: "11111111-1111-4111-8111-111111111111" }, user: { id: st.user }, can: () => true })),
}));
vi.mock("@/db", () => ({ withOrg: vi.fn(async () => [{ firstName: "Erika", lastName: "Muster", extra: {} }]) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async (a: { action: string }) => void st.audits.push(a.action)) }));
vi.mock("@/server/ai-consent", () => ({ AI_CONSENT_REFUSED_MESSAGE: "abgelehnt", aiProcessingConsent: vi.fn(async () => st.consent) }));
vi.mock("@/server/integrations", () => ({
  adapterFor: vi.fn(async () => {
    st.adapters++;
    return { isMock: true };
  }),
  logSync: vi.fn(async () => undefined),
  processingApproved: vi.fn(async () => true),
}));
import { NextRequest } from "next/server";
import { POST } from "./route";

const PATIENT = "33333333-3333-4333-8333-333333333333";
function req(patient = true) {
  const f = new FormData();
  f.set("audio", new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }), "a.webm");
  if (patient) f.set("patientId", PATIENT);
  return POST(new NextRequest("https://praxis.example/api/ai/voice-report", { method: "POST", body: f }));
}

describe("POST /api/ai/voice-report – Einwilligung und Drosselung", () => {
  beforeEach(() => {
    st.adapters = 0;
    st.audits = [];
    st.user = `u-${Math.random()}`;
  });

  it("abgelehnt/widerrufen → 409 mit verständlicher Meldung, kein KI-Dienst", async () => {
    st.consent = "refused";
    const res = await req();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("abgelehnt");
    expect(st.adapters).toBe(0);
    expect(st.audits).toEqual(["ai.voice_report_blocked"]);
  });

  it("keine Angabe oder Zustimmung → wie bisher", async () => {
    for (const c of ["none", "granted"] as const) {
      st.consent = c;
      expect((await req()).status).toBe(200);
    }
    expect(st.adapters).toBe(4);
  });

  it("ohne Person → 400 mit verständlicher Meldung, kein KI-Dienst (Ablehnung wäre nicht erkennbar)", async () => {
    st.consent = "none";
    const res = await req(false);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Person auswählen/);
    expect(st.adapters).toBe(0);
  });

  it("Drosselung je Benutzer: 10 in 10 Minuten, andere Benutzer unberührt", async () => {
    st.consent = "none";
    st.user = "viel";
    for (let i = 0; i < 10; i++) expect((await req()).status).toBe(200);
    expect((await req()).status).toBe(429);
    st.user = "anders";
    expect((await req()).status).toBe(200);
  });
});
