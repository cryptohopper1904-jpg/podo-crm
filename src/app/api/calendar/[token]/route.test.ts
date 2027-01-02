/**
 * Kalender-Abo-Link (Sicherheitsprüfung M3): gültig nur mit der aktuellen Zufallskomponente der Person; alter Link
 * (vor Migration 0074) und verworfene Links → 404; nur ungültige Anfragen werden je Anschluss gedrosselt.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({ nonce: null as string | null, orgs: [] as { id: string; role: string }[] }));
vi.mock("@/db", () => {
  const sel = (rows: () => unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const k of ["from", "innerJoin", "leftJoin", "where"]) c[k] = () => c;
    c.limit = async () => rows();
    c.then = (ok: (v: unknown[]) => unknown) => Promise.resolve(rows()).then(ok);
    return c;
  };
  return {
    db: { select: (shape: Record<string, unknown>) => sel(() => ("nonce" in shape ? [{ nonce: st.nonce }] : st.orgs)) },
    withOrg: vi.fn(async () => undefined),
  };
});
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { calendarToken, newCalendarNonce } from "@/lib/calendar-token";
import { loadKey } from "@/lib/crypto";
import { GET } from "./route";

const UID = "11111111-2222-4333-8444-555555555555";
let n = 0;
const call = (token: string, ip = `10.1.0.${++n % 250}`) =>
  GET(new NextRequest(`https://praxis.example/api/calendar/${token}`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ token }) } as never);

describe("GET /api/calendar/[token]", () => {
  beforeEach(() => {
    st.nonce = newCalendarNonce();
    st.orgs = [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", role: "owner" }];
  });

  it("gültiger Link → Kalender", async () => {
    const res = await call(`${calendarToken(UID, st.nonce!)}.ics`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
  });

  it("„Link neu erzeugen“ und Verwerfen machen den alten Link ungültig", async () => {
    const old = calendarToken(UID, st.nonce!);
    st.nonce = newCalendarNonce();
    expect((await call(old)).status).toBe(404);
    st.nonce = null;
    expect((await call(old)).status).toBe(404);
  });

  it("Link aus der Zeit vor der Umstellung (HMAC nur über die Benutzer-ID) → 404", async () => {
    const legacy = `${UID}.${createHmac("sha256", loadKey()).update(`calendar:${UID}`).digest("base64url")}`;
    expect((await call(legacy)).status).toBe(404);
    st.nonce = null;
    expect((await call(`${legacy}.ics`)).status).toBe(404);
  });

  it.each(["therapist", "reception", "trainee", "accountant"])("nach Rollenwechsel zu %s → 404", async (role) => {
    st.orgs = [{ ...st.orgs[0], role }];
    expect((await call(calendarToken(UID, st.nonce!))).status).toBe(404);
  });

  it("ohne aktive Mitgliedschaft (gesperrt) → 404", async () => {
    st.orgs = [];
    expect((await call(calendarToken(UID, st.nonce!))).status).toBe(404);
  });

  it("Fehlversuche je Anschluss: nach 20 in 10 Minuten 429 – ein gültiger Link von dort geht weiter", async () => {
    const ip = "203.0.113.77";
    for (let i = 0; i < 20; i++) expect((await call("kaputt", ip)).status).toBe(404);
    expect((await call("kaputt", ip)).status).toBe(429);
    // richtige Form, falsche Signatur: ebenfalls gedrosselt
    expect((await call(calendarToken(UID, newCalendarNonce()), ip)).status).toBe(429);
    // gültiger Link vom selben Anschluss (z. B. Abrufserver eines Kalender-Dienstes) – beliebig oft
    for (let i = 0; i < 25; i++) expect((await call(calendarToken(UID, st.nonce!), ip)).status).toBe(200);
    // anderer Anschluss unberührt
    expect((await call(calendarToken(UID, st.nonce!), "203.0.113.78")).status).toBe(200);
  });
});
