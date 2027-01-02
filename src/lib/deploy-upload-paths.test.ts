/**
 * Größengrenzen des Webservers (deploy/Caddyfile, Caddyfile.ip, Caddyfile.podohero-cloud, install-subdomain.sh) gegen den Code abgleichen: klein als
 * Standard, 26 MiB nur für Upload-Wege. Die Upload-Wege werden aus dem Code ermittelt (Datei-Felder und Server-Dateien, die
 * Dateien entgegennehmen) – ein neuer Upload ohne Eintrag im Caddyfile bricht hier statt beim Kunden (HTTP 413).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES } from "./upload-limits";
import { MAX_SIGNATURE_BYTES } from "./signature";

const ROOT = process.cwd();
const APP = path.join(ROOT, "src/app");
const FILES = ["deploy/Caddyfile", "deploy/Caddyfile.ip", "deploy/Caddyfile.podohero-cloud", "deploy/install-subdomain.sh"];
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const MIB = 1024 * 1024;

function limits(src: string) {
  const list = (name: string, not = false) => src.match(new RegExp(`^\\s*@${name} ${not ? "not " : ""}path (.+)$`, "m"))?.[1].trim().split(/\s+/) ?? [];
  const size = (name: string) => src.match(new RegExp(`request_body @${name} \\{\\s*max_size (\\S+)\\s*\\}`))?.[1] ?? "";
  return { formulare: list("formulare"), upload: list("upload"), uebrige: list("uebrige", true), sizes: { formulare: size("formulare"), upload: size("upload"), uebrige: size("uebrige") }, all: [...src.matchAll(/max_size (\S+)/g)].map((m) => m[1]) };
}
const bytes = (s: string) => {
  const m = s.match(/^(\d+)(KiB|MiB)$/);
  if (!m) throw new Error(`keine binäre Einheit: ${s}`);
  return Number(m[1]) * (m[2] === "KiB" ? 1024 : MIB);
};
/** Caddy-Pfadregel: exakt oder mit * am Ende */
const matches = (rule: string, p: string) => (rule.endsWith("*") ? p.startsWith(rule.slice(0, -1)) : p === rule);

