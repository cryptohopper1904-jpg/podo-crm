/** Drosselung der Online-Anamnese je Anschluss wie bei der Online-Buchung: IPv6 je /64, ohne IP kein gemeinsamer Eimer. */
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({ ip: null as string | null, userAgent: "a" }));
vi.mock("@/lib/auth/session", () => ({ requestMeta: async () => ({ ip: st.ip, userAgent: st.userAgent }) }));
vi.mock("@/server/anamnesis", () => ({ ONLINE_CONSENTS: [], submitOnlineAnamnesis: async () => ({ ok: false }) }));
import { generateLinkToken } from "@/lib/patient-link";
import { submitOnlineAnamnesisAction } from "./actions";

const send = async (token?: string) => {
  const f = new FormData();
  if (token) f.set("token", token);
  return (await submitOnlineAnamnesisAction(undefined, f))?.error ?? "";
};

describe("Online-Anamnese: Drosselung", () => {
  it("Praxis-WLAN: 40 Personen über einen Anschluss, auch mit Fehlversuchen, werden nicht gesperrt", async () => {
    st.ip = "192.0.2.50";
    for (let i = 0; i < 40; i++) expect(await send(generateLinkToken().token)).not.toMatch(/Zu viele/);
  });

  it("ein Link: höchstens zehn Versuche, auch über wechselnde Anschlüsse; andere Links nicht betroffen", async () => {
    const t = generateLinkToken().token;
    for (let i = 0; i < 10; i++) {
      st.ip = `198.51.100.${i}`;
      expect(await send(t)).not.toMatch(/Zu viele/);
    }
    st.ip = "198.51.100.99";
    expect(await send(t)).toMatch(/Zu viele/);
    expect(await send(generateLinkToken().token)).not.toMatch(/Zu viele/);
  });

  it("wechselnde Adressen im selben /64 zählen zusammen, ein anderes Netz nicht", async () => {
    for (let i = 0; i < 60; i++) {
      st.ip = `2001:db8:1:2::${(i + 1).toString(16)}`;
      expect(await send()).not.toMatch(/Zu viele/);
    }
    st.ip = "2001:db8:1:2:ffff::9";
    expect(await send()).toMatch(/Zu viele/);
    st.ip = "2001:db8:1:3::1";
    expect(await send()).not.toMatch(/Zu viele/);
  });

  it("ohne erkennbare Adresse sperrt ein Browser nicht alle anderen aus", async () => {
    st.ip = null;
    for (let i = 0; i < 40; i++) await send();
    expect(await send()).toMatch(/Zu viele/);
    st.userAgent = "b";
    expect(await send()).not.toMatch(/Zu viele/);
  });
});
