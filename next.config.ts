import type { NextConfig } from "next";
import { FILE_CSP, FILE_ROUTES, STATIC_CSP } from "./src/lib/csp";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  // Seiten bekommen in src/proxy.ts eine strengere Regel mit Zufallskennung je Anfrage (src/lib/csp.ts)
  { key: "Content-Security-Policy", value: STATIC_CSP },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // Kamera und Mikrofon nur für die eigene Seite (Fotodoku, Sprachbericht)
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
];

/**
 * Build-Version für den Service Worker (src/app/sw.js/route.ts): ändert sich mit jedem Build, damit installierte
 * Apps „Neue Version verfügbar“ anzeigen und alte Datei-Caches löschen. Wird beim Build fest eingesetzt.
 * Aufbau: Commit (Build-Argument GIT_SHA aus deploy/update.sh bzw. install.sh, sonst weggelassen) + Build-Zeitpunkt;
 * PODO_APP_VERSION überschreibt beides.
 */
const buildStamp = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
const gitSha = process.env.GIT_SHA && process.env.GIT_SHA !== "unknown" ? process.env.GIT_SHA : "";
const appVersion = process.env.PODO_APP_VERSION || (gitSha ? `${gitSha}-${buildStamp}` : buildStamp);

const nextConfig: NextConfig = {
  env: { PODO_APP_VERSION: appVersion },
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["@node-rs/argon2", "exceljs"],
  // Rechtstexte der Website (src/app/(public)/_content/legal-doc.tsx) werden zur Laufzeit gelesen
  outputFileTracingIncludes: { "/*": ["docs/legal/*.md"] },
  // proxyClientMaxBodySize: src/proxy.ts läuft vor allen Upload-Wegen; Next reicht den Body dahinter nur bis zu dieser Größe
  // weiter (Standard 10 MB) – ohne den Wert kämen größere Fotos, Aufnahmen und Importdateien abgeschnitten an.
  // Gleich der Obergrenze des Webservers (deploy/Caddyfile: 26 MiB)
  experimental: { serverActions: { bodySizeLimit: "25mb" }, proxyClientMaxBodySize: "26mb" },
  // Tailwind CSS v4 über den Turbopack-Loader
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] } } },
  // alte Adresse der Betreiber-Konsole (Lesezeichen, Links in älteren E-Mails)
  async redirects() {
    return [{ source: "/plattform/:path*", destination: "/admin/:path*", permanent: false }];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      ...FILE_ROUTES.map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: FILE_CSP }] })),
      // Erklärvideo der Startseite (public/video): Dateinamen tragen eine Version (-v2) – neue Fassung = neuer Name
      { source: "/video/:file([A-Za-z0-9._-]+\\.(?:mp4|vtt|webp|jpg))", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      // Service Worker: nie aus dem HTTP-Cache, sonst bleiben Updates hängen
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
      // Einmal-Token im Pfad: nie als Referrer weitergeben, nicht cachen (spätere Regel überschreibt)
      { source: "/anamnese/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }] },
      // Abmeldelink der Vertriebsmails: Token nie als Referrer weitergeben, nicht cachen
      { source: "/abmelden/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }] },
      // Kundenportal: keine Referrer (persönlicher Link darf nicht an Dritte gelangen), nicht cachen
      { source: "/portal", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }] },
      { source: "/portal/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }] },
    ];
  },
};

export default nextConfig;
