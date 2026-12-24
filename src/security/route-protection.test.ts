/**
 * Routen-Schutz im Proxy (src/proxy.ts) – ohne Next-Start:
 *  - jede Seite/API-Route unter src/app wird aufgezählt,
 *  - ohne Sitzungs-Cookie muss jede nicht-öffentliche Route nach /login umleiten,
 *  - die PUBLIC-Liste des Proxys darf nur bewusst freigegebene Präfixe enthalten.
 * Neue öffentliche Präfixe → hier in INTENDED_PUBLIC mit Begründung eintragen (Review!).
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import path from "node:path";
import { NOT_FOUND_PATH, PROTECTED_ROOTS } from "@/lib/auth/protected-roots";
import { config, proxy } from "@/proxy";
import { appRoutes, read, SRC } from "./app-files";

/** Bewusst öffentlich (ohne Sitzung) – jeweils mit eigener Absicherung. */
export const INTENDED_PUBLIC: Record<string, string> = {
  "/login": "Anmeldung",
  "/login/passwort-vergessen": "Passwort vergessen: neutrale Antwort, Rate-Limit je IP und E-Mail",
  "/login/passwort-neu": "Neues Passwort per Einmal-Token (30 min, nur sha256 gespeichert)",
  "/login/email-bestaetigen": "E-Mail-Adresse bestätigen: ohne Sitzung nur ein Hinweis; Einmal-Token (30 min, nur sha256) gilt nur für das angemeldete eigene Konto",
  "/einrichtung": "Ersteinrichtung (SETUP_TOKEN / ALLOW_SIGNUP)",
  "/kein-zugriff": "Hinweisseite ohne Daten",
  "/buchen": "Online-Buchung (Rate-Limit, nie Aktenzuordnung)",
  "/anamnese": "Anamnese-Link (Einmal-Token)",
  "/portal": "Patientenportal (Token → signierte Cookie-Sitzung)",
  "/api/webhooks": "Webhooks (HMAC-Signatur bzw. Token je Praxis)",
  "/api/voice": "KI-Telefonagent (x-vapi-secret bzw. x-retell-signature je Praxis)",
  "/api/billing/webhook": "Stripe-Webhook (Stripe-Signature)",
  "/api/calendar": "iCal-Feed (signiertes Token)",
  "/api/health": "Health-Check ohne Daten",
  "/api/cron": "Cron (Bearer CRON_SECRET)",
  "/abmelden": "Abmeldung von Vertriebsmails (HMAC-signierte Lead-ID, Antwort ohne Daten des Eintrags)",
  "/aktion": "Aktionsseite (Aktionscode): nur Testtage/Tarif gültiger Codes, sonst neutrale Seite; Abrufe je IP gedrosselt",
  "/p": "Praxis-Website (Zusatzmodul): nur veröffentlichte Geschäftsangaben der Praxis, ohne Cookies/Tracking",
  // öffentliche Website und Rechtstexte (src/app/(public)) – statisch, ohne Praxisdaten
  "/agb": "Website",
  "/avv": "Website",
  "/datenschutz": "Website",
  "/impressum": "Website",
  "/preise": "Website",
  "/funktionen": "Website",
  "/sicherheit": "Website",
  "/tom": "Website: technische und organisatorische Maßnahmen (Anlage zum AVV)",
  "/unterauftragnehmer": "Website",
  "/vergleich": "Website: Software-Vergleich (statisch)",
  "/wechseln": "Website: Wechsel-Ratgeber (statisch)",
  "/wissen": "Website: Wissensartikel (statisch)",
  "/was-ist-neu": "Website: Neuerungen (statisch, von Hand ausgewählt)",
  "/kontakt": "Website: Kontaktformular (Anfrage → Lead im Vertriebstool; zod, Honeypot, Mindest-Ausfüllzeit, Drosselung je IP und gesamt, Sperrliste)",
  "/llms.txt": "llms.txt (Kurzbeschreibung der Website für KI-Systeme, nur öffentliche Inhalte; 404 solange nicht indexierbar)",
  "/robots.txt": "robots.txt (keine Daten)",
  "/sitemap.xml": "Sitemap der öffentlichen Website (keine Praxisdaten)",
  // installierbare Web-App
  "/offline": "Offline-Hinweis (statisch, ohne Daten; vom Service Worker ohne Cookies vorab gespeichert)",
  "/app": "Website: Infoseite zur Web-App (statisch)",
  "/sw.js": "Service Worker (für alle gleich, cacht nur statische Dateien – src/lib/pwa/sw-rules.ts)",
};

const isIntendedPublic = (p: string) => p === "/" || Object.keys(INTENDED_PUBLIC).some((x) => p === x || p.startsWith(x + "/"));

