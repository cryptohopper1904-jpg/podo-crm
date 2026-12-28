import { createHash } from "node:crypto";
import { themeScript } from "./theme-script";

/** Fertige Inline-Skripte mit festem Inhalt (src/app/layout.tsx, src/app/portal/[token]/route.ts) – per Prüfsumme erlaubt */
export const PORTAL_REDIRECT_SCRIPT = 'location.replace("/portal")';
const hash = (script: string) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
const FIXED_SCRIPTS = [themeScript, PORTAL_REDIRECT_SCRIPT].map(hash).join(" ");

/** Alles außer Skripten: nur eigene Quellen. data:/blob: für QR-Codes, Foto-Vorschau und Aufnahmen; Stile setzt React inline. */
const BASE = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  // nur eigener Service Worker (/sw.js) und eigenes Manifest (installierbare Web-App)
  "worker-src 'self'",
  "manifest-src 'self'",
].join("; ");

/**
 * Grundregel für alle Adressen (next.config.ts). Gilt allein nur dort, wo src/proxy.ts keine Kennung setzt: fest erzeugte
 * Seiten (/offline) und Dateien. Fremde Skript-Adressen sind auch hier gesperrt.
 */
export const STATIC_CSP = `${BASE}; script-src 'self' 'unsafe-inline'`;

/**
 * Strenge Regel für alle Seiten, die je Anfrage entstehen: Inline-Skripte laufen nur mit der Zufallskennung dieser Anfrage
 * (Next.js liest sie aus dem Request-Header und setzt sie an seine Skripte) oder mit bekannter Prüfsumme. Eingeschleuste
 * Skripte werden vom Browser nicht ausgeführt. Entwicklung: React braucht eval für Fehlermeldungen.
 */
export function nonceCsp(nonce: string, dev = process.env.NODE_ENV === "development"): string {
  return `${BASE}; script-src 'self' 'nonce-${nonce}' ${FIXED_SCRIPTS}${dev ? " 'unsafe-eval'" : ""}`;
}

/**
 * Hochgeladene Dateien (Fotos, Unterschriften, Logo): als Dokument geöffnet, führt der Browser nichts aus. Muss in next.config.ts
 * stehen: Einen gleichnamigen Header aus der Route verwirft Next.js, sobald dort schon einer gesetzt ist.
 */
export const FILE_CSP = "sandbox; default-src 'none'; img-src 'self'; frame-ancestors 'none'";
export const FILE_ROUTES = ["/api/media/:path*", "/api/signaturen/:path*", "/api/praxis/logo/:path*"];

/** Beim Build fest erzeugte Seiten: Ihre Skripte tragen keine Kennung (e2e/csp.spec.ts prüft, dass es keine weiteren gibt) */
export const STATIC_PAGES: ReadonlySet<string> = new Set(["/offline"]);
