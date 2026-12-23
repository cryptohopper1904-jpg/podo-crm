/**
 * Echte Screenshots aus PodoHero (public/screenshots, WebP). Aufgenommen mit ERFUNDENEN Demodaten
 * (Personen, Adressen, Praxen „Podologie Muster“ und „Podologie am Stadtpark“ in „Musterstadt“, E-Mails @example.org,
 * Krankenkasse „Beispiel-BKK“, keine echten Fotos). `cut` = Ausschnitt eines Bildschirms ohne Navigation.
 * Neu erzeugen: lokale Demo-Datenbank + Playwright, siehe Commit-Beschreibung.
 */
export type Screenshot = {
  src: string;
  /** Pendant im Dunkelmodus (gleiche Maße) */
  darkSrc?: string;
  width: number;
  height: number;
  alt: string;
  caption: string;
  device: "desktop" | "ipad" | "phone";
};

const desktop = (name: string, alt: string, caption: string, dark?: string): Screenshot => ({
  src: `/screenshots/${name}.webp`,
  darkSrc: dark ? `/screenshots/${dark}.webp` : undefined,
  width: 1920,
  height: 1200,
  alt,
  caption,
  device: "desktop",
});
const ipad = (name: string, alt: string, caption: string): Screenshot => ({ src: `/screenshots/${name}.webp`, width: 1536, height: 1152, alt, caption, device: "ipad" });
/** Ausschnitt eines Bildschirms (nur beschnitten, nichts verändert) */
const cut = (name: string, width: number, height: number, alt: string, caption: string, device: Screenshot["device"] = "desktop"): Screenshot => ({ src: `/screenshots/${name}.webp`, width, height, alt, caption, device });

export const SHOTS = {
  kalender: cut("kalender-tag-ausschnitt", 1464, 1342, "Kalendertag mit vier Terminen: bei Renate Hoffmann der Hinweis Diabetes, bei Walter Krüger Diabetes und Blutverdünner sowie ein Hausbesuch, je Termin Schaltflächen wie Doku, Anamnese und Losfahren (erfundene Personen)", "Kalendertag mit Risiko-Hinweisen, Hausbesuch und Herkunft der Buchung"),
  akte: cut("patientenakte-neu", 1500, 1313, "Patientenakte von Renate Hoffmann (erfunden) mit Risiko-Hinweis Diabetes, Schaltflächen für Doku und Termin, Zeitleiste und kommendem Termin mit Terminzettel und Kalenderdatei", "Patientenakte mit Zeitleiste – Termine, Doku und Belege an einem Ort"),
  fussschema: cut("doku-fussschema", 1500, 1258, "Befund am Fuß: Fußschema links und rechts, markiert sind Nagel D1 und Großzehenballen rechts, darunter je Stelle eine Notiz", "Befunde im Fußschema antippen und je Stelle notieren", "ipad"),
  fuss3d: ipad("doku-3d-fussmodell-ipad", "Interaktives 3D-Fußmodell in der Behandlungsdoku mit markierter Stelle am Großzehennagel und Ansichten Oben, Sohle, Innen, Außen", "Alternativ am 3D-Fußmodell markieren – drehen, zoomen, antippen"),
  dokuEintrag: cut("doku-eintrag", 1464, 1922, "Gespeicherter Behandlungseintrag mit Befund, Material, Sterilgut-Charge, Empfehlung und Fußschema, gekennzeichnet als unveränderbar", "Gespeichert und unveränderbar: Korrekturen nur als Nachtrag (§ 630f BGB)", "ipad"),
  sammelrechnung: desktop("sammelrechnung-pflegeheim", "Sammelrechnung an ein Pflegeheim mit drei Positionen podologische Komplexbehandlung, Hinweis auf Steuerbefreiung nach § 4 Nr. 14 UStG und Zahlungsziel", "Sammelrechnung an das Pflegeheim – Positionen aus dem Besuchstag übernommen"),
  kasse: cut("kasse-bestand", 1500, 1240, "Kasse mit offenen Einnahmen nach Zahlart, Soll-Bestand an Bargeld und Formular für Einlagen und Entnahmen", "Kasse: Kassenbuch, Zählprotokoll und Tagesabschluss (Z-Bon) – ohne TSE; Anbindung in Vorbereitung"),
  pflegeheim: desktop("pflegeheim-bewohner", "Pflegeheim-Ansicht mit Bewohnerliste, Risiken und Rechnungsempfänger sowie Schaltflächen für Besuchstag und Sammelrechnung", "Pflegeheime: Bewohnerliste mit Risiken und Rechnungsempfänger"),
  besuchstag: cut("besuchstag-ipad", 1464, 1402, "Besuchstag im Pflegeheim: je Bewohner:in Leistungskürzel antippen, Kurzbefund eintragen und speichern (erfundene Personen)", "Besuchstag: Schnell-Doku je Bewohner:in in einer Liste", "ipad"),
  touren: desktop("touren-hausbesuche", "Tourenplanung für Hausbesuche mit Startort Praxis, Strecke und Fahrzeit sowie Navigation über Google Maps oder Apple Karten", "Touren: Hausbesuche in Reihenfolge, Strecke und Fahrzeit"),
  hygiene: cut("hygiene-checkliste", 1500, 1370, "Hygiene-Übersicht mit offenen Chargen, anstehenden Fristen für Sterilisator und Fräse und einer Tages-Checkliste, zwei Punkte sind abgehakt", "Hygiene: Tages-Checkliste, Gerätefristen und offene Chargen"),
  verordnungen: cut("verordnungen-ampel", 1500, 1344, "Liste der GKV-Verordnungen mit Ampel: eine Frist verpasst (rot), zwei mit Achtung (gelb), zwei abrechnungsreif (blau), eine in Ordnung (grün), dazu Einheiten und Hinweise (erfundene Personen)", "Verordnungen mit Fristen-Ampel und Einheiten bis zur Abrechnungsreife"),
  auswertung: desktop("auswertung", "Auswertung mit Umsatz und Behandlungen je Monat als Balkendiagramm, offenen Forderungen und Break-even-Rechnung", "Auswertung: Umsatz, Behandlungen und Break-even", "auswertung-dunkel"),
  portal: ipad("patientenportal-ipad", "Patientenportal: Begrüßung, nächster Termin mit Verschieben und Absagen sowie offene Rechnungen", "Patientenportal: eigene Termine sehen, verschieben, absagen"),
  website: desktop("praxis-website", "Automatisch erzeugte Praxis-Website „Podologie Muster“ mit Claim, Button „Termin online buchen“, Über-uns-Text und Leistungen mit Preisen", "Praxis-Website aus Ihren Praxisdaten – ohne Cookies und Tracking", "praxis-website-dunkel"),
  abrechnungslauf: cut("abrechnungslauf", 1500, 902, "Zwei abrechnungsreife Verordnungen mit Heilmittelkosten und Zuzahlung, darunter ein angelegter Abrechnungslauf mit drei Verordnungen, Status noch nicht exportiert", "Abrechnungslauf: abrechnungsreife Verordnungen für das Abrechnungszentrum zusammenstellen"),
  posteingang: cut("posteingang", 1500, 1375, "Posteingang im Testmodus: E-Mail mit der Bitte, einen Termin zu verschieben, darunter das Antwortfeld mit einem Terminvorschlag und eine SMS", "Posteingang: Nachrichten und Antworten an einem Ort (Testmodus)"),
  rechnungNeu: cut("rechnung-schreiben", 1500, 1851, "Neue Rechnung mit Patientin, Zahlungsziel und einer Position podologische Komplexbehandlung aus dem Leistungskatalog", "Rechnung schreiben: Leistung wählen, Preis und Steuersatz kommen aus dem Katalog"),
  team: cut("team-planung", 1500, 357, "Team-Planung für vier Wochen: je Person Arbeitstage, freie Tage und Feiertage", "Team: Arbeitszeiten, Abwesenheiten und Feiertage für vier Wochen"),
  terminzettel: cut("terminzettel", 1104, 956, "Terminzettel mit Name, Datum, Uhrzeit und Anschrift der Praxis sowie Schaltflächen zum Drucken und für die Kalenderdatei", "Terminzettel zum Mitgeben, auch als Kalenderdatei"),
  aufgaben: cut("aufgaben", 940, 1192, "Aufgabenliste auf der Startseite „Heute“ mit Fälligkeiten und Links zur Akte und in den Bereich Hygiene", "Aufgaben mit Fälligkeit auf „Heute“"),
  importVorschau: cut("import-vorschau", 1500, 1849, "Vorschau der Datenübernahme aus Pododesk: erkannte Dateien mit Kennzeichnung „wird übernommen“ oder „nur Info“ und Anzahl neuer Patient:innen, Termine und Leistungen", "Vorschau vor dem Speichern: Was wird übernommen, was nicht?"),
  protokoll: cut("zugriffsprotokoll", 1500, 771, "Zugriffsprotokoll mit Zeit, Person, Aktion und betroffenem Datensatz", "Zugriffsprotokoll in den Einstellungen"),
} satisfies Record<string, Screenshot>;