function proxyPublicList(): string[] {
  const src = read(path.join(SRC, "proxy.ts"));
  const m = src.match(/const\s+PUBLIC\s*(?::[^=]+)?=\s*\[([\s\S]*?)\]/);
  if (!m) throw new Error("PUBLIC-Liste in src/proxy.ts nicht gefunden");
  return [...m[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((x) => x[1]);
}

const call = (p: string, cookie?: string) => {
  const req = new NextRequest(new URL(p, "https://praxis.example"), cookie ? { headers: { cookie } } : undefined);
  return proxy(req);
};
/** 404: Next liefert die feste, nicht vorhandene Adresse aus – nie die angefragte */
const isNotFound = (res: Response) => {
  const to = res.headers.get("x-middleware-rewrite");
  return !!to && new URL(to).pathname === NOT_FOUND_PATH && res.headers.get("x-middleware-next") === null;
};
const redirectsToLogin = (res: Response) => res.status >= 300 && res.status < 400 && new URL(res.headers.get("location") ?? "", "https://x").pathname === "/login";

describe("Proxy: Routen-Schutz", () => {
  const routes = appRoutes();

  it("findet Seiten und API-Routen", () => {
    expect(routes.filter((r) => r.kind === "page").length).toBeGreaterThan(20);
    expect(routes.filter((r) => r.kind === "route").length).toBeGreaterThan(5);
    expect(routes.map((r) => r.file)).toContain("src/app/api/voice/[provider]/route.ts");
  });

  it("jede nicht-öffentliche Route leitet ohne Cookie zu /login um", async () => {
    const leaks: string[] = [];
    for (const r of routes.filter((x) => !isIntendedPublic(x.path))) {
      const res = await call(r.path);
      if (!redirectsToLogin(res)) leaks.push(`${r.path} (${r.file})`);
      // auch mit Anhängseln, die einen naiven startsWith-Vergleich austricksen würden
      const tricky = await call(`${r.path}?next=/login`);
      if (!redirectsToLogin(tricky)) leaks.push(`${r.path}?next=… (${r.file})`);
    }
    expect(leaks).toEqual([]);
  });

  it("Präfix-Freigaben gelten nicht für ähnlich benannte Pfade", async () => {
    for (const p of ["/loginx", "/portalx", "/api/webhooksx/a", "/api/voicex", "/buchenx", "/px", "/preisex", "/abmeldenx", "/aktionx", "/aktionscodes", "/vergleichx", "/kontaktx", "/kontakte", "/llms.txtx", "/wissenx", "/wechselnx", "/screenshotsx", "/offlinex", "/appx", "/apps", "/sw.jsx", "/splashx", "/videox", "/videos"]) {
      const res = await call(p);
      expect(redirectsToLogin(res) || isNotFound(res), p).toBe(true);
    }
    for (const p of ["/plattform", "/plattform/vertrieb", "/plattform/vertrieb/aktionscodes", "/api/webhooksx/a", "/api/voicex"]) expect(redirectsToLogin(await call(p)), p).toBe(true);
  });

  it("die Liste der geschützten obersten Pfade entspricht dem Routenbaum", () => {
    const roots = new Set(routes.filter((r) => !isIntendedPublic(r.path)).map((r) => r.path.split("/")[1]));
    expect([...PROTECTED_ROOTS].sort()).toEqual([...roots].sort());
  });

  it("unbekannte Adressen zeigen ohne Cookie 404, ohne die angefragte Adresse weiterzureichen", () => {
    for (const p of ["/gibt-es-nicht", "/preisex", "/Kunden", "/%6bunden", "/kundenliste", "/wp-login.php", "/.env", "/a/b/c?next=/kunden"]) {
      const res = call(p);
      expect(isNotFound(res), p).toBe(true);
      expect(res.headers.get("x-middleware-request-x-podo-path"), p).toBe(NOT_FOUND_PATH);
    }
    expect(routes.some((r) => r.path.startsWith(NOT_FOUND_PATH))).toBe(false);
  });

  it("ein neuer App-Pfad, der in der Liste vergessen wurde, bleibt ohne Cookie unerreichbar", () => {
    const set = PROTECTED_ROOTS as Set<string>;
    set.delete("kunden");
    try {
      const res = call("/kunden/00000000-0000-4000-8000-000000000000");
      expect(isNotFound(res)).toBe(true);
    } finally {
      set.add("kunden");
    }
    // gleich, wie der Pfad heißt: ohne Cookie wird nur Öffentliches durchgereicht
    for (const p of ["/neu-und-vergessen", "/neu-und-vergessen/1", "/_unbekannte-adresse"]) expect(call(p).headers.get("x-middleware-next"), p).toBeNull();
  });

  it("unbekannte Adressen: Senden (Formulare, Server Actions) führt zur Anmeldung, mit Cookie prüft die App", () => {
    const post = proxy(new NextRequest(new URL("/gibt-es-nicht", "https://praxis.example"), { method: "POST", headers: { "next-action": "x" } }));
    expect(redirectsToLogin(post)).toBe(true);
    const withCookie = call("/gibt-es-nicht", "podo_session=abc");
    expect(isNotFound(withCookie) || redirectsToLogin(withCookie)).toBe(false);
  });

  it("mit Sitzungs-Cookie wird eine geschützte Route durchgelassen (echte Prüfung danach in requireAuth)", async () => {
    const res = await call("/kunden", "podo_session=abc");
    expect(redirectsToLogin(res)).toBe(false);
    expect(redirectsToLogin(await call("/kunden", "__Host-podo_session=abc"))).toBe(false);
  });

  it("Produktion: nur das __Host-Cookie zählt (altes podo_session → Login)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(redirectsToLogin(await call("/kunden", "podo_session=abc"))).toBe(true);
      expect(redirectsToLogin(await call("/kunden", "__Host-podo_session=abc"))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("die PUBLIC-Liste des Proxys enthält nur bewusst freigegebene Präfixe", () => {
    const unexpected = proxyPublicList().filter((p) => !(p in INTENDED_PUBLIC));
    expect(unexpected).toEqual([]);
  });

  it("öffentliche Endpunkte (Webhooks, Telefonagent, Buchung …) sind ohne Cookie erreichbar", async () => {
    const blocked: string[] = [];
    for (const r of routes.filter((x) => isIntendedPublic(x.path))) {
      if (redirectsToLogin(await call(r.path))) blocked.push(`${r.path} (${r.file})`);
    }
    expect(blocked).toEqual([]);
  });

  it("Matcher: nur public/screenshots/* ist vom Proxy ausgenommen, ähnlich benannte Pfade nicht", () => {
    // Next wertet den Matcher als Pfad-Regex aus; hier wie dort vollständig verankert
    const runsProxy = (p: string) => config.matcher.some((m) => new RegExp(`^${m}$`).test(p));
    expect(runsProxy("/screenshots/a.webp")).toBe(false);
    expect(runsProxy("/screenshots/og-podohero.jpg")).toBe(false);
    expect(runsProxy("/screenshotsx")).toBe(true);
    expect(runsProxy("/screenshots")).toBe(true);
    expect(runsProxy("/kunden")).toBe(true);
    expect(runsProxy("/_next/static/chunk.js")).toBe(false);
    // public/icons/* ausgenommen, ähnlich benannte Pfade nicht (sonst ohne Proxy-Kennung x-podo-*)
    expect(runsProxy("/icons/icon-192.png")).toBe(false);
    expect(runsProxy("/icons")).toBe(true);
    expect(runsProxy("/iconsx")).toBe(true);
    expect(runsProxy("/icons-api/route")).toBe(true);
    // public/splash/* (iOS-Startbildschirme) ebenso
    expect(runsProxy("/splash/apple-splash-1170x2532.png")).toBe(false);
    expect(runsProxy("/splashx")).toBe(true);
    // public/video/* (Erklärvideo der Startseite: Video, Untertitel, Poster)
    expect(runsProxy("/video/podohero-erklaervideo-v2.mp4")).toBe(false);
    expect(runsProxy("/video/podohero-erklaervideo-v2.de.vtt")).toBe(false);
    expect(runsProxy("/video")).toBe(true);
    expect(runsProxy("/videox")).toBe(true);
    expect(runsProxy("/videos/x")).toBe(true);
    expect(runsProxy("/VIDEO/x")).toBe(true);
    expect(runsProxy("/Video/podohero-erklaervideo-v2.mp4")).toBe(true);
    // public/brand/* und genau /sw.js
    expect(runsProxy("/brand/podohero-mark.svg")).toBe(false);
    expect(runsProxy("/brandx")).toBe(true);
    expect(runsProxy("/sw.js")).toBe(false);
    expect(runsProxy("/sw.jsx")).toBe(true);
    expect(runsProxy("/sw.js/x")).toBe(true);
  });

  it("Matcher: jede Seite/API-Route läuft durch den Proxy (setzt x-podo-method/x-podo-path, überschreibt Client-Werte)", () => {
    const runsProxy = (p: string) => config.matcher.some((m) => new RegExp(`^${m}$`).test(p));
    // Metadaten-Dateien (manifest, robots, sitemap, Icons) liefern keine Praxisdaten
    const meta = /^\/(manifest\.webmanifest|robots\.txt|sitemap\.xml|favicon\.ico|sw\.js)$/;
    const missed = routes.map((r) => r.path.replace(/\[\[?\.{0,3}[^\]]+\]\]?/g, "x")).filter((p) => !meta.test(p) && !runsProxy(p));
    expect(missed).toEqual([]);
  });
});
