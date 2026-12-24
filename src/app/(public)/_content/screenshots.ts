/**
 * Echte Screenshots aus PodoHero (public/screenshots, WebP). Aufgenommen mit ERFUNDENEN Demodaten
 * (Personen, Adressen, Praxis „Podologie Muster“ in „Musterstadt“, E-Mails @example.org, Krankenkasse „Beispiel-BKK“,
 * keine echten Fotos). Alle Bilder sind Ausschnitte: nur beschnitten, nichts verändert. Zu jedem Bild gehört
 * `<name>-dunkel.webp` mit gleichen Maßen (geprüft in seo.test.ts) und gleichem Ausschnitt (Sichtprüfung).
 * Neu erzeugen: lokale Demo-Datenbank + Playwright, siehe Commit-Beschreibung.
 */
export type Screenshot = {
  src: string;
  /** Pendant im Dunkelmodus (gleiche Maße, gleicher Ausschnitt) */
  darkSrc: string;
  width: number;
  height: number;
  alt: string;
  caption: string;
  device: "desktop" | "ipad" | "phone";
};

const shot = (name: string, width: number, height: number, alt: string, caption: string, device: Screenshot["device"] = "desktop"): Screenshot => ({
  src: `/screenshots/${name}.webp`,
  darkSrc: `/screenshots/${name}-dunkel.webp`,
  width,
  height,
  alt,
  caption,
  device,
});

