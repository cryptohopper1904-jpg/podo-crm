/** Öffentliche Buchung: Drosselung je Anschluss (clientKey) und zusätzlich je Praxis (AppSec, Punkt 9). */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({ ip: "198.51.100.1" as string | null, ua: "UA", slotChecks: 0, slug: "praxis-a", slotOk: false, booked: 0 }));
vi.mock("@/lib/auth/session", () => ({ requestMeta: vi.fn(async () => ({ ip: st.ip, userAgent: st.ua })) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/db", () => ({
  db: { select: () => ({ from: () => ({ where: async () => [{ id: ({ "praxis-a": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "praxis-b": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" } as Record<string, string>)[st.slug] ?? "cccccccc-cccc-4ccc-8ccc-cccccccccccc", slug: st.slug }] }) }) },
  // Terminprüfung bestanden → Buchung (hier ohne Datenbank: nur zählen)
  withOrg: vi.fn(async () => {
    st.booked++;
    return { ok: true, appointmentId: "a1" };
  }),
}));
vi.mock("@/server/portal-booking", () => ({
  publicBookingAvailable: vi.fn(async () => true),
  checkPublicSlot: vi.fn(async () => {
    st.slotChecks++;
    return st.slotOk ? { ok: true, service: { id: "s1", name: "Fußpflege", durationMin: 30 }, cfg: {} } : { ok: false, error: "kein Termin" };
  }),
  clashes: vi.fn(),
  lockBooking: vi.fn(),
  overDayLimit: vi.fn(),
}));
import { bookAction } from "./actions";

const form = () => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ slug: st.slug, serviceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", date: "2027-01-11", time: "09:00", firstName: "Erika", lastName: "Muster", phone: "030 123456", noShow: "on" })) f.set(k, v);
  return f;
};
const TOO_MANY = /Zu viele Anfragen/;

describe("bookAction – Drosselung", () => {
  beforeEach(() => {
    st.slotChecks = 0;
    st.slotOk = false;
    st.booked = 0;
  });

  it("je Anschluss 5 pro Stunde; IPv6 zählt je /64; ohne IP eigener Eimer je User-Agent mit halbem Limit", async () => {
    st.ip = "198.51.100.10";
    for (let i = 0; i < 5; i++) expect((await bookAction(undefined, form()))?.error).toBe("kein Termin");
    expect((await bookAction(undefined, form()))?.error).toMatch(TOO_MANY);
    // wechselnde Adressen im selben /64 helfen nicht
    for (let i = 0; i < 5; i++) {
      st.ip = `2001:db8:1:2::${i + 1}`;
      expect((await bookAction(undefined, form()))?.error).toBe("kein Termin");
    }
    st.ip = "2001:db8:1:2:ffff::9";
    expect((await bookAction(undefined, form()))?.error).toMatch(TOO_MANY);
    // ohne IP: kein gemeinsamer „unbekannt“-Eimer – je User-Agent, halbes Limit (2)
    st.ip = null;
    st.ua = "Agent-1";
    expect((await bookAction(undefined, form()))?.error).toBe("kein Termin");
    expect((await bookAction(undefined, form()))?.error).toBe("kein Termin");
    expect((await bookAction(undefined, form()))?.error).toMatch(TOO_MANY);
    st.ua = "Agent-2";
    expect((await bookAction(undefined, form()))?.error).toBe("kein Termin");
  });

  it("je Praxis 30 Buchungen pro Stunde über alle Anschlüsse; andere Praxis unberührt", async () => {
    st.slug = "praxis-b";
    st.slotOk = true;
    for (let i = 0; i < 40; i++) {
      st.ip = `203.0.113.${i + 1}`;
      await bookAction(undefined, form());
    }
    expect(st.booked).toBe(30);
    // danach endet die Anfrage schon vor der Terminprüfung
    st.slotChecks = 0;
    st.ip = "203.0.113.200";
    expect((await bookAction(undefined, form()))?.error).toMatch(TOO_MANY);
    expect(st.slotChecks).toBe(0);
    st.slug = "praxis-a";
    st.ip = "203.0.113.201";
    expect((await bookAction(undefined, form()))?.ok).toBeTruthy();
  });

  it("abgelehnte Zeiten zählen nicht: 40 Anfragen mit erfundenen Terminen sperren die Praxis nicht", async () => {
    st.slug = "praxis-c";
    for (let i = 0; i < 40; i++) {
      st.ip = `192.0.2.${i + 1}`;
      expect((await bookAction(undefined, form()))?.error).toBe("kein Termin");
    }
    st.slotOk = true;
    st.ip = "192.0.2.200";
    expect((await bookAction(undefined, form()))?.ok).toBeTruthy();
  });
});
