/** Antwortvorschlag: bei abgelehnter/widerrufener KI-Einwilligung der zugeordneten Person geht nichts an den KI-Dienst (M2). */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
const st = vi.hoisted(() => ({ consent: "none" as "none" | "granted" | "refused", patientId: "p1" as string | null, llmCalls: 0, audits: [] as string[] }));
const MSG = "44444444-4444-4444-8444-444444444444";
vi.mock("@/lib/auth/session", () => ({ requireAuth: vi.fn(async () => ({ organization: { id: "11111111-1111-4111-8111-111111111111" }, user: { id: "u1" } })) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async (a: { action: string }) => void st.audits.push(a.action)) }));
vi.mock("@/db", () => ({
  withOrg: vi.fn(async () => [{ id: MSG, patientId: st.patientId, channel: "email", status: "new", body: "Hallo" }]),
  db: { select: () => ({ from: () => ({ where: async () => [{ settings: { aiReplies: { enabled: true } } }] }) }) },
}));
vi.mock("@/lib/ai-replies", () => ({ aiReplySettings: () => ({ enabled: true }) }));
vi.mock("@/server/ai-consent", () => ({ AI_CONSENT_REFUSED_MESSAGE: "abgelehnt", AI_NO_PATIENT_MESSAGE: "zuerst zuordnen", aiProcessingConsent: vi.fn(async () => st.consent) }));
vi.mock("@/server/reply-suggestion", () => ({ replySuggestionInput: vi.fn(async () => ({ text: "Hallo", knownNames: [] })) }));
vi.mock("@/server/reply-context", () => ({ replyFacts: vi.fn(async () => ({ facts: [], practiceName: "Praxis" })) }));
vi.mock("@/server/integrations", () => ({
  adapterFor: vi.fn(async () => ({
    isMock: true,
    suggestReply: async () => {
      st.llmCalls++;
      return "Vorschlag";
    },
  })),
  logSync: vi.fn(async () => undefined),
}));
vi.mock("@/server/kim", () => ({ kimAdapterFor: vi.fn(), syncKimInbox: vi.fn() }));
vi.mock("@/server/messages", () => ({ matchPatientByAddress: vi.fn() }));
import { suggestReplyAction } from "./actions";

const form = () => {
  const f = new FormData();
  f.set("id", MSG);
  return f;
};

describe("suggestReplyAction – Einwilligung KI-Unterstützung", () => {
  beforeEach(() => {
    st.llmCalls = 0;
    st.audits = [];
    st.patientId = "p1";
  });
  it("abgelehnt/widerrufen → verständliche Meldung, kein KI-Aufruf", async () => {
    st.consent = "refused";
    expect(await suggestReplyAction(undefined, form())).toEqual({ error: "abgelehnt" });
    expect(st.llmCalls).toBe(0);
    expect(st.audits).toEqual(["ai.reply_suggestion_blocked"]);
  });
  it("keine Angabe oder Zustimmung → wie bisher", async () => {
    for (const c of ["none", "granted"] as const) {
      st.consent = c;
      expect((await suggestReplyAction(undefined, form()))?.ok).toBeTruthy();
    }
    expect(st.llmCalls).toBe(2);
  });
  it("Nachricht ohne zugeordnete Person: Ablehnung nicht erkennbar → verständliche Meldung, kein KI-Aufruf", async () => {
    st.consent = "granted";
    st.patientId = null;
    expect(await suggestReplyAction(undefined, form())).toEqual({ error: "zuerst zuordnen" });
    expect(st.llmCalls).toBe(0);
  });
});
