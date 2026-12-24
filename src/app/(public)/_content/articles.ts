/**
 * Wissensbereich (/wissen): sachliche Praxis-Artikel für Podologie-Praxen.
 * Rechtliche/steuerliche Aussagen nur mit Quelle (Gesetzestext, G-BA, Behörden); keine Rechts- oder Steuerberatung.
 * Vor Änderungen Quellen erneut prüfen und `modified` anpassen.
 */
import { PRACTICE_ARTICLES } from "./articles-praxis";
import { G, PODOLOGY_ADMISSION, PODOLOGY_CONTRACT } from "./article-sources";
import type { Source } from "./competitors";

export type ArticleSection = { heading: string; paragraphs?: string[]; list?: string[]; ordered?: boolean; /** Absätze nach der Liste */ after?: string[]; /** Links unter dem Abschnitt; https-Adressen öffnen in neuem Tab */ links?: { href: string; label: string }[] };

/** Checkliste zum Ausdrucken (print-checklist.tsx) */
export type PrintChecklist = { title: string; note: string; groups: { heading: string; items: string[] }[] };

export type Article = {
  slug: string;
  title: string;
  /** Kürzerer Titel für <title>/Open Graph (H1 und Article-Schema behalten `title`) */
  seoTitle?: string;
  description: string;
  /** „Kurz gesagt“: Antwort in zwei bis drei Sätzen direkt unter der H1 – nur Aussagen, die im Artikel belegt sind */
  summary: string;
  /** Häufige Fragen (sichtbar + FAQPage-Schema) – Antworten nur aus dem belegten Artikeltext */
  faq?: readonly (readonly [string, string])[];
  /** Slugs verwandter Artikel für „Weitere Artikel“ (Reihenfolge = Anzeige) */
  related?: string[];
  /** ISO-Datum */
  published: string;
  modified: string;
  minutes: number;
  topic: "Abrechnung" | "Steuern" | "Verordnungen" | "Hygiene" | "Organisation" | "Telematikinfrastruktur" | "Gründung";
  intro: string;
  sections: ArticleSection[];
  /** Druckbare Checkliste nach den Abschnitten */
  print?: PrintChecklist;
  sources: Source[];
  /** Weiterführend in PodoHero */
  feature?: { href: string; label: string };
  legal: boolean;
};

const FRAME_PLAN = "https://www.gesunde.sachsen.de/download/Rahmenhygieneplan-Podologie.pdf";
const FRAME_PLAN_BERLIN =
  "https://www.berlin.de/ba-tempelhof-schoeneberg/_assets/politik-und-verwaltung/aemter/gesundheitsamt/hygiene-und-umweltmedizin/rahmenhygieneplan-podologie.pdf";
const FRAME_PLAN_BAYERN = "https://www.podo-deutschland.de/wp-content/uploads/2026/11/Rahmenhygieneplan_Stand_11_2023.pdf";
const INSPECTION_FORM = "https://www.gesunde.sachsen.de/download/Begehungsbogen-Podologie.pdf";

