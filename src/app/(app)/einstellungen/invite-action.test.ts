/** inviteMemberAction: gleiche Antwort für neues und bestehendes Konto, Startpasswort wird immer geprüft (keine Konto-Enumeration). */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/db", () => ({ db: {}, withOrg: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  requireAuth: vi.fn(async () => ({ organization: { id: "o1" }, user: { id: "u1" }, billing: { plan: "praxis", seats: 5 } })),
  revokeUserSessions: vi.fn(),
}));
vi.mock("@/server/billing", () => ({ usedSeats: vi.fn(async () => 1) }));
const st = vi.hoisted(() => ({ calls: [] as { email: string }[] }));
vi.mock("@/server/invites", () => ({
  INVITE_OK: "Einladung angelegt.",
  inviteMember: vi.fn(async (_org: string, input: { email: string }) => {
    st.calls.push(input);
    // „vorhanden@…“ steht für ein bestehendes Konto, alles andere für ein neues – das Ergebnis ist gleich
    return { ok: true, userId: input.email.startsWith("vorhanden") ? "alt" : "neu", membershipId: `m-${st.calls.length}` };
  }),
  revokeInvite: vi.fn(async () => ({ userId: "alt" })),
}));

const form = (email: string, password: string) => {
  const f = new FormData();
  f.set("name", "Erika Muster");
  f.set("email", email);
  f.set("role", "therapist");
  f.set("password", password);
  return f;
};

describe("inviteMemberAction", () => {
  beforeEach(() => {
    st.calls = [];
  });
  it("neues und bestehendes Konto: identische Antwort", async () => {
    const { inviteMemberAction } = await import("./actions");
    const a = await inviteMemberAction(undefined, form("neu@example.org", "ein-langes-startpasswort"));
    const b = await inviteMemberAction(undefined, form("vorhanden@example.org", "ein-langes-startpasswort"));
    expect(a).toEqual({ ok: "Einladung angelegt." });
    expect(b).toEqual(a);
  });
  it("Protokoll nennt die Mitgliedschaft, nie die Benutzer-ID der eingeladenen Person", async () => {
    const { inviteMemberAction, revokeInviteAction } = await import("./actions");
    const { audit } = await import("@/lib/audit");
    vi.mocked(audit).mockClear();
    await inviteMemberAction(undefined, form("vorhanden@example.org", "ein-langes-startpasswort"));
    const f = new FormData();
    const id = "3f0c2a52-7d57-4c39-9a53-0c1f6c0f0a11";
    for (const k of ["membershipId", "id"]) f.set(k, id);
    await revokeInviteAction(f);
    const entries = vi.mocked(audit).mock.calls.map((c) => c[0]);
    expect(entries).toEqual([
      expect.objectContaining({ action: "member.invite", entity: "membership", entityId: "m-1" }),
      expect.objectContaining({ action: "member.invite_revoked", entity: "membership", entityId: id }),
    ]);
    expect(JSON.stringify(entries)).not.toContain("alt");
  });
  it("schwaches oder fehlendes Startpasswort wird immer abgelehnt – ohne nach dem Konto zu sehen", async () => {
    const { inviteMemberAction } = await import("./actions");
    for (const email of ["neu@example.org", "vorhanden@example.org"]) {
      const r = await inviteMemberAction(undefined, form(email, ""));
      expect(r?.error).toMatch(/^Startpasswort:/);
    }
    expect(st.calls).toEqual([]);
  });
});