export const SHOTS = {
  kalender: shot("kalender-tag-ausschnitt", 1464, 1192, "Kalendertag mit vier Terminen: bei Renate Hoffmann der Hinweis Diabetes, bei Walter Krüger Diabetes und Blutverdünner sowie ein Hausbesuch, je Termin Schaltflächen wie Dokumentieren, Anamnese und Losfahren (erfundene Personen)", "Kalendertag mit Risiko-Hinweisen, Hausbesuch und Herkunft der Buchung"),
  akte: shot("patientenakte-neu", 1500, 1448, "Patientenakte von Renate Hoffmann (erfunden) mit Risiko-Hinweis Diabetes, Schaltflächen für Behandlung und Termin, Hinweis auf die Folgeverordnung und dem letzten Befund samt Empfehlung", "Patientenakte: Risiken und letzter Befund stehen ganz oben"),
  fussschema: shot("doku-fussschema", 1500, 1500, "Befund am Fuß: Fußschema links und rechts, markiert sind Nagel D1 und Großzehenballen rechts, darunter je Stelle eine Notiz", "Befunde im Fußschema antippen und je Stelle notieren", "ipad"),
  fuss3d: shot("doku-3d-fussmodell-ipad", 1500, 1574, "Interaktives 3D-Fußmodell in der Behandlungsdoku mit markierter Stelle am Großzehennagel, Ansichten Oben, Sohle, Innen, Außen und je Stelle einer Notiz", "Alternativ am 3D-Fußmodell markieren – drehen, zoomen, antippen", "ipad"),
  dokuEintrag: shot("doku-eintrag", 1464, 1954, "Gespeicherter Behandlungseintrag mit Befund, Material, Sterilgut-Charge, Empfehlung und Fußschema, gekennzeichnet als unveränderbar", "Gespeichert und unveränderbar: Korrekturen nur als Nachtrag (§ 630f BGB)", "ipad"),
  sammelrechnung: shot("sammelrechnung-pflegeheim", 1500, 2043, "Sammelrechnung an ein Pflegeheim mit vier Positionen podologische Komplexbehandlung, Hinweis auf Steuerbefreiung nach § 4 Nr. 14 UStG und Zahlungsziel (erfundene Personen)", "Sammelrechnung an das Pflegeheim – Positionen aus dem Besuchstag übernommen"),
  kasse: shot("kasse-bestand", 1500, 1416, "Kasse mit offenen Einnahmen nach Zahlart, Soll-Bestand an Bargeld und Formular für Einlagen und Entnahmen", "Kasse: Kassenbuch, Zählprotokoll und Tagesabschluss (Z-Bon) – ohne TSE; Anbindung in Vorbereitung"),
  pflegeheim: shot("pflegeheim-bewohner", 1500, 1132, "Pflegeheim-Ansicht mit sechs Bewohner:innen, ihren Risiken wie Diabetes und Blutverdünner und dem Rechnungsempfänger (erfundene Personen)", "Pflegeheime: Bewohnerliste mit Risiken und Rechnungsempfänger"),
  besuchstag: shot("besuchstag-ipad", 1464, 1408, "Besuchstag im Pflegeheim: je Bewohner:in Leistungskürzel antippen, Kurzbefund eintragen und speichern (erfundene Personen)", "Besuchstag: Schnell-Doku je Bewohner:in in einer Liste", "ipad"),
  touren: shot("touren-hausbesuche", 1500, 1158, "Tour mit drei Hausbesuchen ab der Praxis: je Halt Uhrzeit, Adresse, Navigation über Google Maps oder Apple Karten und „Ich fahre los“; die Strecke zwischen den Halten ist hier unbekannt (erfundene Personen)", "Touren: Hausbesuche der Reihe nach, Navigation per Tipp"),
  hygiene: shot("hygiene-checkliste", 1500, 1359, "Hygiene-Übersicht mit offenen Chargen, anstehenden Fristen für Sterilisator und Fräse und einer Tages-Checkliste, zwei Punkte sind abgehakt", "Hygiene: Tages-Checkliste, Gerätefristen und offene Chargen"),
  verordnungen: shot("verordnungen-ampel", 1500, 1422, "GKV-Verordnungen als Karten mit Status: eine Frist verpasst, zwei mit Achtung, eine abrechnungsreif, dazu Beginnfrist, Einheiten, Fortschritt und Hinweise (erfundene Personen)", "Verordnungen mit Fristen-Ampel und Einheiten bis zur Abrechnungsreife"),
  auswertung: shot("auswertung", 1500, 2181, "Auswertung mit Umsatz und Behandlungen je Monat als Balkendiagramm, offenen Forderungen, Umsatz nach Leistung und Break-even-Rechnung", "Auswertung: Umsatz, Behandlungen und Break-even"),
  portal: shot("patientenportal-ipad", 1536, 1152, "Patientenportal: Begrüßung, nächster Termin mit Verschieben und Absagen sowie eine offene Rechnung als PDF", "Patientenportal: eigene Termine sehen, verschieben, absagen", "ipad"),
  website: shot("praxis-website", 1920, 1510, "Automatisch erzeugte Praxis-Website „Podologie Muster“ mit Claim, Button „Termin online buchen“, Über-uns-Text und Leistungen mit Preisen", "Praxis-Website aus Ihren Praxisdaten – ohne Cookies und Tracking"),
  abrechnungslauf: shot("abrechnungslauf", 1500, 897, "Zwei abrechnungsreife Verordnungen mit Heilmittelkosten und Zuzahlung, darunter ein angelegter Abrechnungslauf mit drei Verordnungen, Status noch nicht exportiert", "Abrechnungslauf: abrechnungsreife Verordnungen für das Abrechnungszentrum zusammenstellen"),
  posteingang: shot("posteingang", 1500, 1886, "Posteingang: E-Mail mit der Bitte, einen Termin zu verschieben, darunter das Antwortfeld mit einem Terminvorschlag und eine SMS (erfundene Personen)", "Posteingang: Nachrichten und Antworten an einem Ort (SMS und WhatsApp im Testmodus)"),
  rechnungNeu: shot("rechnung-schreiben", 1500, 2163, "Neue Rechnung mit Patientin, Zahlungsziel und einer Position podologische Komplexbehandlung aus dem Leistungskatalog", "Rechnung schreiben: Leistung wählen, Preis und Steuersatz kommen aus dem Katalog"),
  team: shot("team-planung", 1500, 361, "Team-Planung für vier Wochen: je Person Arbeitstage, freie Tage, Feiertage und eine Abwesenheit", "Team: Arbeitszeiten, Abwesenheiten und Feiertage für vier Wochen"),
  terminzettel: shot("terminzettel", 1104, 956, "Terminzettel mit Name, Datum, Uhrzeit und Anschrift der Praxis sowie Schaltflächen zum Drucken und für die Kalenderdatei", "Terminzettel zum Mitgeben, auch als Kalenderdatei"),
  aufgaben: shot("aufgaben", 932, 1184, "Aufgabenliste auf der Startseite „Heute“ mit Fälligkeiten und Links zur Akte und in den Bereich Hygiene", "Aufgaben mit Fälligkeit auf „Heute“"),
  importVorschau: shot("import-vorschau", 1500, 1861, "Vorschau der Datenübernahme aus Pododesk: erkannte Dateien mit Kennzeichnung „wird übernommen“ oder „nur Info“ und Anzahl neuer Patient:innen, Termine und Leistungen", "Vorschau vor dem Speichern: Was wird übernommen, was nicht?"),
  protokoll: shot("zugriffsprotokoll", 1500, 785, "Zugriffsprotokoll mit Zeit, Person, Aktion und betroffenem Datensatz", "Zugriffsprotokoll in den Einstellungen"),
} satisfies Record<string, Screenshot>;

export const KALENDER_PHONE = shot("kalender-smartphone", 780, 1688, "Kalendertag auf dem Smartphone mit drei Terminen, Risiko-Hinweisen wie Diabetes und Schaltflächen zum Dokumentieren und für die Anamnese (erfundene Personen)", "Kalendertag auf dem Smartphone", "phone");
export const AKTE_PHONE = shot("patientenakte-smartphone", 780, 1688, "Patientenakte auf dem Smartphone mit Risiko-Hinweis Diabetes, Schaltflächen für Behandlung, Termin und Anruf und dem letzten Befund (erfundene Person)", "Patientenakte auf dem Smartphone", "phone");

export const PORTAL_PHONE = shot("patientenportal-buchen-smartphone", 860, 1864, "Online-Buchung im Patientenportal auf dem Smartphone: Leistung gewählt, Tag ausgewählt und freie Uhrzeiten zur Auswahl", "Online buchen: Leistung, Tag, freie Uhrzeit", "phone");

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