export const ARTICLES: Article[] = [
  ...PRACTICE_ARTICLES,
  {
    slug: "sammelrechnung-und-quittung-podologie",
    title: "Sammelrechnung und Quittung in der Podologie",
    description: "Quittung oder Rechnung? Pflichtangaben, Kleinbetragsrechnung bis 250 €, Sammelrechnung fürs Pflegeheim und Aufbewahrung – Überblick für Podologie-Praxen.",
    summary:
      "Eine Quittung reicht, wenn die Leistung sofort bezahlt wird und der Beleg die Pflichtangaben enthält; bis 250 Euro brutto genügen die vereinfachten Angaben der Kleinbetragsrechnung (§ 33 UStDV). Eine Sammelrechnung fasst mehrere Behandlungen zusammen, etwa alle eines Monats – als Leistungszeitraum genügt der Kalendermonat (§ 31 Abs. 4 UStDV).",
    faq: [
      ["Reicht eine Quittung statt einer Rechnung?", "Ja, wenn die Leistung sofort bezahlt wird und der Beleg die Pflichtangaben enthält. Steuerlich ist auch eine Quittung eine Rechnung. Bis 250 Euro brutto genügen die vereinfachten Angaben nach § 33 UStDV."],
      ["Was muss auf einer Sammelrechnung stehen?", "Alle Pflichtangaben nach § 14 Abs. 4 UStG, darunter Rechnungsnummer, Ausstellungsdatum, Steuernummer oder USt-IdNr. und Steuersatz oder Hinweis auf die Steuerbefreiung. Zusätzlich wichtig: der Leistungszeitraum – bei mehreren Leistungen genügt der Kalendermonat (§ 31 Abs. 4 UStDV) –, der Rechnungsempfänger mit vollständiger Anschrift und nachvollziehbare Positionen mit Datum und Leistung. Leistungen, die schon per Quittung bezahlt wurden, werden nicht nochmals berechnet, sondern als bereits bezahlt angerechnet."],
      ["Wie lange muss ich Rechnungen aufbewahren?", "Rechnungen sind Buchungsbelege. Für sie gilt nach § 147 Abs. 3 AO eine Aufbewahrungsfrist von acht Jahren (seit 2025; vorher zehn Jahre). Die Frist beginnt mit dem Schluss des Kalenderjahres, in dem die Rechnung ausgestellt wurde. Die Behandlungsdokumentation ist davon unabhängig zehn Jahre nach Abschluss der Behandlung aufzubewahren (§ 630f Abs. 3 BGB)."],
      ["Darf ich die Rechnung an Angehörige oder das Pflegeheim schicken?", "Nur mit Einwilligung der Patientin bzw. des Patienten oder mit nachgewiesener Vertretungsbefugnis, zum Beispiel einer Betreuung mit passendem Aufgabenkreis. Rechnungen enthalten Gesundheitsdaten und unterliegen der Schweigepflicht (§ 203 StGB) und dem Datenschutz."],
    ],
    related: ["umsatzsteuer-podologie-paragraf-4-nr-14-ustg", "hausbesuche-und-pflegeheime-organisieren", "verordnung-df-nf-qf-praxissoftware"],
    published: "2026-11-13",
    modified: "2026-12-23",
    minutes: 6,
    topic: "Abrechnung",
    intro:
      "Viele podologische Praxen kassieren Selbstzahler-Leistungen direkt nach der Behandlung – bar oder mit Karte. Andere rechnen monatlich ab, etwa mit Pflegeheimen oder Angehörigen. Beides ist möglich, wenn die Belege die gesetzlichen Angaben enthalten und lückenlos nummeriert sind.",
    sections: [
      {
        heading: "Quittung, Rechnung, Sammelrechnung – die Begriffe",
        list: [
          "Quittung: Beleg über eine sofort bezahlte Leistung. Steuerlich ist auch eine Quittung eine Rechnung, wenn sie die Pflichtangaben enthält.",
          "Rechnung: Beleg über eine Leistung, die später bezahlt wird (z. B. per Überweisung mit Zahlungsziel).",
          "Sammelrechnung: eine Rechnung über mehrere Leistungen – etwa alle Behandlungen eines Monats für eine Person oder für mehrere Bewohner:innen eines Pflegeheims.",
        ],
      },
      {
        heading: "Pflichtangaben einer Rechnung",
        paragraphs: [
          "§ 14 Abs. 4 UStG nennt die Pflichtangaben: vollständiger Name und Anschrift von Praxis und Empfänger:in, Steuernummer oder USt-IdNr., Ausstellungsdatum, eine fortlaufende, einmalig vergebene Rechnungsnummer, Menge und Art der Leistung, Zeitpunkt bzw. Zeitraum der Leistung, Entgelt sowie Steuersatz und Steuerbetrag – oder ein Hinweis auf die Steuerbefreiung.",
          "Für steuerfreie Heilbehandlungen gehört deshalb ein Hinweis wie „umsatzsteuerfrei nach § 4 Nr. 14 Buchst. a UStG“ auf den Beleg. Bei kosmetischen Leistungen wird Umsatzsteuer ausgewiesen – außer bei Kleinunternehmer:innen nach § 19 UStG, die stattdessen auf die Kleinunternehmerregelung hinweisen.",
        ],
      },
      {
        heading: "Kleinbetragsrechnung bis 250 Euro",
        paragraphs: [
          "Für Rechnungen bis 250 Euro brutto erlaubt § 33 UStDV vereinfachte Angaben: Name und Anschrift der Praxis, Ausstellungsdatum, Menge und Art der Leistung, Bruttobetrag sowie Steuersatz – oder der Hinweis auf die Steuerbefreiung. Name und Anschrift der Patientin bzw. des Patienten sind dann nicht zwingend, in der Praxis aber oft sinnvoll (Zuordnung, Erstattung durch Versicherungen).",
        ],
      },
      {
        heading: "Sammelrechnung: worauf es ankommt",
        list: [
          "Leistungszeitraum angeben: Bei mehreren Leistungen genügt der Kalendermonat als Leistungszeitraum (§ 31 Abs. 4 UStDV).",
          "Jede Behandlung nur einmal abrechnen: Leistungen, die schon per Quittung bezahlt wurden, nicht nochmals berechnen – sondern als bereits bezahlt anrechnen.",
          "Rechnungsempfänger klären: Pflegeheim, Angehörige oder Betreuer:in – mit vollständiger Anschrift.",
          "Positionen nachvollziehbar beschreiben: Datum, Leistung, ggf. Person – aber keine Diagnosen auf die Rechnung schreiben, die nicht nötig sind.",
        ],
      },
      {
        heading: "E-Rechnung und Schweigepflicht",
        paragraphs: [
          "Seit 2025 gilt für Rechnungen an andere Unternehmen – etwa an ein Pflegeheim als Rechnungsempfänger – schrittweise die Pflicht zur elektronischen Rechnung (E-Rechnung). Ausgenommen sind unter anderem Rechnungen über steuerfreie Leistungen nach § 4 Nr. 8 bis 29 UStG und Kleinbetragsrechnungen. Ob und ab wann das für Ihre Praxis gilt, lassen Sie bitte steuerlich prüfen.",
          "Rechnungen enthalten Gesundheitsdaten (welche Behandlung, wann, bei wem). Sie unterliegen der Schweigepflicht (§ 203 StGB) und dem Datenschutz (DSGVO). Rechnungen an Dritte – Angehörige, Betreuer:innen oder ein Pflegeheim – nur mit Einwilligung der Patientin bzw. des Patienten oder mit nachgewiesener Vertretungsbefugnis (z. B. Betreuung mit passendem Aufgabenkreis).",
        ],
      },
      {
        heading: "Nummernkreise, Storno und Aufbewahrung",
        paragraphs: [
          "Rechnungsnummern müssen einmalig sein; getrennte Nummernkreise (z. B. für Quittungen und Sammelrechnungen) sind zulässig. Ausgestellte Rechnungen werden nicht geändert, sondern mit einer Stornorechnung korrigiert.",
          "Rechnungen sind Buchungsbelege. Für sie gilt nach § 147 Abs. 3 AO eine Aufbewahrungsfrist von acht Jahren (seit 2025; vorher zehn Jahre), umsatzsteuerlich ergänzt durch § 14b UStG. Die Frist beginnt mit dem Schluss des Kalenderjahres, in dem die Rechnung ausgestellt wurde (§ 147 Abs. 4 AO). Die Behandlungsdokumentation ist davon unabhängig nach § 630f Abs. 3 BGB zehn Jahre nach Abschluss der Behandlung aufzubewahren.",
        ],
      },
      {
        heading: "So unterstützt PodoHero",
        links: [
          { href: "/funktionen#rechnungen", label: "Rechnungen und Sammelrechnung in PodoHero" },
          { href: "/wissen/umsatzsteuer-podologie-paragraf-4-nr-14-ustg", label: "Umsatzsteuer bei podologischen Leistungen" },
        ],
        paragraphs: [
          "PodoHero vergibt lückenlose Nummernkreise je Belegart, sperrt ausgestellte Belege gegen Änderungen und erstellt Sammelrechnungen für Pflegeheime aus den Behandlungen des Besuchstags. Bereits bezahlte Quittungen lassen sich mit ihren Leistungen in die Sammelrechnung übernehmen und werden als „bereits bezahlt“ angerechnet; Anzahlungen vor der Behandlung (z. B. Nagelspange) ebenso.",
        ],
      },
    ],
    sources: [
      { label: "§ 14 UStG – Ausstellung von Rechnungen", url: G("ustg_1980/__14.html") },
      { label: "§ 31 UStDV – Angaben in der Rechnung", url: G("ustdv_1980/__31.html") },
      { label: "§ 33 UStDV – Rechnungen über Kleinbeträge", url: G("ustdv_1980/__33.html") },
      { label: "§ 147 AO – Ordnungsvorschriften für die Aufbewahrung von Unterlagen", url: G("ao_1977/__147.html") },
      { label: "§ 14b UStG – Aufbewahrung von Rechnungen", url: G("ustg_1980/__14b.html") },
      { label: "§ 630f BGB – Dokumentation der Behandlung", url: G("bgb/__630f.html") },
      { label: "§ 203 StGB – Verletzung von Privatgeheimnissen", url: G("stgb/__203.html") },
    ],
    feature: { href: "/funktionen#rechnungen", label: "Rechnungen, Kassenbuch & Gutscheine in PodoHero" },
    legal: true,
  },
  {
    slug: "umsatzsteuer-podologie-paragraf-4-nr-14-ustg",
    title: "Umsatzsteuer bei podologischen Leistungen (§ 4 Nr. 14 UStG) – Überblick",
    seoTitle: "Umsatzsteuer Podologie: § 4 Nr. 14 UStG erklärt",
    description: "Wann sind podologische Leistungen umsatzsteuerfrei, wann fallen 19 % an? Heilbehandlung, kosmetische Fußpflege, Produkte, Gutscheine, Kleinunternehmer.",
    summary:
      "Podologische Heilbehandlungen durch Podolog:innen mit Erlaubnis nach dem Podologengesetz sind nach § 4 Nr. 14 Buchst. a UStG umsatzsteuerfrei, wenn sie ein therapeutisches Ziel haben. Kosmetische Fußpflege und der Verkauf von Pflegeprodukten sind in der Regel steuerpflichtig.",
    faq: [
      ["Ist die Nagelkorrekturspange umsatzsteuerfrei?", "In der Regel ja, wenn sie bei einem eingewachsenen Nagel mit Befund therapeutisch begründet ist."],
      ["Muss ich auf Cremes und Pflegeprodukte Umsatzsteuer berechnen?", "Der Verkauf von Cremes, Einlagen oder Pflegeprodukten ist ein eigener Umsatz und in der Regel steuerpflichtig (Ausnahme: Kleinunternehmerregelung nach § 19 UStG)."],
      ["Sind Selbstzahler-Leistungen umsatzsteuerfrei?", "Auch Selbstzahler-Leistungen können steuerfrei sein, wenn ein therapeutisches Ziel besteht und dokumentiert ist. Eine ärztliche Verordnung ist ein Indiz dafür. Kosmetische Fußpflege, Nagellack und Wellness-Anwendungen sind steuerpflichtig."],
      ["Wie rechne ich Heilbehandlung und kosmetische Leistung zusammen ab?", "Gemischte Rechnungen werden nach Positionen getrennt mit dem jeweils richtigen Steuersatz ausgewiesen. Die Behandlungsdokumentation sollte Befund und Behandlungsziel festhalten."],
      ["Welche Grenzen gelten für die Kleinunternehmerregelung?", "Seit 2025 gelten 25.000 Euro Gesamtumsatz im Vorjahr und 100.000 Euro im laufenden Jahr (§ 19 UStG). Bestimmte steuerfreie Umsätze, darunter Heilbehandlungen nach § 4 Nr. 14 UStG, bleiben bei der Berechnung des Gesamtumsatzes außer Betracht. Ob sich die Regelung lohnt, sollte die Steuerberatung beurteilen."],
    ],
    related: ["sammelrechnung-und-quittung-podologie", "verordnung-df-nf-qf-praxissoftware", "hausbesuche-und-pflegeheime-organisieren"],
    published: "2026-11-13",
    modified: "2026-12-23",
    minutes: 6,
    topic: "Steuern",
    intro:
      "Podologische Behandlungen sind häufig umsatzsteuerfrei – aber nicht automatisch alles, was in einer Podologie-Praxis passiert. Entscheidend ist das therapeutische Ziel der jeweiligen Leistung.",
    sections: [
      {
        heading: "Die Grundregel",
        paragraphs: [
          "Nach § 4 Nr. 14 Buchst. a UStG sind Heilbehandlungen im Bereich der Humanmedizin steuerfrei, die im Rahmen der Ausübung eines Heilberufs oder einer ähnlichen heilberuflichen Tätigkeit durchgeführt werden. Podologinnen und Podologen mit Erlaubnis nach dem Podologengesetz üben eine solche Tätigkeit aus (Abschnitt 4.14.4 des Umsatzsteuer-Anwendungserlasses). Fußpflege durch Personen ohne Erlaubnis nach dem Podologengesetz ist in der Regel nicht befreit; Sonderfälle (Übergangs- bzw. Bestandsschutz) klären Sie mit der Steuerberatung.",
          "Steuerfrei ist dabei nur die Heilbehandlung: Sie muss der Diagnose, Behandlung oder Vorbeugung von Krankheiten dienen. Ein Indiz ist eine ärztliche Verordnung; auch Selbstzahler-Leistungen können steuerfrei sein, wenn ein therapeutisches Ziel besteht und dokumentiert ist.",
        ],
      },
      {
        heading: "Typische Fälle in der Praxis",
        list: [
          "Podologische Komplexbehandlung bei diabetischem Fußsyndrom (Verordnung): in der Regel steuerfrei.",
          "Nagelkorrekturspange bei eingewachsenem Nagel mit Befund: in der Regel steuerfrei, wenn therapeutisch begründet.",
          "Kosmetische Fußpflege, Nagellack, Wellness-Anwendungen: steuerpflichtig (Regelsteuersatz).",
          "Verkauf von Cremes, Einlagen oder Pflegeprodukten: eigener Umsatz, in der Regel steuerpflichtig.",
          "Gutscheine: Einzweck- und Mehrzweckgutscheine werden unterschiedlich behandelt (§ 3 Abs. 13–15 UStG) – maßgeblich ist, ob die geschuldete Steuer beim Verkauf schon feststeht.",
        ],
      },
      {
        heading: "Dokumentation als Nachweis",
        paragraphs: [
          "Weil es auf das therapeutische Ziel ankommt, sollte die Behandlungsdokumentation den Befund und das Behandlungsziel festhalten. Gemischte Rechnungen (Heilbehandlung und kosmetische Leistung) werden nach Positionen getrennt mit dem jeweils richtigen Steuersatz ausgewiesen.",
        ],
      },
      {
        heading: "Kleinunternehmerregelung",
        paragraphs: [
          "Wer nur geringe steuerpflichtige Umsätze hat, kann die Kleinunternehmerregelung nach § 19 UStG nutzen. Seit 2025 gelten als Grenzen 25.000 Euro Gesamtumsatz im Vorjahr und 100.000 Euro im laufenden Jahr. Bei der Berechnung des Gesamtumsatzes bleiben bestimmte steuerfreie Umsätze – darunter Heilbehandlungen nach § 4 Nr. 14 UStG – außer Betracht (§ 19 Abs. 2 UStG). Wird die 100.000-Euro-Grenze im laufenden Jahr überschritten, entfällt die Regelung ab diesem Umsatz. Ob sich die Regelung lohnt, sollte die Steuerberatung beurteilen.",
        ],
      },
      {
        heading: "So unterstützt PodoHero",
        links: [
          { href: "/funktionen#rechnungen", label: "Belege und Steuersätze in PodoHero" },
          { href: "/wissen/sammelrechnung-und-quittung-podologie", label: "Sammelrechnung und Quittung" },
        ],
        paragraphs: [
          "Leistungen tragen in PodoHero einen Steuersatz. Bei 0 % fragt der „USt-Wächter“ vor dem Ausstellen nach dem therapeutischen Ziel und schreibt den Hinweis auf die Steuerbefreiung auf den Beleg. Die Kleinunternehmerregelung lässt sich in den Praxisdaten einstellen.",
        ],
      },
    ],
    sources: [
      { label: "§ 4 UStG – Steuerbefreiungen (Nr. 14)", url: G("ustg_1980/__4.html") },
      { label: "§ 19 UStG – Besteuerung der Kleinunternehmer", url: G("ustg_1980/__19.html") },
      { label: "§ 3 UStG – Lieferung, sonstige Leistung (Gutscheine, Abs. 13–15)", url: G("ustg_1980/__3.html") },
      { label: "Podologengesetz (PodG)", url: G("podg/") },
      { label: "Umsatzsteuer-Anwendungserlass (Abschnitt 4.14.4) – Bundesfinanzministerium", url: "https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass.html" },
    ],
    feature: { href: "/funktionen#rechnungen", label: "USt-Logik und Belege in PodoHero" },
    legal: true,
  },
  {
    slug: "verordnung-df-nf-qf-praxissoftware",
    title: "Verordnung DF, NF, QF – was die Praxissoftware prüfen sollte",
    seoTitle: "Verordnung DF, NF, QF: Fristen und Prüfpunkte",
    description: "Diagnosegruppen DF, NF, QF und UI, 28-Tage-Frist, Einheiten und Unterbrechung: Was Sie bei podologischen GKV-Verordnungen prüfen sollten.",
    summary:
      "Die podologische Therapie kennt die Diagnosegruppen DF, NF, QF und UI. Die Behandlung muss grundsätzlich innerhalb von 28 Kalendertagen nach der Verordnung beginnen, bei dringlichem Bedarf innerhalb von 14 (§ 15 HeilM-RL). Eine Praxissoftware sollte Pflichtangaben, Fristen und verbrauchte Einheiten prüfen.",
    faq: [
      ["Bis wann muss die podologische Behandlung beginnen?", "Grundsätzlich innerhalb von 28 Kalendertagen nach der Verordnung, bei dringlichem Behandlungsbedarf innerhalb von 14 Kalendertagen (§ 15 HeilM-RL). Sonst verliert die Verordnung ihre Gültigkeit."],
      ["Wofür stehen DF, NF, QF und UI?", "DF steht für das diabetische Fußsyndrom, NF für Schädigungen am Fuß infolge einer sensiblen oder sensomotorischen Neuropathie, QF für Schädigungen am Fuß infolge eines Querschnittsyndroms. UI1 und UI2 betreffen den eingewachsenen Zehennagel zur Behandlung mit Nagelkorrekturspange."],
      ["Wird eine podologische Verordnung durch eine Unterbrechung ungültig?", "Ja, aber erst nach 12 Kalenderwochen ohne Behandlung: Dann verliert sie nach dem Vertrag nach § 125 SGB V für die Podologie ihre Gültigkeit (§ 7 Abs. 7). Gezählt wird ab dem letzten Behandlungstag, bei Nagelspangen auch ab dem letzten Kontrolltermin. Die 14-Tage-Regel aus § 16 Abs. 4 HeilM-RL gilt für die podologische Therapie ausdrücklich nicht."],
      ["Gibt es die Blankoverordnung in der Podologie?", "Nach unserem Stand vom 24.12.2026 noch nicht. § 13a Abs. 2 HeilM-RL nennt zwar für die podologische Therapie schon eine Höchstdauer von 40 Wochen ab Verordnungsdatum. Die Blankoverordnung gilt aber nur für Diagnosen, die ein Vertrag nach § 125a SGB V festlegt. Einen solchen Vertrag für die Podologie führt der GKV-Spitzenverband nicht auf, nur für Ergotherapie und Physiotherapie."],
    ],
    related: ["hausbesuche-und-pflegeheime-organisieren", "sammelrechnung-und-quittung-podologie", "hygieneplan-podologie-checkliste"],
    published: "2026-11-13",
    modified: "2026-12-24",
    minutes: 5,
    topic: "Verordnungen",
    intro:
      "Formfehler auf Verordnungen kosten Geld: Abrechnungszentren und Krankenkassen setzen ab, wenn Fristen oder Pflichtangaben nicht stimmen. Eine Praxissoftware kann viele Prüfungen übernehmen – die fachliche Verantwortung bleibt in der Praxis.",
    sections: [
      {
        heading: "Die Diagnosegruppen der podologischen Therapie",
        list: [
          "DF – diabetisches Fußsyndrom.",
          "NF – Schädigungen am Fuß infolge einer sensiblen oder sensomotorischen Neuropathie (seit 1. Juli 2020 verordnungsfähig).",
          "QF – Schädigungen am Fuß infolge eines Querschnittsyndroms (seit 1. Juli 2020 verordnungsfähig).",
          "UI1 / UI2 – eingewachsener Zehennagel (Unguis incarnatus) zur Behandlung mit Nagelkorrekturspange.",
        ],
        paragraphs: ["Welche Diagnosegruppe zu welcher Indikation gehört und welche Heilmittel verordnet werden können, regelt die Heilmittel-Richtlinie des G-BA mit dem Heilmittelkatalog."],
      },
      {
        heading: "Fristen im Blick behalten",
        list: [
          "Behandlungsbeginn: grundsätzlich innerhalb von 28 Kalendertagen nach Verordnung, bei dringlichem Behandlungsbedarf innerhalb von 14 Kalendertagen (§ 15 HeilM-RL). Sonst verliert die Verordnung ihre Gültigkeit.",
          "Unterbrechung: Nach 12 Kalenderwochen ohne Behandlung verliert die Verordnung ihre Gültigkeit (§ 7 Abs. 7 des Vertrags nach § 125 SGB V für die Podologie). Gezählt wird ab dem letzten Behandlungstag, bei Nagelspangen auch ab dem letzten Kontrolltermin. Die 14-Tage-Regel aus § 16 Abs. 4 HeilM-RL gilt für die podologische Therapie nicht.",
          "Frequenz und Einheiten: verbrauchte und offene Einheiten je Position mitzählen; Hinweis rechtzeitig vor der letzten Einheit (Folgeverordnung).",
        ],
      },
      {
        heading: "Blankoverordnung: für die Podologie noch ohne Vertrag",
        paragraphs: [
          "Bei einer Blankoverordnung legt die Praxis Heilmittel, Menge und Frequenz selbst fest. Die Heilmittel-Richtlinie nennt dafür in der podologischen Therapie eine Höchstdauer von 40 Wochen ab Verordnungsdatum (§ 13a Abs. 2). Diese Zahl allein reicht nicht: Für welche Diagnosen die Blankoverordnung gilt, muss ein Vertrag nach § 125a SGB V regeln.",
          "Für die Podologie gibt es bisher nur eine Vereinbarung vom 27. September 2021, in der GKV-Spitzenverband und Berufsverbände angekündigt haben, diesen Vertrag zu schließen. Auf der Vertragsseite des GKV-Spitzenverbands standen am 24. Dezember 2026 Verträge für Ergotherapie und Physiotherapie, keiner für die Podologie. Fragen Sie im Zweifel Ihren Berufsverband nach dem Stand.",
        ],
      },
      {
        heading: "Was eine Software prüfen sollte",
        ordered: true,
        list: [
          "Pflichtfelder erfasst: Diagnosegruppe, ICD-10, Heilmittel und Einheiten, Arzt-Angaben, Ausstellungsdatum.",
          "Ampel für den Behandlungsbeginn und kritische Fristen.",
          "Einheiten je Position mit Restzählung – jede dokumentierte Behandlung bucht eine Einheit.",
          "Zuzahlung und Befreiung vermerken.",
          "Abrechnungsreife markieren und gesammelt an das Abrechnungszentrum übergeben.",
          "Regelwerk versioniert: Welche Regeln galten zum Zeitpunkt der Prüfung?",
        ],
      },
      {
        heading: "So unterstützt PodoHero",
        links: [
          { href: "/funktionen/verordnungen", label: "GKV-Verordnungen in PodoHero" },
          { href: "/wissen/hausbesuche-und-pflegeheime-organisieren", label: "Hausbesuche und Pflegeheime organisieren" },
        ],
        paragraphs: [
          "PodoHero erfasst Verordnungen mit Positionen und Foto, zeigt eine Fristen-Ampel und zählt Einheiten bei jeder Behandlung. Abrechnungsreife Verordnungen gehen per Export an ein Abrechnungszentrum (Format vorab mit dem Zentrum klären; keine feste Partneranbindung), das die Übermittlung nach § 302 SGB V übernimmt. Die Prüfregeln sind versioniert; wir gleichen sie mit der jeweils aktuellen Heilmittel-Richtlinie ab, die fachliche Verantwortung bleibt bei der Praxis.",
        ],
      },
    ],
    sources: [
      { label: "G-BA – Heilmittel-Richtlinie (aktuelle, konsolidierte Fassung)", url: "https://www.g-ba.de/richtlinien/12/" },
      { label: "G-BA – HeilM-RL, Fassung vom 15.05.2025, in Kraft seit 05.08.2025 (PDF)", url: "https://www.g-ba.de/downloads/62-492-3865/HeilM-RL_2025-05-15_iK-2025-08-05.pdf" },
      { label: "G-BA – Verordnung von Heilmitteln", url: "https://www.g-ba.de/themen/veranlasste-leistungen/heilmittel/verordnung-heilmittel-vertragsaerzte/" },
      { label: "G-BA – Beschluss Podologische Therapie (NF/QF), 2020", url: "https://www.g-ba.de/downloads/39-261-4179/2020-02-20_HeilM-RL_Podologische-Therapie.pdf" },
      { label: "KVBW – FAQ Heilmittel", url: "https://www.kvbawue.de/praxis/verordnungen/heilmittel/faq" },
      { label: "GKV-Spitzenverband – Vertrag nach § 125 Abs. 1 SGB V Podologie, Lesefassung vom 17.06.2025 (PDF)", url: PODOLOGY_CONTRACT },
      { label: "§ 125a SGB V – Heilmittelversorgung mit erweiterter Versorgungsverantwortung", url: G("sgb_5/__125a.html") },
      { label: "GKV-Heilmittel – Verträge nach § 125a SGB V (abgerufen am 24.12.2026)", url: "https://www.gkv-heilmittel.de/fuer_heilmittelerbringer/vertraege/vertraege.jsp" },
      { label: "GKV-Spitzenverband – Vereinbarung zum Abschluss eines Vertrags nach § 125a SGB V, Podologie, 27.09.2021 (PDF)", url: "https://www.gkv-spitzenverband.de/media/dokumente/krankenversicherung/ambulante-leistungen/heilmittel/vertraege-125abs1/podologie/20210927-heilmittel-podologie-125a-blanko-vereinbarung-bf.pdf" },
      { label: "§ 125 SGB V – Verträge mit Leistungserbringern von Heilmitteln", url: G("sgb_5/__125.html") },
      { label: "§ 302 SGB V – Abrechnung der sonstigen Leistungserbringer", url: G("sgb_5/__302.html") },
    ],
    feature: { href: "/funktionen/verordnungen", label: "Verordnungen in PodoHero" },
    legal: true,
  },
  {
    slug: "hygieneplan-podologie-checkliste",
    title: "Hygieneplan Podologie: Checkliste für den Praxisalltag",
    seoTitle: "Hygieneplan Podologie: Checkliste mit Quellen",
    description: "Hygieneplan für die podologische Praxis: Flächen, Hände, Instrumentenaufbereitung, Sterilgut-Freigabe, Gerätefristen – als Checkliste mit Quellen.",
    summary:
      "Ein Hygieneplan für die Podologie regelt Flächen- und Händedesinfektion, die Aufbereitung der Instrumente mit validierten Verfahren (§ 8 MPBetreibV), die Freigabe jeder Sterilgut-Charge sowie Wartungs- und Prüffristen der Geräte – und hält das nachvollziehbar fest.",
    faq: [
      ["Gibt es eine Vorlage für den Hygieneplan?", "Ja. Rahmenhygienepläne für die Podologie haben unter anderem der Länder-Arbeitskreis, Berlin und Bayern veröffentlicht; die Links stehen im Artikel. Sie müssen die Vorlage an Ihre Praxis anpassen und aktuell halten."],
      ["Was gehört in einen Hygieneplan für die Podologie?", "Flächen- und Händehygiene, die Aufbereitung der Instrumente (Reinigung, Desinfektion, Verpackung, Sterilisation), die Freigabe jeder Sterilgut-Charge, Wartungs-, Validierungs- und Prüffristen der Geräte sowie die Dokumentation."],
      ["Was muss ich zu einer Sterilgut-Charge dokumentieren?", "Datum, Gerät, Zyklusnummer, Ergebnis der Indikatoren und die Freigabe durch eine berechtigte Person. Die Chargennummer wird in der Behandlungsdoku vermerkt – so lässt sich nachvollziehen, bei welchen Behandlungen welche Instrumente verwendet wurden."],
      ["Welche Vorschriften gelten für die Aufbereitung der Instrumente?", "§ 8 MPBetreibV verlangt geeignete validierte Verfahren, § 5 MPBetreibV die nötige Sachkenntnis. Eine ordnungsgemäße Aufbereitung wird vermutet, wenn die gemeinsame Empfehlung von KRINKO und BfArM von 2012 beachtet wird. Für den Arbeitsschutz gilt die TRBA 250; viele Bundesländer haben zusätzlich eigene Hygieneverordnungen."],
    ],
    related: ["podologie-praxis-gruenden", "hausbesuche-und-pflegeheime-organisieren", "ti-anbindung-podologie"],
    published: "2026-11-13",
    modified: "2026-12-24",
    minutes: 7,
    topic: "Hygiene",
    intro:
      "In der Podologie wird mit Instrumenten gearbeitet, die Haut und Nägel durchdringen oder verletzen können. Die Aufbereitung dieser Medizinprodukte und ein gelebter Hygieneplan gehören deshalb zu den wichtigsten Pflichten der Praxis.",
    sections: [
      {
        heading: "Vorlagen: Rahmenhygienepläne der Gesundheitsämter",
        paragraphs: [
          "Sie müssen nicht bei null anfangen. Rahmenhygienepläne beschreiben, was ein Hygieneplan enthalten sollte. Sie sind eine Grundlage, kein fertiger Plan: Räume, Geräte, Mittel und Zuständigkeiten Ihrer Praxis tragen Sie selbst ein. Fragen Sie Ihr Gesundheitsamt, welche Fassung in Ihrem Land gilt.",
          "Ohne einen Hygieneplan, den das ganze Team unterschrieben hat, gibt es keine Kassenzulassung (Anlage 5 zum Podologie-Vertrag, Ziffer 3.3.3).",
        ],
        links: [
          { href: FRAME_PLAN, label: "Rahmenhygieneplan Podologie des Länder-Arbeitskreises (PDF)" },
          { href: FRAME_PLAN_BERLIN, label: "Rahmenhygieneplan Berlin (PDF)" },
          { href: FRAME_PLAN_BAYERN, label: "Rahmenhygieneplan Bayern, Stand 11/2023 (PDF)" },
        ],
      },
      {
        heading: "Rechtlicher Rahmen (Überblick)",
        paragraphs: [
          "Die Aufbereitung von Medizinprodukten regelt § 8 der Medizinprodukte-Betreiberverordnung (MPBetreibV): Sie ist mit geeigneten validierten Verfahren durchzuführen; wer aufbereitet, braucht die dafür nötige Sachkenntnis (§ 5 MPBetreibV). Eine ordnungsgemäße Aufbereitung wird vermutet, wenn die gemeinsame Empfehlung der Kommission für Krankenhaushygiene und Infektionsprävention (KRINKO) beim RKI und des BfArM „Anforderungen an die Hygiene bei der Aufbereitung von Medizinprodukten“ (2012) beachtet wird. Für den Arbeitsschutz gilt die TRBA 250. Viele Bundesländer haben zusätzlich eigene Hygieneverordnungen; die Überwachung liegt beim Gesundheitsamt.",
        ],
      },
      {
        heading: "Checkliste: täglich",
        list: [
          "Flächendesinfektion des Behandlungsplatzes nach jeder Patientin bzw. jedem Patienten.",
          "Händehygiene: Desinfektionsmittel und Handschuhe aufgefüllt.",
          "Instrumente aufbereitet: Reinigung, Desinfektion, Verpackung, Sterilisation.",
          "Sterilisator: Tagesprüfung dokumentiert – Vakuum-, Helix- bzw. Bowie-Dick-Test je nach Gerät und Herstellerangaben.",
          "Absaugung und Fräse gereinigt, Filter geprüft.",
          "Sterilgut-Charge erst nach Freigabe verwenden; Chargennummer in der Behandlungsdoku vermerken.",
        ],
      },
      {
        heading: "Checkliste: wöchentlich und monatlich",
        list: [
          "Ultraschallbad: Lösung wechseln, Becken reinigen.",
          "Wasserführende Systeme spülen.",
          "Lagerung von Sterilgut prüfen (Verfallsdaten, Verpackung unbeschädigt).",
          "Materialbestand prüfen und nachbestellen.",
        ],
      },
      {
        heading: "Fristen für Geräte",
        list: [
          "Validierung der Aufbereitungsverfahren (Sterilisator, Siegelgerät, ggf. Thermodesinfektor) in den festgelegten Abständen.",
          "Wartung nach Herstellerangaben.",
          "Elektrische Prüfung ortsveränderlicher Geräte (z. B. nach DGUV Vorschrift 3).",
          "Einweisungen des Teams in Geräte dokumentieren.",
        ],
      },
      {
        heading: "Dokumentation, die sich bewährt",
        paragraphs: [
          "Jede Charge mit Datum, Gerät, Zyklusnummer, Ergebnis der Indikatoren und Freigabe durch eine berechtigte Person. So lässt sich bei einem Problem nachvollziehen, bei welchen Behandlungen welche Instrumente verwendet wurden (Rückverfolgung).",
        ],
      },
      {
        heading: "So unterstützt PodoHero",
        links: [
          { href: "/funktionen/hygiene", label: "Hygiene und Gerätebuch in PodoHero" },
          { href: "/wissen/hausbesuche-und-pflegeheime-organisieren", label: "Hausbesuche und Pflegeheime organisieren" },
        ],
        paragraphs: [
          "PodoHero führt Sterilgut-Chargen mit Freigabe, QR-Etiketten und Rückverfolgung bis zur Behandlung, ein Gerätebuch mit Wartungs-, Validierungs- und Prüffristen, eine Tages-Checkliste und eine Materialliste mit Mindestbestand. Fristen in den nächsten 30 Tagen erscheinen als Aufgabe.",
        ],
      },
    ],
    print: {
      title: "Hygieneplan prüfen: Checkliste zum Drucken",
      note: "Damit sehen Sie, ob Ihr Hygieneplan vollständig ist und gelebt wird. Die Punkte folgen dem Begehungsbogen des Landes Sachsen und Anlage 5 zum Podologie-Vertrag; Ihr Gesundheitsamt kann mehr verlangen.",
      groups: [
        {
          heading: "Hygieneplan und Team",
          items: [
            "Hygieneplan ist vorhanden, aktuell und für alle einsehbar",
            "Vom gesamten Team unterschrieben",
            "Reinigungs- und Desinfektionsplan hängt aus",
            "Belehrung des Teams mindestens einmal im Jahr, schriftlich festgehalten",
            "Hausbesuche sind im Plan geregelt",
          ],
        },
        {
          heading: "Hände, Flächen, Wäsche, Abfall",
          items: [
            "Flüssigseife, Händedesinfektionsmittel, Einmalhandtücher und Hautpflege sind da",
            "Für jedes Desinfektionsmittel stehen Konzentration und Einwirkzeit im Plan",
            "Kontaktflächen werden nach jeder Person desinfiziert",
            "Fußboden wird an jedem Arbeitstag gereinigt",
            "Einmalhandschuhe, Mundschutz und Schutzbrille liegen bereit",
            "Spitze und scharfe Gegenstände kommen in durchstichsichere Behälter",
          ],
        },
        {
          heading: "Instrumente aufbereiten",
          items: [
            "Mindestens fünf Instrumentensätze vorhanden",
            "Schriftliche Arbeitsanweisung für die Aufbereitung",
            "Rein und unrein sind getrennt",
            "Desinfektion der Instrumente wirkt viruzid",
            "Sterilisation im Dampfsterilisator oder Vertrag mit einer Aufbereitungsstelle",
            "Jede Charge ist kontrolliert, freigegeben und dokumentiert",
            "Verfahren sind validiert, der nächste Termin steht fest",
            "Aufbereitete Instrumente sind verpackt und geschützt gelagert",
          ],
        },
        {
          heading: "Geräte und Hausbesuche",
          items: [
            "Wartung und Funktionsprüfung von Sterilisator und Ultraschallbad sind erledigt",
            "Für jede besuchte Person ist ein eigener Instrumentensatz eingepackt",
            "Transportbehälter für benutzte Instrumente und Abwurfbehälter sind dabei",
          ],
        },
      ],
    },
    sources: [
      { label: "§ 8 MPBetreibV – Aufbereitung von Medizinprodukten", url: G("mpbetreibv_2025/__8.html") },
      { label: "§ 5 MPBetreibV – Besondere Anforderungen (Sachkenntnis)", url: G("mpbetreibv_2025/__5.html") },
      { label: "RKI (edoc) – KRINKO/BfArM: Anforderungen an die Hygiene bei der Aufbereitung von Medizinprodukten (2012)", url: "https://edoc.rki.de/handle/176904/12400" },
      { label: "Länder-Arbeitskreis – Rahmenhygieneplan Podologie, Juni 2009 (PDF)", url: FRAME_PLAN },
      { label: "Berlin – Rahmenhygieneplan Podologie (PDF)", url: FRAME_PLAN_BERLIN },
      { label: "Bayern – Rahmenhygieneplan, Stand 11/2023 (PDF)", url: FRAME_PLAN_BAYERN },
      { label: "Sachsen – Begehungsbogen Medizinische Fußpflege/Podologie (PDF)", url: INSPECTION_FORM },
      { label: "GKV-Heilmittel – Anlage 5: Zulassungsvoraussetzungen (PDF)", url: PODOLOGY_ADMISSION },
      { label: "BAuA – TRBA 250", url: "https://www.baua.de/DE/Angebote/Regelwerk/TRBA/TRBA-250" },
    ],
    feature: { href: "/funktionen/hygiene", label: "Hygiene & Gerätebuch in PodoHero" },
    legal: true,
  },
  {
    slug: "hausbesuche-und-pflegeheime-organisieren",
    title: "Hausbesuche und Pflegeheime organisieren",
    seoTitle: "Podologie-Hausbesuche und Pflegeheime organisieren",
    description: "Besuchstage planen, Touren fahren, vor Ort dokumentieren, Sammelrechnung stellen: Tipps für podologische Hausbesuche und Pflegeheime.",
    summary:
      "Ein Besuchstag läuft rund, wenn vorher Bewohnerliste, Verordnungen und Einwilligungen geprüft sind, die Tour nach Fahrzeit geordnet ist, vor Ort je Person kurz dokumentiert wird und Selbstzahler-Leistungen monatlich per Sammelrechnung abgerechnet werden.",
    faq: [
      ["Wie bereite ich einen Besuchstag im Pflegeheim vor?", "Bewohnerliste je Einrichtung pflegen, Verordnungen prüfen (Hausbesuch verordnet, Fristen und Einheiten ausreichend), Einwilligungen und Datenschutzhinweise bereithalten und den Termin mit der Einrichtung abstimmen."],
      ["Wie rechne ich Selbstzahler-Leistungen im Pflegeheim ab?", "Mit einer Sammelrechnung je Monat an Pflegeheim, Angehörige oder Betreuer:in – mit Leistungszeitraum und Positionen je Person. GKV-Leistungen mit Hausbesuch laufen nach Verordnung über das Abrechnungszentrum."],
      ["Was gehört ins Fahrtenbuch bei Hausbesuchen?", "Halten Sie die Fahrten fest, ohne Patientennamen im Ziel. Welche Angaben Ihr Fahrtenbuch enthalten muss und wie sich das mit der Schweigepflicht verträgt, klären Sie bitte mit Ihrer Steuerberatung."],
    ],
    related: ["sammelrechnung-und-quittung-podologie", "hygieneplan-podologie-checkliste", "verordnung-df-nf-qf-praxissoftware"],
    published: "2026-11-13",
    modified: "2026-12-23",
    minutes: 5,
    topic: "Organisation",
    intro:
      "Hausbesuche und Pflegeheime sind für viele Podologie-Praxen ein fester Bestandteil – und ein organisatorischer Kraftakt: Fahrzeiten, viele Bewohner:innen an einem Tag, Einwilligungen, Verordnungen und Rechnungen an unterschiedliche Empfänger.",
    sections: [
      {
        heading: "Vor dem Besuchstag",
        list: [
          "Bewohnerliste je Einrichtung pflegen: Risiken (z. B. Diabetes, Blutverdünner), Rechnungsempfänger, Ansprechpartner:in auf Station.",
          "Verordnungen prüfen: Hausbesuch verordnet? Fristen und Einheiten ausreichend?",
          "Einwilligungen und Datenschutzhinweise vorliegen haben – bei Betreuung mit der berechtigten Person klären.",
          "Termin mit der Einrichtung abstimmen und Liste vorab schicken.",
        ],
      },
      {
        heading: "Tour planen",
        list: [
          "Hausbesuche eines Tages in eine sinnvolle Reihenfolge bringen – Fahrzeit und Behandlungszeit getrennt betrachten.",
          "Startort festlegen (Praxis oder Zuhause) und Fahrten für das Fahrtenbuch festhalten – ohne Patientennamen im Ziel. Welche Angaben Ihr Fahrtenbuch enthalten muss und wie sich das mit der Schweigepflicht verträgt, klären Sie bitte mit Ihrer Steuerberatung.",
          "Material und Sterilgut für alle Besuche einpacken; Chargen notieren.",
        ],
      },
      {
        heading: "Vor Ort dokumentieren",
        paragraphs: [
          "Im Pflegeheim hilft eine Listen-Dokumentation: je Bewohner:in Leistungen antippen, Kurzbefund eintragen, speichern. Auffälligkeiten (z. B. Druckstellen, Wunden) gehören zusätzlich an die Pflege der Station – ohne mehr Gesundheitsdaten als nötig weiterzugeben.",
        ],
      },
      {
        heading: "Abrechnen",
        list: [
          "GKV-Leistungen mit Hausbesuch nach Verordnung über das Abrechnungszentrum.",
          "Selbstzahler-Leistungen: Sammelrechnung je Monat an Pflegeheim, Angehörige oder Betreuer:in – Leistungszeitraum und Positionen je Person angeben.",
          "Hausbesuchspauschalen und Wegegeld so abrechnen, wie es Ihre Preisliste bzw. Ihr Vertrag nach § 125 SGB V vorsieht.",
        ],
      },
      {
        heading: "So unterstützt PodoHero",
        links: [
          { href: "/funktionen/mobile-podologie", label: "Pflegeheim-Modus und Touren in PodoHero" },
          { href: "/wissen/sammelrechnung-und-quittung-podologie", label: "Sammelrechnung und Quittung" },
        ],
        paragraphs: [
          "PodoHero hat einen Pflegeheim-Modus mit Bewohnerlisten, Besuchstag und Schnell-Doku, erstellt Sammelrechnungen je Monat und plant Touren mit Strecke und Fahrzeit. Um den Ort zu finden, wird die Anschrift ohne Namen an den Adressdienst Photon (Komoot) übertragen; an einen Routing-Dienst, falls eingerichtet, gehen nur Koordinaten.",
        ],
      },
    ],
    sources: [
      { label: "§ 125 SGB V – Verträge mit Leistungserbringern von Heilmitteln", url: G("sgb_5/__125.html") },
      { label: "§ 31 UStDV – Angaben in der Rechnung (Leistungszeitraum)", url: G("ustdv_1980/__31.html") },
    ],
    feature: { href: "/funktionen/mobile-podologie", label: "Pflegeheime & Touren in PodoHero" },
    legal: true,
  },
];

export const articleBySlug = (slug: string) => ARTICLES.find((a) => a.slug === slug);

/**
 * „Weitere Artikel“: zuerst die je Artikel gepflegten verwandten (`related`), dann gleiches Thema, dann die zuletzt
 * geänderten – damit nicht immer dieselben drei Artikel verlinkt werden und jeder Artikel eingehende Links bekommt.
 */
export function relatedArticles(a: Article, n = 3, all: readonly Article[] = ARTICLES): Article[] {
  const others = all.filter((x) => x.slug !== a.slug);
  const picked = (a.related ?? []).map((slug) => others.find((x) => x.slug === slug)).filter((x): x is Article => !!x);
  const rest = others
    .filter((x) => !picked.includes(x))
    .sort((x, y) => Number(y.topic === a.topic) - Number(x.topic === a.topic) || y.modified.localeCompare(x.modified));
  return [...picked, ...rest].slice(0, n);
}
