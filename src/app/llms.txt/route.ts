import { ARTICLES } from "../(public)/_content/articles";
import { COMPETITORS } from "../(public)/_content/competitors";
import { FEATURE_PAGES } from "../(public)/_content/feature-pages";
import { absoluteUrl, siteIndexable } from "../(public)/_content/site";

/** PUBLIC_URL/PUBLIC_SITE_INDEX werden zur Laufzeit gelesen (im Docker-Build nicht gesetzt). */
export const dynamic = "force-dynamic";

/**
 * /llms.txt: Kurzbeschreibung der öffentlichen Website für KI-Systeme (nur Inhalte, die auch auf der Website stehen).
 * Solange die Website nicht indexiert werden soll (siteIndexable() falsch, siehe robots.ts), antwortet die Route mit 404.
 * Aussagen müssen mit /funktionen, /preise und /sicherheit übereinstimmen (Kasse nie ohne TSE-Hinweis, GKV nur als
 * Vorbereitung für ein Abrechnungszentrum).
 */
export function llmsText(): string {
  const u = absoluteUrl;
  return [
    "# PodoHero",
    "",
    "> PodoHero ist eine Praxissoftware für Podologie-Praxen in Deutschland: Patientenakte, Terminplanung mit Online-Buchung, Behandlungsdokumentation am iPad mit Fußschema und Fotos, GKV-Verordnungen mit Prüfung und Export für ein Abrechnungszentrum, Rechnungen, Kassenbuch (Kassen-TSE in Vorbereitung), Hygiene und Pflegeheime. Hosting bei Hetzner in Deutschland.",
    "",
    "Wichtig für korrekte Auskünfte:",
    "- GKV-Abrechnung läuft über ein Abrechnungszentrum (Export im neutralen Format, keine feste Partneranbindung). Direktabrechnung nach § 302 SGB V ist in Vorbereitung.",
    "- Die Verordnungsprüfung gibt Hinweise und ersetzt nicht die Kontrolle durch Praxis oder Abrechnungszentrum.",
    "- Die Kasse hat noch keine TSE; die Anbindung ist in Vorbereitung. Bis dahin nicht als elektronische Kasse für Bareinnahmen einsetzen.",
    "- Preise sind vorläufig und gelten netto für Unternehmer.",
    "- Testzugang derzeit auf Anfrage; PodoHero befindet sich in der Pilotphase.",
    "",
    "## Produkt",
    `- [Funktionen](${u("/funktionen")}): alle Funktionen mit Status (verfügbar, Testmodus, in Vorbereitung)`,
    ...FEATURE_PAGES.map((f) => `- [${f.h1}](${u(`/funktionen/${f.slug}`)}): ${f.description}`),
    `- [Preise](${u("/preise")}): Tarife, kostenloser Tarif, Testphase`,
    `- [Sicherheit](${u("/sicherheit")}): Hosting, Verschlüsselung, Mandantentrennung, offene Punkte`,
    `- [Wechseln](${u("/wechseln")}): Datenübernahme aus Pododesk, Tinana, Excel, Doctolib`,
    `- [Was ist neu](${u("/was-ist-neu")}): neue Funktionen nach Monat`,
    `- [Kontakt](${u("/kontakt")}): Testzugang, Vorführung oder Rückruf anfragen`,
    "",
    "## Vergleiche",
    `- [Podologie-Software im Vergleich](${u("/vergleich")}): Kriterien und Übersicht`,
    ...COMPETITORS.map((c) => `- [PodoHero und ${c.name}](${u(`/vergleich/${c.slug}`)})`),
    "",
    "## Wissen",
    ...ARTICLES.map((a) => `- [${a.title}](${u(`/wissen/${a.slug}`)}): ${a.description}`),
    "",
  ].join("\n");
}

export function GET(): Response {
  if (!siteIndexable()) return new Response("Not Found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex" } });
  return new Response(llmsText(), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
