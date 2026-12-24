/**
 * POST /api/suche: Suchtexte (Namen) stehen in Listen-Adressen nur verschlüsselt und sind an Praxis und Person gebunden.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import { isSafeReturnPath } from "@/lib/safe-path";

const getAuth = vi.fn();
vi.mock("@/lib/auth/session", () => ({ getAuth: () => getAuth() }));
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

const { POST, searchLimiter } = await import("@/app/api/suche/route");
const { openSearch, sealSearch, searchFromParams } = await import("@/server/search-token");

type A = Parameters<typeof sealSearch>[0];
const auth = (org = "o1", user = "u1", perms = ["patients.read", "invoices.read"]) => ({ organization: { id: org }, user: { id: user }, can: (p: string) => perms.includes(p) }) as unknown as A;
const json = (body: unknown) => new NextRequest("https://praxis.example/api/suche", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("Suche ohne Namen in der Adresse", () => {
  beforeEach(() => getAuth.mockReset().mockResolvedValue(auth()));

  it("JSON: Adresse ohne lesbaren Namen, vom Server wieder lesbar", async () => {
    const res = await POST(json({ q: " Erika  D'Angelo-Müller ", ziel: "kunden", status: "active" }));
    const { href } = await res.json();
    expect(href).not.toMatch(/erika|angelo|ller/i);
    expect(isSafeReturnPath(href)).toBe(true);
    const sp = new URL(href, "https://x").searchParams;
    expect(sp.get("status")).toBe("active");
    expect(openSearch(auth(), sp.get("s"))).toBe("Erika D'Angelo-Müller");
  });
  it("fremde Praxis, fremde Person, manipuliert → keine Suche", () => {
    const t = sealSearch(auth(), "Erika");
    expect(openSearch(auth("o2"), t)).toBe("");
    expect(openSearch(auth("o1", "u2"), t)).toBe("");
    expect(openSearch(auth(), `${t}x`)).toBe("");
    expect(openSearch(auth(), "kaputt")).toBe("");
    expect(searchFromParams(auth(), { q: "alt" })).toBe("alt");
  });
  it("längster Suchtext bleibt ein gültiges Rücksprungziel", () => {
    expect(isSafeReturnPath(`/kunden?s=${sealSearch(auth(), "ü".repeat(200))}&status=overdue`)).toBe(true);
  });
  it("Formular ohne JavaScript: Weiterleitung mit relativem Ziel", async () => {
    const body = new URLSearchParams({ q: "Muster", ziel: "rechnungen", filter: "all" });
    const res = await POST(new NextRequest("https://praxis.example/api/suche", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toMatch(/^\/rechnungen\?s=[\w.-]+&filter=all$/);
  });
  it("zu große Anfrage ohne Content-Length → 413, ohne alles einzulesen", async () => {
    let chunks = 0;
    const body = new ReadableStream<Uint8Array>({ pull: (c) => (chunks++ < 1000 ? c.enqueue(new Uint8Array(1024).fill(97)) : c.close()) });
    const req = new NextRequest("https://praxis.example/api/suche", { method: "POST", body, headers: { "content-type": "application/json" }, duplex: "half" } as never);
    expect((await POST(req)).status).toBe(413);
    expect(chunks).toBeLessThan(10);
  });
  it("gedrosselt je Person", async () => {
    getAuth.mockResolvedValue(auth("o1", "u-viel"));
    while (!searchLimiter.limited("user:u-viel"));
    expect((await POST(json({ q: "a", ziel: "kunden" }))).status).toBe(429);
    getAuth.mockResolvedValue(auth());
    expect((await POST(json({ q: "a", ziel: "kunden" }))).status).toBe(200);
  });
  it("Rechte je Ziel, ohne Anmeldung 401, unbekanntes Ziel 400", async () => {
    expect((await POST(json({ q: "a", ziel: "https://evil.example" }))).status).toBe(400);
    getAuth.mockResolvedValue(auth("o1", "u1", ["invoices.read"]));
    expect((await POST(json({ q: "a", ziel: "kunden" }))).status).toBe(403);
    getAuth.mockResolvedValue(null);
    expect((await POST(json({ q: "a", ziel: "kunden" }))).status).toBe(401);
  });
});
