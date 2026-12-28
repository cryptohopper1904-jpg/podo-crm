/** Skript-Regel: Zufallskennung je Anfrage, keine Inline-Skripte ohne Kennung, API und feste Seiten ausgenommen. */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { nonceCsp, STATIC_CSP } from "./csp";

const scriptSrc = (csp: string) => /script-src ([^;]+)/.exec(csp)?.[1] ?? "";
const run = (path: string, headers: Record<string, string> = {}) => proxy(new NextRequest(`https://podo.example${path}`, { headers }));
const nonce = (csp: string | null) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1];
/** an die Seite weitergereichter Request-Header */
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

describe("Content-Security-Policy", () => {
  it("Seiten: ohne unsafe-inline/unsafe-eval, nur eigene Quellen", () => {
    const s = scriptSrc(nonceCsp("abc", false));
    expect(s).toMatch(/^'self' 'nonce-abc' 'sha256-/);
    expect(s).not.toMatch(/unsafe|https?:|\*|data:|blob:/);
    expect(scriptSrc(nonceCsp("abc", true))).toMatch(/'unsafe-eval'/);
    for (const csp of [nonceCsp("abc", false), STATIC_CSP]) {
      expect(csp).toMatch(/default-src 'self'/);
      expect(csp).toMatch(/connect-src 'self'(;|$)/);
      expect(csp).toMatch(/frame-ancestors 'none'/);
      expect(csp).toMatch(/form-action 'self'/);
    }
  });

  it("jede Anfrage bekommt eine neue Kennung, gleich im Request und in der Antwort", () => {
    const [a, b] = [run("/"), run("/preise")];
    const [na, nb] = [a, b].map((r) => nonce(r.headers.get("content-security-policy")));
    expect(Buffer.from(na!, "base64")).toHaveLength(16);
    expect(na).not.toBe(nb);
    expect(nonce(forwarded(a, "content-security-policy"))).toBe(na);
  });

  it("vom Client mitgeschickte Kennung wird nie übernommen", () => {
    const evil = { "content-security-policy": "script-src 'nonce-boese'", "content-security-policy-report-only": "script-src 'nonce-boese'" };
    for (const path of ["/", "/gibt-es-nicht", "/offline", "/api/health"]) {
      const res = run(path, evil);
      expect([...res.headers.values()].join(" "), path).not.toContain("boese");
      expect(res.headers.get("x-middleware-override-headers"), path).not.toMatch(/report-only/);
    }
  });

  it("404-Seite mit Kennung; API und /offline behalten die Grundregel", () => {
    expect(nonce(run("/gibt-es-nicht").headers.get("content-security-policy"))).toBeTruthy();
    expect(run("/api/health").headers.get("content-security-policy")).toBeNull();
    expect(run("/offline").headers.get("content-security-policy")).toBeNull();
  });
});
