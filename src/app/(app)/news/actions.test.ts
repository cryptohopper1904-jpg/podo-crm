/** „Jetzt aktualisieren“ (News): Recht settings.manage, Drosselung je Praxis, kein Praxis-KI-Dienst (Sicherheitsprüfung M1). */
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
const seen = vi.hoisted(() => ({ permission: [] as unknown[], refreshArgs: [] as unknown[][], org: "11111111-1111-4111-8111-111111111111" }));
vi.mock("@/lib/auth/session", () => ({
  requireAuth: vi.fn(async (p?: string) => {
    seen.permission.push(p);
    return { organization: { id: seen.org }, user: { id: "u" } };
  }),
}));
vi.mock("@/server/news", () => ({
  refreshNews: vi.fn(async (...args: unknown[]) => {
    seen.refreshArgs.push(args);
    return { loaded: 3, relevant: 1, added: 1, removed: 0, errors: [] };
  }),
}));
import { refreshNewsAction } from "./actions";

describe("refreshNewsAction", () => {
  it("verlangt settings.manage, übergibt keine Praxis und drosselt", async () => {
    expect((await refreshNewsAction())?.ok).toContain("1 neue");
    expect(seen.permission).toEqual(["settings.manage"]);
    // kein Argument: weder Praxis-ID noch Praxis-KI-Dienst
    expect(seen.refreshArgs).toEqual([[]]);
    // zweite Praxis direkt danach: globale Sperre (alle Feeds wurden eben geladen)
    seen.org = "22222222-2222-4222-8222-222222222222";
    expect((await refreshNewsAction())?.error).toMatch(/gerade aktualisiert/);
    // dieselbe Praxis mehrfach: Sperre je Praxis
    seen.org = "11111111-1111-4111-8111-111111111111";
    await refreshNewsAction();
    expect((await refreshNewsAction())?.error).toMatch(/gerade erst aktualisiert/);
    expect(seen.refreshArgs).toHaveLength(1);
  });
});