export const KALENDER_PHONE = cut("kalender-smartphone", 780, 1688, "Kalendertag auf dem Smartphone mit drei Terminen, Risiko-Hinweisen wie Diabetes und Schaltflächen für Doku und Losfahren (erfundene Personen)", "Kalendertag auf dem Smartphone", "phone");
export const AKTE_PHONE = cut("patientenakte-smartphone", 780, 1688, "Patientenakte auf dem Smartphone mit Risiko-Hinweis Diabetes und Schaltflächen für Doku, Termin und Anruf (erfundene Person)", "Patientenakte auf dem Smartphone", "phone");

export const PORTAL_PHONE: Screenshot = {
  src: "/screenshots/patientenportal-buchen-smartphone.webp",
  width: 860,
  height: 1864,
  alt: "Online-Buchung im Patientenportal auf dem Smartphone: Leistung gewählt, Tag ausgewählt und freie Uhrzeiten zur Auswahl",
  caption: "Online buchen: Leistung, Tag, freie Uhrzeit",
  device: "phone",
};

/** Galerien für /funktionen (id = Abschnitt in FEATURE_GROUPS) */
export const FEATURE_SHOTS: Record<string, Screenshot[]> = {
  akte: [SHOTS.akte],
  doku: [SHOTS.fussschema, SHOTS.fuss3d, SHOTS.dokuEintrag],
  termine: [SHOTS.kalender, SHOTS.portal, SHOTS.terminzettel],
  verordnungen: [SHOTS.verordnungen, SHOTS.abrechnungslauf],
  rechnungen: [SHOTS.sammelrechnung, SHOTS.rechnungNeu, SHOTS.kasse],
  kommunikation: [SHOTS.posteingang],
  praxis: [SHOTS.hygiene, SHOTS.team, SHOTS.besuchstag, SHOTS.auswertung],
};
