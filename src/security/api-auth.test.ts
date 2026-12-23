/**
 * Jede Route-Handler-Datei (src/app/**\/route.ts) muss getAuth/requireAuth verwenden ODER in der
 * expliziten Liste öffentlicher Handler stehen – mit einem Nachweis der eigenen Absicherung
 * (Signatur, Token, Secret). Neue ungeschützte Handler lassen diesen Test fehlschlagen.
 */
import { describe, expect, it } from "vitest";
import { appRoutes, read, ROOT } from "./app-files";
import path from "node:path";

const AUTH = /\b(getAuth|requireAuth)\s*\(/;

/** Datei → [Begründung, Muster, das die eigene Absicherung belegt] */
export const PUBLIC_HANDLERS: Record<string, [string, RegExp]> = {
  "src/app/api/webhooks/[provider]/route.ts": ["Webhooks: HMAC-Signatur bzw. Token je Praxis", /verifyHmacSignature[\s\S]*safeEqual/],
  "src/app/api/voice/[provider]/route.ts": ["KI-Telefonagent: x-vapi-secret bzw. x-retell-signature (HMAC) je Praxis", /\.verify\(/],
  "src/app/api/billing/webhook/route.ts": ["Stripe-Webhook: Stripe-Signature", /verifyWebhook\(/],
  "src/app/api/cron/reminders/route.ts": ["Cron: Bearer CRON_SECRET", /safeEqual\([^)]*secret/],
  "src/app/api/cron/kim/route.ts": ["Cron KIM-Abruf: Bearer CRON_SECRET", /safeEqual\([^)]*secret/],
  "src/app/api/cron/kalender-abo/route.ts": ["Cron Kalender-Abo: Bearer CRON_SECRET", /safeEqual\([^)]*secret/],
  "src/app/api/cron/news/route.ts": ["Cron News-Abruf: Bearer CRON_SECRET", /safeEqual\([^)]*secret/],
  "src/app/api/cron/lead-search/route.ts": ["Cron Praxissuche (Vertrieb): Bearer CRON_SECRET", /safeEqual\([^)]*secret/],
  "src/app/api/cron/nur-lesen/route.ts": ["Cron Ende des Nur-Lesen-Modus: Bearer CRON_SECRET", /safeEqual\([^)]*secret/],
  "src/app/api/cron/aufbewahrung/route.ts": ["Cron Aufbewahrung (Online-Anfragen löschen): Bearer CRON_SECRET", /safeEqual\([^)]*secret/],
  "src/app/api/health/route.ts": ["Health-Check ohne Daten", /./],
  // Betriebs-Check für Monitoring: kein Sitzungs-Login, sondern Bearer HEALTH_TOKEN (Fallback CRON_SECRET),
  // zeitkonstant per safeEqual geprüft; ohne konfiguriertes Token 503, falsches Token 401.
  // Antwort enthält nur Zustände/Zeiten/Zähler, keine Personendaten.
  "src/app/api/health/deep/route.ts": ["Health-Deep: Bearer HEALTH_TOKEN", /safeEqual\([^)]*secret/],
  "src/app/api/calendar/[token]/route.ts": ["iCal-Feed: signiertes Token mit Zufallsanteil je Konto", /verifyCalendarMac\(/],
  "src/app/portal/[token]/route.ts": ["Portal-Einstieg: Token + Rate-Limit", /resolvePortalLink\(/],
  // Abmeldung von Vertriebsmails: Token = HMAC-signierte Lead-ID (verifyUnsubscribeToken in unsubscribeByToken),
  // Antwort ohne Daten des Eintrags; Wirkung nur „nicht mehr anschreiben“.
  "src/app/abmelden/[token]/route.ts": ["Abmeldung Vertriebsmails: HMAC-signiertes Token", /unsubscribeByToken\(/],
  "src/app/portal/rechnung/[id]/route.ts": ["Portal-Rechnung: Portal-Sitzung (Cookie)", /currentPortalLink\(/],
  // llms.txt: nur öffentliche Website-Inhalte (Artikel-/Vergleichslisten), 404 solange die Website nicht indexierbar ist
  "src/app/llms.txt/route.ts": ["llms.txt: statische Website-Inhalte ohne Daten", /siteIndexable\(\)/],
  // Service Worker der Web-App: für alle gleicher, statischer Quelltext ohne Daten (Regeln: src/lib/pwa/sw-rules.ts)
  "src/app/sw.js/route.ts": ["Service Worker: statischer Quelltext ohne Daten", /buildServiceWorker\(process\.env\.PODO_APP_VERSION/],
};

describe("API-Routen: Authentisierung", () => {
  const handlers = appRoutes().filter((r) => r.kind === "route");

  it("jeder Handler nutzt getAuth/requireAuth oder ist bewusst öffentlich", () => {
    const unprotected = handlers.filter((h) => !AUTH.test(read(path.join(ROOT, h.file))) && !(h.file in PUBLIC_HANDLERS)).map((h) => h.file);
    expect(unprotected).toEqual([]);
  });

  it("öffentliche Handler belegen ihre eigene Absicherung", () => {
    const missing = Object.entries(PUBLIC_HANDLERS)
      .filter(([f]) => handlers.some((h) => h.file === f))
      .filter(([f, [, proof]]) => !proof.test(read(path.join(ROOT, f))))
      .map(([f]) => f);
    expect(missing).toEqual([]);
  });

  it("Allowlist enthält keine Leichen", () => {
    const stale = Object.keys(PUBLIC_HANDLERS).filter((f) => !handlers.some((h) => h.file === f) && f !== "src/app/api/billing/webhook/route.ts");
    expect(stale).toEqual([]);
  });

  it("öffentliche Handler antworten bei fehlender Prüfung nicht mit Daten (fail closed: 401/503 im Code)", () => {
    for (const f of ["src/app/api/webhooks/[provider]/route.ts", "src/app/api/voice/[provider]/route.ts", "src/app/api/cron/reminders/route.ts", "src/app/api/cron/kim/route.ts", "src/app/api/cron/kalender-abo/route.ts", "src/app/api/cron/news/route.ts", "src/app/api/cron/lead-search/route.ts", "src/app/api/cron/aufbewahrung/route.ts", "src/app/api/cron/nur-lesen/route.ts", "src/app/api/health/deep/route.ts"]) {
      expect(read(path.join(ROOT, f)), f).toMatch(/status:\s*(401|503)/);
    }
  });
});
