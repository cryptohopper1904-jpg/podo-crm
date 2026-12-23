import { randomBytes } from "node:crypto";
import { isIP } from "node:net";

/**
 * Zugangsdaten der Demo-Praxis (scripts/seed-demo.ts) – Gesamt-Review K1.
 *
 * Das bekannte Passwort `demo-passwort-123` gibt es nur noch lokal: ohne PUBLIC_URL (Entwicklung, E2E-Tests), auf
 * localhost und auf privaten Adressen (RFC 1918, Loopback, Link-Local, fc00::/7). Läuft die Instanz unter einer echten
 * Domain ODER einer öffentlichen IP-Adresse (PUBLIC_URL), wird ohne ausdrückliches SEED_DEMO_PASSWORD ein zufälliges
 * Passwort erzeugt und nur einmal ins migrate-Log geschrieben (Sicherheitsprüfung M5: Scanner fanden IP-Installationen).
 * Bewusst ohne DB-/Next-Abhängigkeiten (läuft im migrate-Container, siehe deploy/Dockerfile.migrate).
 */
export const DEMO_EMAIL = "demo@podocrm.local";
export const WELL_KNOWN_DEMO_PASSWORD = "demo-passwort-123";
export const MIN_DEMO_PASSWORD_LENGTH = 12;

/** true, wenn PUBLIC_URL auf eine öffentliche Domain zeigt (nicht localhost, *.local/*.localhost, IP-Adresse). */
export function isPublicDomain(publicUrl: string | undefined | null): boolean {
  const raw = publicUrl?.trim();
  if (!raw) return false;
  let host: string;
  try {
    host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  host = host.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host || isIP(host)) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  return host.includes(".");
}

/** Private bzw. nur lokal erreichbare IP-Adresse (RFC 1918, Loopback, Link-Local, CGNAT, IPv6 ULA/Link-Local)? */
export function isPrivateAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split(".").map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (v === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateAddress(mapped[1]);
    return h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
  }
  return false;
}

/**
 * true, wenn die Instanz laut PUBLIC_URL aus dem Internet erreichbar sein kann: öffentliche Domain oder öffentliche
 * IP-Adresse. false nur ohne PUBLIC_URL, für localhost/*.local und private Adressen.
 */
export function isPubliclyReachable(publicUrl: string | undefined | null): boolean {
  const raw = publicUrl?.trim();
  if (!raw) return false;
  if (isPublicDomain(raw)) return true;
  let host: string;
  try {
    host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    // nicht lesbar: im Zweifel öffentlich (kein bekanntes Passwort)
    return true;
  }
  return isIP(host) !== 0 && !isPrivateAddress(host);
}

export type DemoPassword = { password: string; source: "env" | "generated" | "well-known" };

export function resolveDemoPassword(env: Record<string, string | undefined>, random: () => string = () => randomBytes(18).toString("base64url")): DemoPassword {
  const given = env.SEED_DEMO_PASSWORD?.trim();
  if (given) {
    if (given.length < MIN_DEMO_PASSWORD_LENGTH) throw new Error(`SEED_DEMO_PASSWORD ist zu kurz (mindestens ${MIN_DEMO_PASSWORD_LENGTH} Zeichen).`);
    if (given === WELL_KNOWN_DEMO_PASSWORD && isPubliclyReachable(env.PUBLIC_URL)) throw new Error("SEED_DEMO_PASSWORD darf auf einer öffentlich erreichbaren Instanz nicht das bekannte Demo-Passwort sein.");
    return { password: given, source: "env" };
  }
  if (isPubliclyReachable(env.PUBLIC_URL)) return { password: random(), source: "generated" };
  return { password: WELL_KNOWN_DEMO_PASSWORD, source: "well-known" };
}
