/**
 * Pfade der öffentlichen Website (src/app/(public)) ohne /aktion – nur Texte und Bilder, nie Praxis- oder Patientendaten.
 * Gebraucht für „Zurück“ aus dem Browser-Zwischenspeicher (bfcacheScript). src/security/public-site.test.ts gleicht die
 * Liste mit dem Routenbaum ab. Fehlt ein Pfad, wird er bei „Zurück“ nur unnötig neu geladen (sicherer Fall).
 */
export const PUBLIC_SITE_PATHS = [
  "/agb", "/app", "/avv", "/datenschutz", "/funktionen", "/impressum", "/kontakt", "/preise", "/sicherheit", "/tom",
  "/unterauftragnehmer", "/vergleich", "/was-ist-neu", "/wechseln", "/wissen",
] as const;

/**
 * Skript für den <head> (vor allen anderen): Seiten aus dem Browser-Zwischenspeicher („Zurück“, bfcache) neu laden, damit
 * nach Abmeldung oder im Übergabe-Modus keine Patientendaten wieder erscheinen – der Server prüft dann Sitzung und Sperre.
 * Ausnahme: Das Dokument hat seit dem Laden NUR Seiten der öffentlichen Website gezeigt. Wechselt es ohne Neuladen in die
 * App (history.pushState/replaceState, popstate), merkt es sich das: Next.js hält dann App-Seiten im Speicher, auch wenn
 * gerade wieder eine Website-Seite zu sehen ist. Unbekannter Pfad = neu laden.
 */
export function bfcacheScript(): string {
  const re = `/^\\/(?:(?:${PUBLIC_SITE_PATHS.map((p) => p.slice(1)).join("|")})(?:\\/.*)?)?$/`;
  return `(function(){var site=${re},app=false,look=function(){if(!site.test(location.pathname))app=true};look();['pushState','replaceState'].forEach(function(k){var f=history[k];history[k]=function(){var r=f.apply(this,arguments);look();return r}});addEventListener('popstate',look);addEventListener('pageshow',function(e){look();if(e.persisted&&app)location.reload()})})();`;
}
