/**
 * Zusatzmodul „Praxis-Website“: öffentliche Mikroseite /p/[slug] aus den Praxis-Einstellungen.
 * Reine Logik (ohne DB/Request) – genutzt von Seite, Einstellungen, Bootstrap und Tests.
 *
 * Gespeichert in organizations.settings:
 *   website        – { enabled, claim, about, showPrices, imprint, privacy, serviceDescriptions, customHours }
 *   websiteUrl     – bestehende eigene Website der Praxis (nur Verweis)
 *   openingHours   – abweichende Website-Zeiten [{ weekday: 1 (Mo) … 7 (So), from: "08:00", to: "17:00" }] – nur mit
 *                    website.customHours; sonst zeigt die Website die Praxis-Öffnungszeiten (src/lib/opening-hours.ts)
 *   homeVisitAreas – ["Hohen Neuendorf", …]
 *   openingDate    – "2026-11-01" (Eröffnung, optional)
 */
import { storedPracticeHours, weekFromList, weekToList } from "./opening-hours";
import { entitlements, type OrgBilling, type PlanId } from "./plans";

export type OpeningHour = { weekday: number; from: string; to: string };

export type WebsiteSettings = {
  enabled: boolean;
  claim: string;
  about: string;
  showPrices: boolean;
  /** Pflichtangaben fürs Impressum, die nicht aus den Stammdaten kommen (Berufsbezeichnung, Kammer/Aufsicht …) */
  imprint: string;
  /** Datenschutzerklärung der Praxis (Text) – die Praxis muss sie ausfüllen */
  privacy: string;
  /** Kurzbeschreibung je Leistungs-Code */
  serviceDescriptions: Record<string, string>;
  /** true = eigene Website-Zeiten (settings.openingHours), false = wie Praxis-Öffnungszeiten */
  customHours: boolean;
};

export const WEEKDAYS: Record<number, string> = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };

export const LIMITS = { claim: 140, about: 2000, imprint: 3000, privacy: 20000, serviceDescription: 300, areas: 30, area: 60 } as const;


const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function websiteSettings(settings: Record<string, unknown> | null | undefined): WebsiteSettings {
  const w = (settings?.website ?? {}) as Partial<Record<keyof WebsiteSettings, unknown>>;
  const desc: Record<string, string> = {};
  if (w.serviceDescriptions && typeof w.serviceDescriptions === "object") {
    for (const [k, v] of Object.entries(w.serviceDescriptions as Record<string, unknown>)) {
      const d = str(v, LIMITS.serviceDescription);
      if (d && /^[\w-]{1,40}$/.test(k)) desc[k] = d;
    }
  }
  return {
    enabled: w.enabled === true,
    claim: str(w.claim, LIMITS.claim),
    about: str(w.about, LIMITS.about),
    showPrices: w.showPrices === true,
    imprint: str(w.imprint, LIMITS.imprint),
    privacy: str(w.privacy, LIMITS.privacy),
    serviceDescriptions: desc,
    // Altdaten ohne Schalter: bisherige Website-Zeiten sind zugleich die Praxis-Öffnungszeiten (storedPracticeHours)
    customHours: w.customHours === true,
  };
}

/** Eigene Website-Zeiten (settings.openingHours) validiert, sortiert und ins 5-Minuten-Raster eingerastet (ungültige verworfen). */
export function openingHours(settings: Record<string, unknown> | null | undefined): OpeningHour[] {
  return weekToList(weekFromList(settings?.openingHours));
}

/**
 * Zeiten, die die Website zeigt: eigens gepflegte Website-Zeiten (customHours; leer = alle Tage geschlossen) oder die
 * Praxis-Öffnungszeiten. Hat die Praxis keine gepflegt, zeigt die Website KEINE Zeiten (kein interner Standardwert).
 */
export function websiteOpeningHours(settings: Record<string, unknown> | null | undefined): OpeningHour[] {
  if (websiteSettings(settings).customHours) return openingHours(settings);
  const stored = storedPracticeHours(settings);
  return stored ? weekToList(stored) : [];
}

export function homeVisitAreas(settings: Record<string, unknown> | null | undefined): string[] {
  const raw = settings?.homeVisitAreas;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((a) => str(a, LIMITS.area)).filter(Boolean))].slice(0, LIMITS.areas);
}

/** "Hohen Neuendorf, Stolpe; Birkenwerder\n…" → Liste */
export function parseAreas(input: string): string[] {
  return [...new Set(input.split(/[,;\n]/).map((a) => a.trim().slice(0, LIMITS.area)).filter(Boolean))].slice(0, LIMITS.areas);
}

/** Tarife, in denen die Website als Zusatzmodul buchbar ist (organizations.settings.websiteAddon). */
export const WEBSITE_ADDON_PLANS: readonly PlanId[] = ["starter"];
export const WEBSITE_ADDON_CENTS = 900;
export const websiteAddonActive = (settings: Record<string, unknown> | null | undefined) => settings?.websiteAddon === true;

export type WebsiteEntitlement = { entitled: boolean; source: "plan" | "addon" | null; addonAvailable: boolean; reason: string | null };

