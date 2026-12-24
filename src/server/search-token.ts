import "server-only";
import type { AuthContext } from "@/lib/auth/session";
import { decrypt, encrypt } from "@/lib/crypto";
import { SUGGEST_MAX_CHARS } from "@/lib/patient-search";

/**
 * Suchtexte in Listen (Patienten, Rechnungen) enthalten Namen. In der Adresse stehen sie deshalb nur verschlüsselt
 * (`?s=…`): nicht lesbar in Adresszeile, Browserverlauf und Zugriffsprotokollen. Der Wert ist an Praxis und Person
 * gebunden – in einer fremden Sitzung ergibt er einfach keine Suche. Nichts wird gespeichert; „Zurück“, mehrere Tabs
 * und Rücksprünge aus der Akte funktionieren wie bei einem normalen Suchparameter.
 */
const aad = (auth: AuthContext) => `suche:${auth.organization.id}:${auth.user.id}`;
/** base64 → für die Adresse geeignete Zeichen (auch für isSafeReturnPath) */
const toUrl = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "").replace(/:/g, ".");
const fromUrl = (s: string) => s.replace(/-/g, "+").replace(/_/g, "/").replace(/\./g, ":");

export function sealSearch(auth: AuthContext, raw: string): string {
  const q = raw.replace(/\s+/g, " ").trim().slice(0, SUGGEST_MAX_CHARS);
  return q ? toUrl(encrypt(q, { aad: aad(auth) })) : "";
}

/** Suchtext aus `?s=…`; ungültig, fremd oder leer → "" */
export function openSearch(auth: AuthContext, token: unknown): string {
  if (typeof token !== "string" || !token || token.length > 600) return "";
  try {
    return decrypt(fromUrl(token), { aad: aad(auth) });
  } catch {
    return "";
  }
}

/** Suchtext einer Liste aus den Seitenparametern: verschlüsselt (`s`), sonst alte Links mit `q`. */
export const searchFromParams = (auth: AuthContext, sp: Record<string, string | string[] | undefined>) => openSearch(auth, sp.s) || (typeof sp.q === "string" ? sp.q.slice(0, SUGGEST_MAX_CHARS) : "");
