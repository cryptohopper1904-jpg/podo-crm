/** Einladung beantworten: Das Protokoll der Praxis nennt die Mitgliedschaft; bei Ablehnung weder Person noch IP-Adresse. */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/db", () => ({ db: {}, withOrg: vi.fn() }));
vi.mock("@/lib/auth/session", async () => ({
  getSession: vi.fn(async () => ({ user: { id: "fremde-person", mustChangePassword: false }, session: { id: "s1", verified: true, organizationId: "o-eigene" } })),
  destroySession: vi.fn(),
  rotateSession: vi.fn(async () => true),
}));
vi.mock("@/server/invites", () => ({ respondToInvite: vi.fn(async () => ({ organizationId: "o-einladend", role: "therapist", accountDeleted: false })) }));

import { audit } from "@/lib/audit";
import { respondInviteAction } from "./actions";

const ID = "3f0c2a52-7d57-4c39-9a53-0c1f6c0f0a11";
const answer = async (a: string) => {
  const f = new FormData();
  f.set("id", ID);
  f.set("answer", a);
  await expect(respondInviteAction(f)).rejects.toThrow(/redirect:/);
  return vi.mocked(audit).mock.calls.at(-1)![0];
};

describe("respondInviteAction: Protokoll", () => {
  beforeEach(() => vi.mocked(audit).mockClear());
  it("abgelehnt: ohne Benutzer-ID und IP", async () => {
    const e = await answer("decline");
    expect(e).toMatchObject({ organizationId: "o-einladend", userId: null, action: "member.invite_declined", entity: "membership", entityId: ID, withoutIp: true });
    expect(JSON.stringify(e)).not.toContain("fremde-person");
  });
  it("angenommen: die Person gehört jetzt zum Team", async () => {
    expect(await answer("accept")).toMatchObject({ userId: "fremde-person", action: "member.invite_accepted", entity: "membership", entityId: ID, withoutIp: false });
  });
});