export function websiteEntitlement(org: OrgBilling, settings: Record<string, unknown> | null | undefined, now = new Date()): WebsiteEntitlement {
  const e = entitlements(org, now);
  const addonAvailable = WEBSITE_ADDON_PLANS.includes(e.plan);
  if (e.readOnly) return { entitled: false, source: null, addonAvailable, reason: "Die Praxis ist im Nur-Lesen-Modus – die Website ist offline." };
  if (e.features.has("website")) return { entitled: true, source: "plan", addonAvailable: false, reason: null };
  if (addonAvailable && websiteAddonActive(settings)) return { entitled: true, source: "addon", addonAvailable, reason: null };
  return {
    entitled: false,
    source: null,
    addonAvailable,
    reason: addonAvailable
      ? `Die Praxis-Website ist im Tarif „${e.planLabel}“ als Zusatzmodul buchbar (${WEBSITE_ADDON_CENTS / 100} €/Monat, vorläufig).`
      : `Die Praxis-Website ist im Tarif „${e.planLabel}“ nicht enthalten.`,
  };
}

/** Website öffentlich sichtbar? (eingeschaltet + Tarif/Zusatzmodul + nicht im Nur-Lesen-Modus) */
export function websitePublished(org: OrgBilling & { settings: Record<string, unknown> | null }, now = new Date()): boolean {
  return websiteSettings(org.settings).enabled && websiteEntitlement(org, org.settings, now).entitled;
}

/** Vorschläge für Kurzbeschreibungen bekannter Leistungen (die Praxis kann sie überschreiben). */
const DEFAULT_DESCRIPTIONS: [RegExp, string][] = [
  [/komplex/i, "Fachgerechte Behandlung von Nägeln und Haut – Hornhaut, Hühneraugen und Nagelprobleme, auch beim diabetischen Fuß."],
  [/spange|onyfix/i, "Sanfte Korrektur eingewachsener oder eingerollter Nägel – ohne Operation."],
  [/prothet/i, "Wiederaufbau verletzter oder fehlender Nagelteile mit Kunststoff – optisch und schützend."],
  [/orthos/i, "Individuell angefertigte Silikon-Orthosen zur Entlastung und Korrektur von Zehenfehlstellungen."],
  [/plasma/i, "Kaltplasma zur Unterstützung bei Nagelpilz und schlecht heilenden Wunden."],
  [/hausbesuch/i, "Wir kommen zu Ihnen nach Hause oder in die Pflegeeinrichtung."],
  [/hornhaut/i, "Schonende Abtragung von Hornhaut und Schwielen."],
  [/nagel/i, "Fachgerechtes Kürzen und Bearbeiten verdickter oder schwieriger Nägel."],
  [/kosmet/i, "Pflegende Fußbehandlung zum Wohlfühlen."],
];

export function defaultServiceDescription(name: string): string {
  return DEFAULT_DESCRIPTIONS.find(([re]) => re.test(name))?.[1] ?? "";
}

/** Kartenlink ohne Einbettung/Tracking (OpenStreetMap-Suche). */
export function mapLink(parts: (string | null | undefined)[]): string | null {
  const q = parts.filter(Boolean).join(", ");
  return q ? `https://www.openstreetmap.org/search?query=${encodeURIComponent(q)}` : null;
}

/**
 * Wählbare Form einer frei eingegebenen Telefonnummer: „+…“ mit Landesvorwahl, wenn eine führende 0/00/+ da ist, sonst
 * die Ziffern. „(0)“ nach der Landesvorwahl („+49 (0)30 …“) wird nicht mitgewählt; bei +49 auch keine 0 ohne Klammern.
 */
function dialNumber(phone: string): string {
  const international = /^\s*\(?\s*(\+|00)/.test(phone);
  const digits = (international ? phone.replace(/\(\s*0\s*\)/, "") : phone).replace(/\D/g, "");
  if (international) return `+${(/^\s*\(?\s*\+/.test(phone) ? digits : digits.slice(2)).replace(/^490+/, "49")}`;
  // alle führenden Nullen weg: „(0)0900 …“ ist dieselbe Sondernummer wie „0900 …“
  return digits.startsWith("0") ? `+49${digits.replace(/^0+/, "")}` : digits;
}

/** tel:-Link aus einer frei eingegebenen Telefonnummer */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone || phone.replace(/[^\d+]/g, "").length < 5) return null;
  return `tel:${dialNumber(phone)}`;
}

/** Hinweis statt eines Direktlinks bei isSpecialOrForeignNumber */
export const SPECIAL_NUMBER_HINT = "Sondernummer/Ausland – bitte vor dem Anruf prüfen";

/**
 * Nummern, die eine unbekannte Person nicht per Tipp anrufen lassen darf (Rückruf aus der Online-Buchung): Ausland und
 * teure Sondernummern – 0900/0190, 0137/0138, 0180, Auskunft 118xx, Einwahl über andere Anbieter (010xx).
 */
export function isSpecialOrForeignNumber(phone: string): boolean {
  const n = dialNumber(phone);
  if (n.startsWith("+") && !n.startsWith("+49")) return true;
  return /^(900|190|13[78]|180|118|10)/.test(n.replace(/^\+49/, ""));
}

/** Nur http(s)-Links aus Einstellungen übernehmen. */
export function safeUrl(u: unknown): string | null {
  if (typeof u !== "string" || !u.trim()) return null;
  try {
    const url = new URL(u.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}
