/**
 * Vergleichsseiten (/vergleich) – vergleichende Werbung nach § 6 UWG:
 *  - nur objektiv nachprüfbare, wesentliche und typische Eigenschaften,
 *  - jede Angabe zum Anbieter mit Quelle (öffentliche Herstellerwebsite) und Stand,
 *  - keine Herabsetzung, keine Logos – Produktnamen nur zur Identifikation,
 *  - was auf den genannten Seiten nicht steht, heißt „nicht angegeben“ (nicht „nein“).
 * Aufgenommen sind nur Anbieter, deren Website Podologie ausdrücklich als Zielgruppe nennt.
 * Vor jeder Änderung die Quellen erneut aufrufen und STAND anpassen.
 */
export const COMPARISON_STAND = "Dezember 2026";
/** Tag des Abrufs der Herstellerseiten */
export const COMPARISON_RETRIEVED = "24.12.2026";

export type Source = { label: string; url: string };

export type CompareRow = {
  topic: string;
  podo: string;
  /** Angabe laut Herstellerwebsite; null = auf den genannten Seiten nicht angegeben */
  vendor: string | null;
  /** Index/Indizes in sources */
  source?: number | number[];
};

export type Competitor = {
  slug: string;
  name: string;
  vendor: string;
  /** Kurzbeschreibung laut Hersteller (sachlich, mit Quelle) */
  summary: string;
  sources: Source[];
  rows: CompareRow[];
  /** Wofür sich der Anbieter laut eigener Darstellung besonders eignet – fair und sachlich */
  strengths: string[];
  /** Was PodoHero (Stand heute) anders macht */
  podoDifferent: string[];
};

/** PodoHero-Werte (nur, was laut docs/STATUS.md eingebaut ist) – für alle Vergleiche gleich */
export const PODO = {
  audience: "nur Podologie",
  deployment: "im Browser, für iPad und iPhone optimiert; keine Installation",
  hosting: "Hetzner, Deutschland",
  footDoc: "Fußschema 2D und 3D-Fußmodell, Fotos direkt aus der Kamera (verschlüsselt)",
  booking: "eigene Online-Buchung; Patientenportal zum Buchen, Verschieben, Absagen (ab Tarif Praxis)",
  gkv: "Verordnungen mit Prüfung und Fristen-Ampel; Export im neutralen Format zur Weitergabe an ein Abrechnungszentrum (Format vorab mit dem Zentrum klären, keine feste Partneranbindung; Gebühren des Abrechnungszentrums kommen hinzu); Direktabrechnung in Vorbereitung",
  check: "Prüfung nach Anlage 3 des Podologie-Vertrags: Pflichtangaben, Fristen, Höchstmengen, Frequenz und Positionsnummern; Fristen-Ampel und Restzählung der Einheiten",
  ti: "KIM-Postfach vorbereitet, noch nicht mit einer echten TI-Umgebung getestet; Echtbetrieb mit eigenen TI-Komponenten (SMC-B, Konnektor, KIM-Anbieter); eVerordnung nur als Datei importierbar, kein Abruf aus der TI",
  invoices: "Rechnung, Quittung, Sammelrechnung, Gutscheine, Abfrage zur Steuerbefreiung nach § 4 Nr. 14 UStG",
  kasse: "Kassenbuch, Zählprotokoll, Z-Bon, DSFinV-K-Export; ohne TSE – die Anbindung (fiskaly) ist in Vorbereitung, bis dahin nicht als elektronische Kasse für Bareinnahmen einsetzen",
  hygiene: "Sterilgut-Chargen mit Freigabe und Rückverfolgung, Gerätebuch, Tages-Checkliste",
  carehome: "Pflegeheim-Modus mit Besuchstag, Schnell-Doku und Sammelrechnung; Tourenplanung",
  free: "kostenloser Tarif: 1 Behandler:in, bis 20 Patient:innen, unbefristet, Kündigung laut AGB (eingeschränkter Funktionsumfang, siehe „Preise“)",
  trial: "Testphase 30 Tage, endet automatisch, keine Zahlungsdaten nötig (Testzugang derzeit auf Anfrage)",
} as const;

