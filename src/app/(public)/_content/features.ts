/**
 * Funktionsbeschreibung für die Website – nur, was laut docs/STATUS.md tatsächlich umgesetzt ist.
 * status: "live" = nutzbar; "test" = eingebaut, externe Anbindung im Testmodus (Vertrag/AVV nötig);
 * "planned" = in Vorbereitung, noch nicht nutzbar (ehrlich gekennzeichnet).
 */
export type FeatureStatus = "live" | "test" | "planned";

export type FeatureGroup = {
  id: string;
  title: string;
  lead: string;
  items: { text: string; status?: FeatureStatus }[];
};

/** So viele Punkte zeigt /funktionen je Bereich sofort; die übrigen stehen unter „Alle Punkte anzeigen“ */
export const VISIBLE_ITEMS = 5;

export const FEATURE_GROUPS: readonly FeatureGroup[] = [
  {
    id: "akte",
    title: "Patientenakte & CRM",
    lead: "Alles zu einer Person an einem Ort – mit Risiken immer im Blick.",
    items: [
      { text: "Stammdaten, Versicherung, abweichender Rechnungsempfänger (Angehörige, Betreuer, Pflegeheim)" },
      { text: "Risiko-Hinweise: zeigt die von Ihnen erfassten Risikofaktoren (z. B. Diabetes, Blutverdünner, pAVK, Neuropathie, MRSA, Allergien) übersichtlich an" },
      { text: "Status Neu / Aktiv / Überfällig / Inaktiv nach Wunsch-Intervall" },
      { text: "Zeitleiste mit Terminen, Doku, Fotos und Rechnungen, Dubletten-Prüfung" },
      { text: "Aufgaben mit Fälligkeit, auf Wunsch mit Link zur Akte; sie erscheinen auf „Heute“" },
      { text: "Versionierte Einwilligungen, Auskunft nach Art. 15 DSGVO als Datei" },
    ],
  },
  {
    id: "doku",
    title: "Behandlungsdoku am iPad und iPhone",
    lead: "Für den Behandlungsstuhl gebaut: große Touch-Ziele, wenige Schritte.",
    items: [
      { text: "Leistungen antippen, Fußschema mit Markierungen, Sterilgut-Charge per Barcode" },
      { text: "Befunde wahlweise im 2D-Schema oder am interaktiven 3D-Fußmodell markieren" },
      { text: "Eigene Textbausteine: Formulierungen einmal anlegen und in der Doku einfügen – PodoHero bringt keine fertigen medizinischen Texte mit" },
      { text: "Fotos direkt aus der Kamera – verschlüsselt gespeichert, nie in der Mediathek" },
      { text: "Nagelspangen-Episoden mit Pflichtfoto-Assistent (fehlendes Foto nur mit Begründung)" },
      { text: "Unveränderbare Einträge (§ 630f BGB), Korrekturen als Nachtrag, Gegenzeichnung für Azubis" },
      { text: "Strukturierte Anamnese mit Feld für die IWGDF-Risikoklasse (Einstufung durch die Fachkraft; die Leitlinien-Tabelle steht zum Nachschlagen daneben, die Software schlägt nichts vor), Online-Anamnese per Einmal-Link" },
      { text: "Übergabe-Modus: iPad zum Ausfüllen der Anamnese an die Patient:in geben – die übrigen Praxisdaten bleiben gesperrt, zurück nur mit PIN oder Passwort" },
      { text: "Sprachbericht: Diktat wird transkribiert und in Felder sortiert", status: "test" },
    ],
  },
  {
    id: "termine",
    title: "Terminplanung & Online-Buchung",
    lead: "Kalender, der Leistungsdauer, Feiertage und Abwesenheiten kennt.",
    items: [
      { text: "Tages- und Wochenansicht, Serientermine, Hausbesuche, Doppelbuchungsprüfung" },
      { text: "Feiertage je Bundesland, Warnung bei Terminen in Urlaub oder Krankheit" },
      { text: "Folgetermin-Vorschlag nach der Doku: aus Wunsch-Intervall oder Frequenz der Verordnung, sonst nach 6 Wochen" },
      { text: "Terminzettel zum Drucken und Kalenderdatei (.ics) – nur mit Name, Datum, Uhrzeit und Praxis" },
      { text: "Eigene Buchungsseite für Selbstzahler-Termine (Anfrage, Sie bestätigen) und eigene Praxis-Website" },
      { text: "Patientenportal: Patient:innen buchen selbst und verschieben in der Regel bis 24 h vorher" },
      { text: "Warteliste: Bei einer Absage bekommen passende Personen einen Link – wer zuerst annimmt, rückt nach (nur mit Einwilligung)" },
      { text: "Kalender-Feed (iCal) ohne Patientennamen" },
      { text: "Doctolib: CSV-Import und Auswertung von Bestätigungsmails", status: "test" },
      { text: "Kalender-Abo: Doctolib-Termine über einen Kalender-Synchronisationsdienst eines Drittanbieters alle 5 Minuten übernehmen – nur lesend, nie automatisch zugeordnet", status: "test" },
    ],
  },
  {
    id: "verordnungen",
    title: "GKV-Verordnungen & Abrechnungsvorbereitung",
    lead: "Von der Verordnungsprüfung bis zum Export für Ihr Abrechnungszentrum – mit Quellenangabe zu jeder Regel.",
    items: [
      { text: "Verordnungsprüfung nach Anlage 3 zum Podologie-Vertrag: Pflichtangaben, Fristen, Frequenz, Höchstmengen und Positionsnummern. Die Prüfung gibt Hinweise und ersetzt nicht Ihre eigene Kontrolle oder die des Abrechnungszentrums; für Absetzungen übernehmen wir keine Gewähr." },
      { text: "Ampeln für Behandlungsbeginn und Unterbrechung, verbrauchte Einheiten, Zuzahlung und Zuzahlungsbefreiung" },
      { text: "Unterschrift der versicherten Person je Behandlung am Tablet – oder bewusster Vermerk „Unterschrift auf der Papier-Verordnung“" },
      { text: "Zuzahlung ab 01.01.2027 mit 15 € statt 10 € je Verordnung, maßgeblich ist der erste Behandlungstag" },
      { text: "Leistungsnachweis als PDF mit allen Behandlungen und Unterschriften einer Verordnung" },
      { text: "Zuzahlungsquittung mit eigener Belegnummer und Buchung in der Kasse – ohne TSE; für Bareinnahmen im Echtbetrieb erst mit TSE-Anbindung" },
      { text: "Therapiebericht als PDF und Hinweis „Folgeverordnung anfordern“ mit Vorlage für die Arztpraxis" },
      { text: "Kennzeichen der Verordnungsart (03/04), Verordnungsbesonderheit und Genehmigung je Verordnung" },
      { text: "Absetzungen und Retaxen erfassen und bis zur Erledigung verfolgen, Korrektur und Neuabrechnung abgerechneter Verordnungen" },
      { text: "Abrechnungsreife Verordnungen als Export im neutralen Format zur Weitergabe an Ihr Abrechnungszentrum – ob Ihr Zentrum das Format übernimmt, bitte vorab klären; eine feste Partneranbindung besteht noch nicht. Die Übermittlung nach § 302 SGB V übernimmt das Zentrum." },
      { text: "Auswertung Kasse vs. privat und Belegliste als interne Übersicht für die Steuerberatung" },
      { text: "Erfassung mit Foto der Papierverordnung; Verordnung per Foto auslesen – jedes Feld wird angezeigt und erst nach Bestätigung übernommen", status: "test" },
      { text: "Direktabrechnung nach § 302 SGB V: Prüflauf und Testdatei-Export vorhanden; Versand an die Datenannahmestellen (mit Zertifikat) noch nicht möglich", status: "planned" },
      { text: "KIM-Postfach und Import der eVerordnung vorbereitet – Echtbetrieb braucht die TI-Komponenten (SMC-B, Konnektor, KIM-Anbieter)", status: "test" },
    ],
  },
  {
    id: "rechnungen",
    title: "Rechnungen, Kassenbuch & Gutscheine",
    lead: "Lückenlose Nummernkreise und klare Umsatzsteuer-Logik. Das Kassenbuch hat noch keine TSE (Anbindung in Vorbereitung).",
    items: [
      { text: "Rechnung, Quittung, Sammelrechnung, Ausfallhonorar, Storno – unveränderbar nach Ausstellung" },
      { text: "USt-Logik inkl. § 4 Nr. 14 UStG (mit Bestätigung) und Kleinunternehmerregelung" },
      { text: "Mischzahlung, Gutscheine mit Restwert, PDF-Rechnungen" },
      { text: "SumUp-Kartenterminal und Zahlungslink direkt aus der Rechnung", status: "test" },
      { text: "Kasse: Kassenbuch, Zählprotokoll, nummerierter Tagesabschluss (Z-Bon), DSFinV-K-Export – ohne TSE; für Bareinnahmen im Echtbetrieb erst mit TSE-Anbindung einsetzbar (in Vorbereitung)", status: "test" },
      { text: "Zuzahlungsquittungen für Kassenpatient:innen laufen direkt in die Kasse – ohne TSE; für Bareinnahmen im Echtbetrieb erst mit TSE-Anbindung" },
      { text: "TSE-Anbindung (fiskaly) in Vorbereitung – bis dahin nicht als elektronische Kasse für Bareinnahmen einsetzen", status: "planned" },
      { text: "Belege an lexoffice übertragen", status: "test" },
    ],
  },
  {
    id: "kommunikation",
    title: "Kommunikation & Erinnerungen",
    lead: "Weniger Ausfälle, mehr wiederkehrende Patient:innen – nur mit Einwilligung.",
    items: [
      { text: "Automatische Erinnerung 24 h vorher per E-Mail über Ihr eigenes Praxis-Postfach (Zugang nötig), Rückholung bei Überfälligkeit, Spangen-Kontrolle – nur mit Einwilligung, mit Schutz vor Doppelversand" },
      { text: "Dieselben Erinnerungen per SMS über Ihren eigenen SMS-Anbieter", status: "test" },
      { text: "Patientenportal: Termine, offene Rechnungen als PDF, Gutscheine, Buchen und Verschieben" },
      { text: "Posteingang für E-Mail, WhatsApp und SMS mit KI-Antwortvorschlägen", status: "test" },
      { text: "E-Mail-Versand über Ihr eigenes Praxis-Postfach" },
      { text: "SMS und WhatsApp (nur Organisatorisches)", status: "test" },
      { text: "Google-Bewertungen lesen und beantworten (ohne Gesundheitsdetails)", status: "test" },
      { text: "KI-Telefonassistent (Pilot in Vorbereitung): soll Anrufe annehmen, freie Termine nennen, Terminwünsche zur Bestätigung anlegen und Rückrufwünsche notieren", status: "planned" },
    ],
  },
  {
    id: "praxis",
    title: "Praxis, Hygiene & Team",
    lead: "Die Dinge, die sonst in Ordnern und Tabellen stecken.",
    items: [
      { text: "Pflegeheime: Bewohnerlisten, Besuchstag mit Schnell-Doku, Sammelrechnung je Monat" },
      { text: "Sterilgut-Chargen mit Freigabe, QR-Etiketten und Rückverfolgung" },
      { text: "Gerätebuch mit Wartungs-, Validierungs- und Prüffristen, Tages-Checkliste, Materialliste" },
      { text: "Arbeitszeiten und Abwesenheiten, Rollen: Inhaber:in, Podolog:in, Empfang, Azubi, Steuerberatung" },
      { text: "Auswertungen: Umsatz und Behandlungen je Monat, Fixkosten, Break-even" },
      { text: "Übernahme-Assistent für Exporte aus Pododesk und Tinana, Import aus Excel-Vorlage und Doctolib-CSV – jeweils mit Vorschau und Prüfbericht" },
    ],
  },
];

export const STATUS_LABEL: Record<FeatureStatus, string> = {
  live: "verfügbar",
  test: "Testmodus – Echtbetrieb mit eigenem Anbietervertrag",
  planned: "in Vorbereitung – noch nicht nutzbar",
};
