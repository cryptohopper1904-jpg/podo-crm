import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { readSessionToken } from "@/lib/auth/cookie";
import { nonceCsp, STATIC_PAGES } from "@/lib/csp";
import { isProtectedRoot, NOT_FOUND_PATH } from "@/lib/auth/protected-roots";

/**
 * Optimistische Prüfung: ohne Session-Cookie direkt zum Login.
 * Die echte Prüfung (Session gültig, Rolle, Mandant) passiert serverseitig in requireAuth().
 */
const PUBLIC = ["/login", "/login/passwort-vergessen", "/login/passwort-neu", "/login/email-bestaetigen", "/einrichtung", "/api/webhooks", "/api/calendar", "/api/health", "/api/cron", "/buchen", "/anamnese", "/portal", "/kein-zugriff", "/api/billing/webhook", "/api/voice",
  // Zusatzmodul Praxis-Website (/p/[slug]) – nur veröffentlichte Geschäftsangaben, keine Sitzung
  "/p",
  // Abmeldung von Vertriebsmails (HMAC-signiertes Token, keine Daten in der Antwort)
  "/abmelden",
  // Aktionsseite für Vertriebskampagnen (/aktion/[code]): nur Angebot gültiger Codes, neutral bei ungültigen, gedrosselt
  "/aktion",
  // öffentliche Website/Rechtstexte (src/app/(public)) – u. a. aus der Registrierung verlinkt
  "/agb", "/avv", "/datenschutz", "/impressum", "/preise", "/funktionen", "/sicherheit", "/tom", "/unterauftragnehmer",
  // Vergleich, Wechsel-Ratgeber und Wissensbereich (statisch, ohne Praxisdaten)
  "/vergleich", "/wechseln", "/wissen", "/was-ist-neu",
  // Kontaktformular der Website: Anfrage wird Lead im Vertriebstool; Honeypot, Mindest-Ausfüllzeit, Drosselung je IP
  "/kontakt",
  // SEO-Dateien der Website (src/app/robots.ts, src/app/sitemap.ts, src/app/llms.txt/route.ts)
  "/robots.txt", "/sitemap.xml", "/llms.txt",
  // Installierbare Web-App: Offline-Hinweis (vom Service Worker ohne Cookies vorab geladen), Infoseite /app, Service Worker
  "/offline", "/app", "/sw.js"];

/**
 * Skript-Regel mit Zufallskennung (src/lib/csp.ts): im Request, damit Next.js die Kennung an seine Skripte setzt, und in der
 * Antwort für den Browser. Ein vom Client mitgeschickter Header wird immer überschrieben bzw. entfernt. API-Antworten sind
 * keine Seiten und behalten ihre eigene bzw. die Grundregel aus next.config.ts (Fotos: sandbox).
 */
function withCsp(request: NextRequest, h: Headers, respond: () => NextResponse): NextResponse {
  h.delete("content-security-policy");
  h.delete("content-security-policy-report-only");
  const { pathname } = request.nextUrl;
  if (STATIC_PAGES.has(pathname) || pathname.startsWith("/api/")) return respond();
  const csp = nonceCsp(randomBytes(16).toString("base64"));
  h.set("content-security-policy", csp);
  const res = respond();
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

/** Methode/Pfad für requireAuth (Nur-Lesen-/Support-Modus, Audit) – überschreibt vom Client gesendete Werte. */
function next(request: NextRequest) {
  const h = new Headers(request.headers);
  h.set("x-podo-method", request.method);
  h.set("x-podo-path", request.nextUrl.pathname);
  return withCsp(request, h, () => NextResponse.next({ request: { headers: h } }));
}

/** 404 für unbekannte Adressen ohne Sitzung: feste Adresse ohne Seite, Kopfdaten ohne die angefragte Adresse */
function notFound(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.pathname = NOT_FOUND_PATH;
  url.search = "";
  const h = new Headers(request.headers);
  h.set("x-podo-method", request.method);
  h.set("x-podo-path", NOT_FOUND_PATH);
  return withCsp(request, h, () => NextResponse.rewrite(url, { request: { headers: h } }));
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/" || PUBLIC.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return next(request);
  }
  // Produktion: nur __Host-podo_session; Entwicklung: podo_session (siehe src/lib/auth/cookie.ts)
  if (!readSessionToken(request.cookies)) {
    // Unbekannte Adresse: 404 statt Anmeldung. Ausgeliefert wird immer die feste, nicht vorhandene Adresse, nie die
    // angefragte – fehlt ein neuer App-Pfad in der Liste, erscheint dort also 404 und nie sein Inhalt. Nur zum Lesen
    // (GET/HEAD); alles andere (Formulare, Server Actions) geht wie bisher zur Anmeldung.
    if ((request.method === "GET" || request.method === "HEAD") && !isProtectedRoot(pathname)) return notFound(request);
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return next(request);
}

export const config = {
  // screenshots: Bildschirmfotos der Website mit Demodaten (public/screenshots) – statisch, ohne Sitzung
  // splash: iOS-Startbildschirme der installierten App (public/splash), brand: Logo-Dateien (public/brand),
  // sw.js: Service Worker (nur genau diese Datei), video: Erklärvideo der Startseite (public/video, Demodaten)
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icons/|screenshots/|splash/|brand/|video/|manifest.webmanifest|sw\\.js$).*)"],
};
