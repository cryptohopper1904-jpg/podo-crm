/** Support-Modus: Wer Zahlungen empfängt, wird nicht geändert (Bankverbindung, Steuer, IK, Praxis-/Rechnungsname, Mahntexte). */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
const st = vi.hoisted(() => ({ support: true, writes: [] as Record<string, unknown>[], org: {} as Record<string, unknown> }));
vi.mock("@/db", () => {
  const chain = {
    select: () => ({ from: () => ({ where: async () => [st.org] }) }),
    update: () => ({ set: (v: Record<string, unknown>) => ({ where: async () => void st.writes.push(v) }) }),
  };
  return { db: chain, withOrg: async (_: string, fn: (tx: unknown) => unknown) => fn(chain) };
});
vi.mock("@/lib/auth/session", () => ({
  requireAuth: vi.fn(async () => ({ organization: { id: "o1", ...st.org }, user: { id: "u1" }, billing: { plan: "praxis", seats: 5 }, ...(st.support ? { support: { grantId: "g1" } } : {}) })),
  revokeUserSessions: vi.fn(),
}));
vi.mock("@/server/billing", () => ({ usedSeats: vi.fn(async () => 1) }));
vi.mock("@/server/invites", () => ({ INVITE_OK: "", inviteMember: vi.fn(), revokeInvite: vi.fn() }));

import { SUPPORT_PAYEE_MESSAGE } from "@/integrations/support-guard";
import { applyGkvSuggestionAction, saveBankTaxAction, saveDunningSettingsAction, saveGkvMasterDataAction, savePracticeAction } from "./actions";

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const practice = { name: "Testpraxis Fuß", legalName: "Erika Muster", smallBusiness: "on", state: "BE" };

describe("Support-Zugang: Zahlungsempfänger", () => {
  beforeEach(() => {
    st.support = true;
    st.writes = [];
    st.org = { name: "Testpraxis Fuß", legalName: "Erika Muster", smallBusiness: true, settings: {}, country: "DE" };
  });

  for (const [name, action] of [["Bankverbindung/Steuer", saveBankTaxAction], ["Kassenzulassung/IK", saveGkvMasterDataAction], ["IK aus dem Import", applyGkvSuggestionAction], ["Mahnwesen", saveDunningSettingsAction]] as const) {
    it(`${name}: abgelehnt, nichts gespeichert`, async () => {
      expect(await action(undefined, form({ bankName: "Andere Bank", taxNumber: "1" }))).toEqual({ error: SUPPORT_PAYEE_MESSAGE });
      expect(st.writes).toEqual([]);
    });
  }

  it("Bankverbindung/Steuer: die Praxis selbst darf speichern", async () => {
    st.support = false;
    expect(await saveBankTaxAction(undefined, form({ bankName: "Testbank" }))).toMatchObject({ ok: expect.any(String) });
    expect(st.writes).toHaveLength(1);
  });

  it("Praxisdaten: Name, Rechnungsname und Kleinunternehmer-Status bleiben, der Rest ist erlaubt", async () => {
    const base = { ...practice, city: "Berlin" };
    const { smallBusiness, ...noSmall } = base;
    expect(smallBusiness).toBe("on");
    for (const f of [{ ...base, name: "Andere Praxis" }, { ...base, legalName: "Andere Person" }, noSmall]) {
      expect(await savePracticeAction(undefined, form(f))).toEqual({ error: SUPPORT_PAYEE_MESSAGE });
    }
    expect(st.writes).toEqual([]);
    const ok = await savePracticeAction(undefined, form(base));
    expect(ok?.error).toBeUndefined();
    expect(st.writes).toHaveLength(1);
  });
});