/** Adresse einer Seite/Route: ohne Routengruppen, [id] → Beispielwert */
function routeOf(dir: string) {
  const parts = path.relative(APP, dir).split(path.sep).filter((s) => s && !/^\(.+\)$/.test(s));
  return "/" + parts.map((s) => (s.startsWith("[") ? "x" : s)).join("/");
}
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
const sources = walk(path.join(ROOT, "src")).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const content = new Map(sources.map((f) => [f, readFileSync(f, "utf8")]));

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(ROOT, "src", spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  return [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find((p) => content.has(p)) ?? null;
}
const importers = new Map<string, string[]>();
for (const [f, src] of content) {
  for (const m of src.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
    const target = resolveImport(f, m[1]);
    if (target) importers.set(target, [...(importers.get(target) ?? []), f]);
  }
}
/** Alle Seiten, die eine Komponente (auch über andere Komponenten) einbinden */
function pagesUsing(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  if (/\/page\.tsx$/.test(file)) return [routeOf(path.dirname(file))];
  return (importers.get(file) ?? []).filter((f) => f.endsWith(".tsx")).flatMap((f) => pagesUsing(f, seen));
}

/** Upload-Wege laut Code: Adresse → Fundstelle */
function uploadRoutes(): Map<string, string> {
  const out = new Map<string, string>();
  const add = (p: string, f: string) => out.set(p, path.relative(ROOT, f));
  for (const [f, src] of content) {
    const takesFile = /instanceof (?:File|Blob)\b/.test(src);
    if (takesFile && f.endsWith("/route.ts")) add(routeOf(path.dirname(f)), f);
    // Server-Actions senden an die Adresse der Seite, auf der das Formular steht
    if (/type="file"/.test(src)) {
      const api = [...src.matchAll(/["'`](\/api\/[\w/-]+)["'`]/g)].map((m) => m[1]);
      if (api.length) for (const p of api) add(p, f);
      else for (const p of pagesUsing(f)) add(p, f);
    }
  }
  return out;
}

describe("Zugangsdaten bleiben aus den Docker-Images", () => {
  it(".dockerignore schließt .env in jedem Ordner aus (auf dem Server: deploy/.env)", () => {
    const rules = read(".dockerignore").split(/\r?\n/);
    expect(rules).toContain("**/.env*");
    expect(rules.filter((r) => r.startsWith("!") && r.includes(".env"))).toEqual(["!**/.env.example"]);
  });
});

describe("PodoHero-Cloud: frühere Adresse", () => {
  it("leitet nur Seitenaufrufe um, Schnittstellen laufen weiter; Cron bleibt auf beiden Adressen gesperrt", () => {
    const src = read("deploy/Caddyfile.podohero-cloud");
    const old = src.slice(src.indexOf("\npodo.algoverdict.com {"));
    expect(old).toMatch(/method GET HEAD\s+not path \/api\/\*/);
    expect(old).toContain("redir @seiten https://{$DOMAIN}{uri} temporary");
    expect(old).toContain("import podo");
    expect(src).toContain("respond @cron 404");
  });
});

describe("Webserver-Grenzen passen zu den Upload-Wegen der App", () => {
  const caddy = limits(read(FILES[0]));

  it("alle Vorlagen haben dieselben Regeln, nur binäre Einheiten, und jede Anfrage fällt unter genau eine Regel", () => {
    for (const f of FILES) {
      const l = limits(read(f));
      expect(l, f).toEqual(caddy);
      expect(l.all).toHaveLength(3);
      l.all.forEach(bytes);
    }
    expect([...caddy.uebrige].sort()).toEqual([...caddy.formulare, ...caddy.upload].sort());
    for (const u of caddy.upload) expect(caddy.formulare.some((r) => matches(r, u)), u).toBe(false);
  });

  it("jeder Upload-Weg aus dem Code steht in der Liste, und die Liste enthält nichts Überflüssiges", () => {
    const routes = uploadRoutes();
    expect([...routes.keys()]).toEqual(expect.arrayContaining(["/api/media", "/api/ai/voice-report", "/einstellungen/import", "/einstellungen/praxis", "/verordnungen/import"]));
    const missing = [...routes].filter(([p]) => !caddy.upload.some((r) => matches(r, p)));
    expect(missing, "Upload-Weg fehlt in @upload/@uebrige (deploy/Caddyfile, Caddyfile.ip, Caddyfile.podohero-cloud, install-subdomain.sh)").toEqual([]);
    const unused = caddy.upload.filter((r) => ![...routes.keys()].some((p) => matches(r, p)));
    expect(unused, "Eintrag ohne Upload im Code").toEqual([]);
  });

  it("Server-Actions mit Dateien liegen auf einer Seite der Liste", () => {
    for (const [f, src] of content) {
      if (!/instanceof (?:File|Blob)\b/.test(src) || f.endsWith("/route.ts")) continue;
      const pages = pagesUsing(f);
      expect(pages.some((p) => caddy.upload.some((r) => matches(r, p))), path.relative(ROOT, f)).toBe(true);
    }
  });

  it("Größen: Uploads samt Formularrahmen passen, Standard reicht für Unterschriften (Base64), Next begrenzt nicht enger", () => {
    expect(bytes(caddy.sizes.upload)).toBeGreaterThanOrEqual(MAX_UPLOAD_BYTES + MIB);
    expect(bytes(caddy.sizes.uebrige)).toBe(MIB);
    expect(bytes(caddy.sizes.uebrige)).toBeGreaterThan(2 * Math.ceil((MAX_SIGNATURE_BYTES * 4) / 3));
    expect(bytes(caddy.sizes.formulare)).toBeLessThan(bytes(caddy.sizes.uebrige));
    // src/proxy.ts: ohne proxyClientMaxBodySize schneidet Next Anfragen nach 10 MB ab
    const next = read("next.config.ts").match(/proxyClientMaxBodySize:\s*"(\d+)mb"/)?.[1];
    expect(Number(next) * MIB).toBe(bytes(caddy.sizes.upload));
    expect(existsSync(path.join(ROOT, "src/proxy.ts"))).toBe(true);
  });
});
