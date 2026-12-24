/**
 * Oberste Pfadteile aller Seiten und API-Routen, die eine Anmeldung brauchen. Dient NUR der Anzeige: Ohne Sitzung führen
 * sie zur Anmeldung, jede andere Adresse zeigt 404 (src/proxy.ts). Der Zugriffsschutz hängt nicht an dieser Liste – ein
 * fehlender Eintrag macht die Seite ohne Sitzung unauffindbar, nicht lesbar. route-protection.test.ts gleicht sie mit dem
 * Routenbaum ab und nennt fehlende Einträge.
 */
export const PROTECTED_ROOTS: ReadonlySet<string> = new Set([
  "api", "auswertung", "bereiche", "bewertungen", "doku", "einstellungen", "entsperren", "gutscheine", "heute",
  "hygiene", "kalender", "kasse", "kunden", "neuigkeiten", "news", "nur-lesen", "pflegeheime", "plattform",
  "posteingang", "produkte", "rechnungen", "team", "telefon", "touren", "verordnungen", "willkommen",
]);

export function isProtectedRoot(pathname: string): boolean {
  return PROTECTED_ROOTS.has(pathname.split("/")[1] ?? "");
}

/** Adresse ohne Seite: Unterstrich-Ordner werden von Next.js nie zu Routen (Test in route-protection.test.ts). */
export const NOT_FOUND_PATH = "/_unbekannte-adresse";