export const COMPETITORS: Competitor[] = [
  {
    slug: "pododesk",
    name: "pododesk",
    vendor: "HELLMUT RUCK GmbH",
    summary: "Laut Herstellerwebsite eine spezialisierte Praxissoftware für Podolog:innen und medizinische Fußpfleger:innen, nutzbar im Browser.",
    sources: [
      { label: "pododesk.de – Startseite", url: "https://pododesk.de/" },
      { label: "pododesk.de – Planmodelle", url: "https://pododesk.de/planmodelle/" },
      { label: "pododesk.de – Funktionen", url: "https://pododesk.de/funktionen/" },
      { label: "pododesk.de – Telematikinfrastruktur", url: "https://pododesk.de/telematikinfrastruktur/" },
    ],
    rows: [
      { topic: "Zielgruppe", podo: PODO.audience, vendor: "Podolog:innen und medizinische Fußpfleger:innen", source: 0 },
      { topic: "Nutzung", podo: PODO.deployment, vendor: "im Browser ohne Installation; genannt werden iOS, macOS und Windows", source: 0 },
      { topic: "Serverstandort", podo: PODO.hosting, vendor: "Serverstandorte in der EU", source: 0 },
      { topic: "Fußdokumentation", podo: PODO.footDoc, vendor: "3D-Fuß-Dokumentation mit 98 Koordinatenpunkten, Fotos je Punkt", source: 0 },
      { topic: "Online-Termine", podo: PODO.booking, vendor: "Online-Terminbuchung: Patient:innen fragen freie Termine für private Behandlungen online an; Heilmittelverordnungen werden laut Hersteller weiter persönlich terminiert", source: [0, 2] },
      { topic: "Kassenabrechnung (GKV)", podo: PODO.gkv, vendor: "digitale Kassenabrechnung mit Verordnungsprüfung (HVO-Check), Verordnung per Foto erfassen; „Pro Abrechnung fällt lediglich eine geringe Gebühr (ab 0,95 %) an.“ Krankenkassen-Schnittstelle ab Plan „small“ enthalten", source: [0, 1, 2] },
      { topic: "Telematikinfrastruktur / KIM", podo: PODO.ti, vendor: "TI-Vertrag und Kartenterminal über pododesk bestellbar, Anschluss über ein TI-Gateway; KIM-Nachrichten direkt aus der Software; ePA und eRezept werden als TI-Themen genannt", source: [0, 2, 3] },
      { topic: "Private Rechnungen", podo: PODO.invoices, vendor: "Rechnungsstellung; Anbindung an externe Buchhaltung (z. B. sevdesk)", source: 0 },
      { topic: "Kasse", podo: PODO.kasse, vendor: "Kassenbuch und Kassenbericht inkl. Zählprotokoll; TSE nicht angegeben", source: 2 },
      { topic: "Hygiene", podo: PODO.hygiene, vendor: "Chargennummer der Sterilisation in der Behandlungsdoku; eigenes Hygienemodul nicht angegeben", source: 2 },
      { topic: "Pflegeheime / Hausbesuche", podo: PODO.carehome, vendor: "Hausbesuchspauschalen und Fahrstrecke in der Abrechnung genannt; Pflegeheim-Funktionen nicht angegeben", source: 2 },
      { topic: "Patientenportal", podo: "Termine, offene Rechnungen als PDF, Gutscheine (ab Tarif Praxis)", vendor: null },
      { topic: "Kostenloser Einstieg", podo: PODO.free, vendor: "Plan „free“: bis 20 Patient:innen, 1 Praxis", source: 1 },
    ],
    strengths: [
      "Laut Herstellerwebsite: Kassenabrechnung und TI-Anbindung aus einer Hand.",
      "Laut Herstellerwebsite: 3D-Fußdokumentation mit festen Koordinatenpunkten.",
    ],
    podoDifferent: [
      "Behandlungsalltag am iPad: Fotos direkt aus der Kamera, Fußschema in 2D oder 3D, unveränderbare Einträge mit Nachträgen.",
      "Selbstzahler und Patientenbindung: Patientenportal (ab Tarif Praxis), Warteliste, Erinnerungen, Gutscheine, eigene Praxis-Website.",
      "Praxisbetrieb: Hygiene mit Sterilgut-Chargen und Gerätebuch, Pflegeheim-Modus mit Sammelrechnung, Touren und Kassenbuch (TSE-Anbindung in Vorbereitung).",
      "GKV-Abrechnung über ein Abrechnungszentrum (Export im neutralen Format, keine feste Partneranbindung) – Direktabrechnung erst in Vorbereitung.",
    ],
  },
  {
    slug: "tinana",
    name: "tinana",
    vendor: "tinana GmbH",
    summary: "Laut Herstellerwebsite eine cloudbasierte Praxissoftware für Heilmittelpraxen – Physiotherapie, Ergotherapie, Logopädie und Podologie – mit eigener Seite für Podologie.",
    sources: [
      { label: "tinana.de – Startseite", url: "https://www.tinana.de/" },
      { label: "tinana.de – Podologie", url: "https://www.tinana.de/fuer/podologie" },
      { label: "tinana.de – Preise", url: "https://www.tinana.de/preise" },
    ],
    rows: [
      { topic: "Zielgruppe", podo: PODO.audience, vendor: "Heilmittelpraxen: Physiotherapie, Ergotherapie, Logopädie, Podologie", source: 0 },
      { topic: "Nutzung", podo: PODO.deployment, vendor: "„100% Cloudbasiert“; mobile Ansicht für das Tablet am Behandlungsstuhl", source: [0, 1] },
      { topic: "Serverstandort", podo: PODO.hosting, vendor: "Server in Deutschland, ISO-27001-Rechenzentren", source: 1 },
      { topic: "Dokumentation", podo: PODO.footDoc, vendor: "Befund, Wundverlauf, Maßnahmen und Empfehlungen; eigene Textbausteine und Fragebögen (z. B. für die DFS-Kontrolle); Fotos als Dokument in der Akte", source: 1 },
      { topic: "Verordnungsprüfung", podo: PODO.check, vendor: "prüft Diagnosegruppe, Heilmittel, Menge und Frequenz automatisch; Fristen für Behandlungsbeginn (28 bzw. 14 Tage) und Unterbrechung (mehr als 84 Tage); Papierrezepte per Scan oder Smartphone-Foto", source: [0, 1] },
      { topic: "Kassenabrechnung (GKV)", podo: PODO.gkv, vendor: "Abrechnung nach § 302 SGB V direkt mit den Krankenkassen, „ohne Rechenzentrum, ohne prozentuale Gebühren“; wahlweise über ein Abrechnungszentrum", source: 1 },
      { topic: "Telematikinfrastruktur / KIM", podo: PODO.ti, vendor: "KIM-Postfach und Verzeichnisdienst in der Software, angebunden über ein TI-Gateway ohne Konnektor in der Praxis; Gateway-Zugang und Kartenterminal über tinana oder einen TI-Anbieter; elektronische Heilmittelverordnung noch nicht enthalten", source: [0, 1, 2] },
      { topic: "KI-Funktionen", podo: "Sprachbericht und Verordnung per Foto (Testmodus, Felder werden bestätigt)", vendor: "Therapieberichte auf Wunsch per KI vorausgefüllt; Rezept-Scan per Smartphone-Foto; Spracheingabe für die Doku", source: [0, 1] },
      { topic: "Kasse", podo: PODO.kasse, vendor: "Verkauf über die Kasse „mit Steuersatz & Beleg“; „Tagesabschluss & Kassenbuch sind inklusive.“; TSE nicht angegeben", source: [1, 2] },
      { topic: "Hygiene", podo: PODO.hygiene, vendor: null },
      { topic: "Pflegeheime / Hausbesuche", podo: PODO.carehome, vendor: "Hausbesuche im Kalender; Pflegeheim-Funktionen nicht angegeben", source: 2 },
      { topic: "Online-Buchung", podo: PODO.booking, vendor: "Online-Buchung rund um die Uhr über eine eigene Buchungsseite oder über Doctolib", source: 1 },
      { topic: "Patientenportal", podo: "Termine, offene Rechnungen als PDF, Gutscheine (ab Tarif Praxis)", vendor: null },
      { topic: "Test / kostenloser Einstieg", podo: `${PODO.trial}; ${PODO.free}`, vendor: "14 Tage kostenlos testen, ohne Kreditkarte; danach monatliches Abo, kündbar mit vier Wochen Frist zum Ende des nächsten Abrechnungsmonats", source: 2 },
    ],
    strengths: [
      "Laut Herstellerwebsite: GKV-Abrechnung nach § 302 SGB V direkt mit den Krankenkassen.",
      "Laut Herstellerwebsite: eine Software für mehrere Heilmittel-Berufe und Standorte.",
    ],
    podoDifferent: [
      "Ausschließlich für Podologie gebaut: Fußschema in 2D und 3D, Nagelspangen-Episoden mit Pflichtfoto-Assistent, Risiko-Hinweise aus den erfassten Risikofaktoren.",
      "Pflegeheim-Modus, Tourenplanung mit Fahrtenbuch-Hilfe und Hygiene mit Sterilgut-Rückverfolgung sind eingebaut.",
      "Selbstzahler-Funktionen: Gutscheine, Patientenportal und Praxis-Website (Portal ab Tarif Praxis, Website im Tarif Starter als Zusatzmodul).",
      "GKV-Abrechnung über ein Abrechnungszentrum (Export im neutralen Format, keine feste Partneranbindung) – Direktabrechnung erst in Vorbereitung.",
    ],
  },
  {
    slug: "buchnerflow",
    name: "buchnerFLOW",
    vendor: "Buchner & Partner GmbH",
    summary: "Laut Herstellerwebsite eine Software für Praxen der Physiotherapie, Ergotherapie, Logopädie und Podologie mit Terminplanung, Dokumentation und Abrechnung.",
    sources: [
      { label: "buchner.de – buchnerFLOW", url: "https://www.buchner.de/buchnerflow/" },
      { label: "buchner.de – Startseite", url: "https://www.buchner.de/" },
    ],
    rows: [
      { topic: "Zielgruppe", podo: PODO.audience, vendor: "Praxen der Physiotherapie, Ergotherapie, Logopädie und Podologie", source: 0 },
      { topic: "Nutzung", podo: PODO.deployment, vendor: "„für die mobile Nutzung optimiert“, Bedienung an Handy, Tablet oder PC", source: 0 },
      { topic: "Serverstandort", podo: PODO.hosting, vendor: null },
      { topic: "Termine", podo: "Tages- und Wochenansicht, Serientermine, Hausbesuche, Warteliste", vendor: "automatische Terminplanung", source: 0 },
      { topic: "Dokumentation", podo: PODO.footDoc, vendor: "strukturierte Dokumentation, unterstützt durch KI; Therapieberichte mit KI-Assistent", source: 0 },
      { topic: "Abrechnung", podo: PODO.gkv, vendor: "digitale Abrechnung mit allen Kostenträgern, wahlweise weiter über ein Abrechnungszentrum; Scan und automatische Prüfung der Verordnung", source: 0 },
      { topic: "Telematikinfrastruktur", podo: PODO.ti, vendor: "buchnerTI kann angebunden werden, z. B. für den Versand von Therapieberichten", source: [0, 1] },
      { topic: "Online-Buchung / Patientenportal", podo: PODO.booking, vendor: null },
      { topic: "Kasse", podo: PODO.kasse, vendor: null },
      { topic: "Hygiene", podo: PODO.hygiene, vendor: null },
      { topic: "Pflegeheime / Hausbesuche", podo: PODO.carehome, vendor: "für die mobile Nutzung optimiert und laut Hersteller für Hausbesuche geeignet; Pflegeheim-Funktionen nicht angegeben", source: 0 },
      { topic: "Test / Demo", podo: `${PODO.trial}; ${PODO.free}`, vendor: "Klick-Demo auf der Website; Termin für eine Softwareberatung vereinbar", source: 0 },
    ],
    strengths: [
      "Laut Herstellerwebsite: Abrechnung mit allen Kostenträgern und automatische Verordnungsprüfung.",
      "Laut Herstellerwebsite: TI-Anbindung aus demselben Haus (buchnerTI).",
    ],
    podoDifferent: [
      "Ausschließlich für Podologie gebaut – mit Fußschema in 2D und 3D und Fotos direkt am iPad.",
      "Kostenloser Tarif (eingeschränkter Funktionsumfang) und 30 Tage Testphase ohne Zahlungsdaten (Testzugang derzeit auf Anfrage).",
      "Patientenportal (ab Tarif Praxis), Online-Buchung, Praxis-Website, Hygiene, Pflegeheim-Modus und Kassenbuch (TSE-Anbindung in Vorbereitung) sind eingebaut.",
      "GKV-Abrechnung über ein Abrechnungszentrum (Export im neutralen Format, keine feste Partneranbindung) – Direktabrechnung erst in Vorbereitung.",
    ],
  },
];

export const competitorBySlug = (slug: string) => COMPETITORS.find((c) => c.slug === slug);
