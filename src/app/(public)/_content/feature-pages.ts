/**
 * Einzelne Funktionsseiten unter /funktionen/<slug>. Nur, was laut docs/STATUS.md eingebaut ist; Einschränkungen
 * (Testmodus, TSE, § 302, Tarif) stehen auf der Seite, auf der die Funktion beworben wird.
 * Sitemap, llms.txt, Seitenfuß und die Karten auf /funktionen lesen diese Liste.
 */
import { AKTE_PHONE, KALENDER_PHONE, PORTAL_PHONE, SHOTS, type Screenshot } from "./screenshots";

export type FeatureSection = { heading: string; text: string; points: readonly string[]; shot?: Screenshot };

export type FeaturePage = {
  slug: string;
  /** Kurzname für Navigation und Karten */
  nav: string;
  /** Titel ohne Marke (Anhang „ · PodoHero“) */
  title: string;
  description: string;
  h1: string;
  intro: string;
  hero: Screenshot;
  sections: readonly FeatureSection[];
  /** „Gut zu wissen“: Grenzen und Voraussetzungen */
  limits: readonly string[];
  faq: readonly (readonly [string, string])[];
  article: { slug: string; label: string };
  related: readonly string[];
};

export const FEATURE_PAGES: readonly FeaturePage[] = [
  {
    slug: "dokumentation",
    nav: "Dokumentation",
    title: "Podologie-Dokumentation am iPad mit Fußschema",
    description: "Behandlungsdokumentation für die Podologie: Leistungen antippen, Befund am Fuß markieren, Fotos aufnehmen – am iPad, unveränderbar gespeichert.",
    h1: "Podologische Doku am iPad, mit Fußschema und Fotos",
    intro: "Sie dokumentieren dort, wo Sie behandeln. Leistungen tippen Sie an, Befunde markieren Sie am Fuß, wiederkehrende Sätze fügen Sie als eigenen Textbaustein ein.",
    hero: SHOTS.fussschema,
    sections: [
      {
        heading: "Befund dort eintragen, wo er sitzt",
        text: "Das Fußschema zeigt beide Füße mit Stellen vom Nagel bis zur Ferse. Sie tippen eine Stelle an und schreiben die Notiz direkt dazu. Wer lieber räumlich arbeitet, dreht das 3D-Fußmodell und markiert dort.",
        points: [
          "15 Stellen je Fuß, von Nagel D1 bis Fersenrand",
          "Fotos direkt aus der Kamera, verschlüsselt gespeichert und nicht in der Mediathek des Geräts",
          "Sterilgut-Charge per Barcode oder Eingabe",
        ],
        shot: SHOTS.fuss3d,
      },
      {
        heading: "Eigene Textbausteine statt Vorlagen von der Stange",
        text: "Formulierungen, die Sie oft brauchen, legen Sie einmal an und fügen sie in Befund, Reaktion oder Empfehlung ein. PodoHero bringt keine fertigen medizinischen Texte mit: Was in der Akte steht, stammt von Ihnen.",
        points: [
          "Baustein einem Feld zuordnen, damit er dort zuerst erscheint",
          "Anlegen und ändern dürfen Inhaber:in und Podolog:in",
          "Nach dem Speichern schlägt PodoHero den Folgetermin vor",
        ],
      },
      {
        heading: "Gespeichert heißt gespeichert",
        text: "Ein abgeschlossener Eintrag lässt sich über die Anwendung nicht mehr ändern. Korrekturen ergänzen Sie als Nachtrag, der ursprüngliche Text bleibt sichtbar (§ 630f BGB).",
        points: [
          "Nagelspangen als eigene Episode, mit Pflichtfoto vor dem Setzen und zum Abschluss (fehlendes Foto nur mit Begründung)",
          "Gegenzeichnung für Einträge von Azubis",
          "Anamnese mit Feld für die IWGDF-Risikoklasse (Einstufung durch die Fachkraft; die Leitlinien-Tabelle steht zum Nachschlagen daneben, die Software schlägt nichts vor)",
        ],
        shot: SHOTS.dokuEintrag,
      },
    ],
    limits: [
      "Für die Nutzung ist eine Internetverbindung nötig; Patientendaten werden nicht für die Offline-Nutzung auf dem Gerät gespeichert.",
      "Der Sprachbericht läuft im Testmodus: Für den Echtbetrieb brauchen Sie einen eigenen Vertrag mit einem Anbieter. KI-Ergebnisse sind Dokumentationshilfen, keine Diagnose.",
    ],
    faq: [
      ["Brauche ich ein iPad für die Dokumentation?", "Nein. PodoHero läuft im Browser, also auch am Computer, auf dem Smartphone und auf Android-Tablets. Die Doku ist mit großen Tippflächen für das iPad am Behandlungsstuhl ausgelegt."],
      ["Kann ich einen gespeicherten Eintrag korrigieren?", "Sie ergänzen einen Nachtrag mit Datum und Namen. Der ursprüngliche Eintrag bleibt lesbar und unverändert."],
      ["Können Patient:innen die Anamnese selbst ausfüllen?", "Ja, entweder vorab online über einen Einmal-Link oder in der Praxis am iPad. Im Übergabe-Modus bleiben die übrigen Praxisdaten gesperrt, zurück geht es nur mit PIN oder Passwort."],
      ["Schlägt PodoHero Befunde oder Diagnosen vor?", "Nein. PodoHero zeigt die von Ihnen erfassten Angaben an. Die fachliche Einschätzung liegt bei Ihnen."],
    ],
    article: { slug: "verordnung-df-nf-qf-praxissoftware", label: "Verordnung DF, NF, QF: was die Praxissoftware prüfen sollte" },
    related: ["hygiene", "verordnungen"],
  },
  {
    slug: "verordnungen",
    nav: "GKV-Verordnungen",
    title: "GKV-Verordnungen Podologie: prüfen & übergeben",
    description: "Heilmittelverordnungen in der Podologie prüfen, Fristen im Blick behalten, Unterschriften sammeln und abrechnungsreif an Ihr Abrechnungszentrum übergeben.",
    h1: "GKV-Verordnungen prüfen und abrechnungsreif übergeben",
    intro: "PodoHero begleitet jede Verordnung vom Eingang bis zur Übergabe an Ihr Abrechnungszentrum. Die Ampel zeigt, wo eine Frist läuft und was noch fehlt.",
    hero: SHOTS.verordnungen,
    sections: [
      {
        heading: "Vier Farben, die den Stand zeigen",
        text: "Grün heißt in Ordnung, Gelb heißt Achtung, Rot heißt Frist verpasst, Blau heißt abrechnungsreif. Daneben stehen die verbrauchten Einheiten und ein kurzer Hinweis, zum Beispiel „Letzte Einheit – Folgeverordnung anfragen“.",
        points: [
          "Prüfung nach Anlage 3 zum Podologie-Vertrag: Pflichtangaben, Fristen, Frequenz, Höchstmengen und Positionsnummern",
          "Quelle zu jeder Regel",
          "Vorlage zum Anfordern der Folgeverordnung und Therapiebericht als PDF",
        ],
      },
      {
        heading: "Unterschrift und Leistungsnachweis",
        text: "Nach jeder Behandlung unterschreibt die versicherte Person am Tablet. Liegt die Unterschrift auf der Papier-Verordnung, vermerken Sie das bewusst. Der Leistungsnachweis fasst alle Behandlungen einer Verordnung als PDF zusammen.",
        points: [
          "Je Behandlung eine Unterschrift oder ein Vermerk",
          "Kennzeichen der Verordnungsart (03/04), Verordnungsbesonderheit und Genehmigung",
          "Absetzungen und Retaxen bis zur Erledigung verfolgen",
        ],
      },
      {
        heading: "Zuzahlung, auch ab 2027",
        text: "PodoHero berechnet die Zuzahlung aus den Behandlungstagen und berücksichtigt hinterlegte Befreiungen. Ab 01.01.2027 beträgt der Betrag je Verordnung 15 € statt 10 €; maßgeblich ist der erste Behandlungstag. Beginnt eine Verordnung vom Dezember erst im Januar, weist die Akte darauf hin.",
        points: [
          "10 % der Kosten je Behandlungstag plus Betrag je Verordnung",
          "Zuzahlungsquittung mit eigener Belegnummer – ohne TSE; für Bareinnahmen im Echtbetrieb erst mit TSE-Anbindung",
        ],
      },
      {
        heading: "Übergabe an das Abrechnungszentrum",
        text: "Abrechnungsreife Verordnungen fassen Sie zu einem Abrechnungslauf zusammen und exportieren sie im neutralen Format. Ob Ihr Zentrum das Format übernimmt, bitte vorab klären; eine feste Partneranbindung besteht noch nicht. Die Übermittlung nach § 302 SGB V übernimmt das Zentrum.",
        points: ["Heilmittelkosten und Zuzahlungen je Lauf", "Korrektur und erneute Übergabe nach einer Absetzung"],
        shot: SHOTS.abrechnungslauf,
      },
    ],
    limits: [
      "In Vorbereitung: Direktabrechnung nach § 302 SGB V. Prüflauf und Testdatei-Export sind eingebaut; ein Versand an die Kassen ist noch nicht möglich.",
      "Die Prüfung gibt Hinweise und ersetzt nicht Ihre eigene Kontrolle oder die des Abrechnungszentrums; für Absetzungen übernehmen wir keine Gewähr.",
      "KIM-Postfach und Import der eVerordnung sind vorbereitet; der Echtbetrieb braucht die TI-Komponenten (SMC-B, Konnektor, KIM-Anbieter).",
    ],
    faq: [
      ["Rechnet PodoHero direkt mit den Krankenkassen ab?", "Nein. PodoHero bereitet die Verordnungen vor, die Abrechnung mit den Kassen übernimmt Ihr Abrechnungszentrum. Die Direktabrechnung nach § 302 SGB V ist in Vorbereitung."],
      ["Welche Diagnosegruppen kennt PodoHero?", "DF, NF, QF und UI. Die Prüfung richtet sich nach der Anlage 3 zum Podologie-Vertrag; zu jeder Regel nennt PodoHero die Quelle."],
      ["Mein Abrechnungszentrum hat ein eigenes Format. Geht das?", "PodoHero exportiert ein neutrales Format. Bitte klären Sie vorab mit Ihrem Zentrum, ob es dieses übernimmt."],
      ["Was passiert, wenn die Beginn-Frist verpasst wurde?", "Die Verordnung steht rot in der Liste, mit dem Datum der Frist und des ersten Behandlungstags. Wie es weitergeht, klären Sie mit der verordnenden Praxis."],
    ],
    article: { slug: "verordnung-df-nf-qf-praxissoftware", label: "Verordnung DF, NF, QF: was die Praxissoftware prüfen sollte" },
    related: ["dokumentation", "mobile-podologie"],
  },
  {
    slug: "terminplaner",
    nav: "Terminplaner",
    title: "Terminplaner Podologie mit Online-Buchung",
    description: "Terminplaner für die Podologie-Praxis: Kalender mit Risiko-Hinweisen, Online-Buchung, Warteliste, Folgetermin-Vorschlag, Terminzettel und Kalenderdatei.",
    h1: "Terminplaner für die Podologie-Praxis",
    intro: "Der Kalender zeigt nicht nur, wer kommt, sondern auch, welche Risiken Sie in der Akte erfasst haben. Freie Zeiten finden Sie nach Leistung und Behandler:in, und nach der Doku steht der nächste Termin schon als Vorschlag bereit.",
    hero: SHOTS.kalender,
    sections: [
      {
        heading: "Ein Kalender, der Ihre Praxis kennt",
        text: "Leistungsdauer, Arbeitszeiten, Feiertage Ihres Bundeslands und Urlaub sind berücksichtigt. Termine verschieben Sie per Ziehen, am iPad und Smartphone nach kurzem Gedrückthalten.",
        points: [
          "Tages- und Wochenansicht, eigene Farbe je Behandler:in",
          "Sperrzeiten für Pausen, Schulungen und Wartung, einmalig oder wiederkehrend",
          "„Freien Termin finden“: nächste freie Zeiten, zum Beispiel in 4 oder 6 Wochen",
          "Serientermine, Hausbesuche und Schutz vor Doppelbuchungen",
        ],
      },
      {
        heading: "Folgetermin, Terminzettel und Kalenderdatei",
        text: "Nach dem Speichern einer Behandlung schlägt PodoHero den nächsten Termin vor: aus dem Wunsch-Intervall der Akte oder der Frequenz der Verordnung, sonst nach 6 Wochen. Wochenenden und Feiertage werden übersprungen.",
        points: [
          "Patient:in, Leistung und Datum sind in der Terminanlage schon eingetragen",
          "Terminzettel zum Ausdrucken, nur mit Name, Datum, Uhrzeit und Praxis",
          "Kalenderdatei (.ics) für das Smartphone, ohne Angabe der Leistung",
        ],
        shot: SHOTS.terminzettel,
      },
      {
        heading: "Patient:innen buchen selbst",
        text: "Selbstzahler-Termine können über Ihre Buchungsseite angefragt werden; verbindlich werden sie mit Ihrer Bestätigung. Im Patientenportal sehen Ihre Patient:innen ihre Termine und können sie in der Regel bis 24 Stunden vorher verschieben oder absagen.",
        points: [
          "Sie legen fest, welche Leistungen online buchbar sind",
          "Warteliste: Bei einer Absage bekommen passende Personen einen Link, wer zuerst annimmt, rückt nach (nur mit Einwilligung)",
          "Patientenportal ab Tarif Praxis",
        ],
        shot: PORTAL_PHONE,
      },
    ],
    limits: [
      "Erinnerungen und Wartelisten-Nachrichten gehen nur an Personen mit Einwilligung: per E-Mail über Ihr eigenes Praxis-Postfach, per SMS über Ihren eigenen Anbieter. SMS laufen noch im Testmodus.",
      "Doctolib: CSV-Import und Kalender-Abo über einen Synchronisationsdienst eines Drittanbieters (Testmodus, nur lesend); es gibt keine Live-Schnittstelle.",
      "Ein KI-Telefonassistent für Terminwünsche ist in Vorbereitung und noch nicht nutzbar.",
    ],
    faq: [
      ["Können Kassenpatient:innen online buchen?", "Die öffentliche Buchungsseite ist für Selbstzahler-Termine gedacht. Welche Leistungen online buchbar sind, legen Sie im Leistungskatalog fest."],
      ["Steht auf dem Terminzettel die Behandlung?", "Nein. Auf Terminzettel und Kalenderdatei stehen nur Name, Datum, Uhrzeit und Ihre Praxis."],
      ["Kann ich den Kalender in mein Smartphone übernehmen?", "Ja, über einen Kalender-Feed (iCal). Er enthält nur Initialen, Zeit und Leistungskürzel, keine Patientennamen."],
      ["Was passiert bei Terminen im Urlaub?", "PodoHero warnt, wenn ein Termin auf eine eingetragene Abwesenheit oder einen Feiertag fällt."],
    ],
    article: { slug: "hausbesuche-und-pflegeheime-organisieren", label: "Hausbesuche und Pflegeheime organisieren" },
    related: ["mobile-podologie", "dokumentation"],
  },
  {
    slug: "mobile-podologie",
    nav: "Hausbesuch & Pflegeheim",
    title: "Software für mobile Podologie und Pflegeheime",
    description: "Mobile Podologie organisieren: Touren für Hausbesuche, Besuchstag im Pflegeheim mit Schnell-Doku, Fahrtenbuch und Sammelrechnung je Monat.",
    h1: "Software für mobile Podologie: Hausbesuche, Touren und Pflegeheime",
    intro: "Unterwegs zählt, was mit einer Hand geht. PodoHero zeigt die Tour des Tages, die Bewohnerliste im Heim und die Akte auf dem Smartphone oder iPad.",
    hero: SHOTS.besuchstag,
    sections: [
      {
        heading: "Besuchstag statt Einzelakten",
        text: "Im Pflegeheim öffnen Sie eine Liste mit allen Bewohner:innen, die Sie betreuen. Je Person tippen Sie die Leistung an, schreiben den Kurzbefund und speichern. Jede Zeile wird ein eigener, unveränderbarer Behandlungseintrag.",
        points: ["Risiken wie Blutverdünner stehen neben dem Namen", "Datum der letzten Behandlung je Person", "Rechnungsempfänger je Person: Patient:in, Angehörige, Betreuung oder Heim"],
        shot: SHOTS.pflegeheim,
      },
      {
        heading: "Touren für Hausbesuche",
        text: "Aus den Hausbesuchen eines Tages wird eine Tour. Ist die Lage der Adressen bekannt, schlägt PodoHero eine Reihenfolge vor und zeigt Strecke und Fahrzeit; ohne Routing-Dienst sind die Werte geschätzt und so gekennzeichnet. Sonst tragen Sie die Kilometer oder den Kilometerstand bei der Ankunft ein. Die Navigation öffnen Sie in Google Maps oder Apple Karten, erst beim Tippen und ohne eingebettete Karte.",
        points: ["Start ab Praxis, von Zuhause oder vom letzten Besuch", "„Ich fahre los“ legt die Fahrt im Fahrtenbuch an", "Hausbesuch-Pauschale oder Wegegeld mit eigenem km-Satz auf der Rechnung"],
        shot: SHOTS.touren,
      },
      {
        heading: "Eine Sammelrechnung je Monat",
        text: "Am Monatsende schlägt PodoHero die Positionen aus den Besuchstagen vor. Sie prüfen, bestätigen die Steuerbefreiung und stellen eine Rechnung an die Einrichtung aus.",
        points: ["Positionen je Bewohner:in und Datum", "Steuerbefreiung nach § 4 Nr. 14 UStG wird abgefragt und auf dem Beleg vermerkt"],
        shot: SHOTS.sammelrechnung,
      },
    ],
    limits: [
      "PodoHero braucht auch unterwegs eine Internetverbindung. Ohne Verbindung zeigt die App einen Hinweis; Patientendaten liegen nicht offline auf dem Gerät.",
      "Ob das Fahrtenbuch für Ihre Steuererklärung genügt, klären Sie bitte mit Ihrer Steuerberatung.",
    ],
    faq: [
      ["Eignet sich PodoHero für eine rein mobile Praxis?", "Ja. Kalender, Akte, Doku und Rechnung laufen auf Smartphone und iPad. Als Startort der Tour können Sie Ihre eigene Adresse hinterlegen."],
      ["Kann ich im Heim ohne WLAN arbeiten?", "Mit Mobilfunk ja. Ganz ohne Verbindung geht es nicht, weil Akten und Fotos nicht auf dem Gerät gespeichert werden."],
      ["Geht die Rechnung an das Heim oder an die Bewohner:innen?", "Das legen Sie je Person fest. Alle Personen mit dem Heim als Rechnungsempfänger lassen sich in einer Sammelrechnung zusammenfassen."],
      ["Welche Daten gehen an den Kartendienst?", "PodoHero sendet Anschriften an keinen Kartendienst. Erst wenn Sie die Navigation antippen, öffnet sich Google Maps oder Apple Karten mit der Zieladresse, ohne Namen. Für die Strecke gehen nur Koordinaten an einen Routing-Dienst, falls eingerichtet. Details stehen unter Unterauftragnehmer."],
    ],
    article: { slug: "hausbesuche-und-pflegeheime-organisieren", label: "Hausbesuche und Pflegeheime organisieren" },
    related: ["terminplaner", "verordnungen"],
  },
  {
    slug: "hygiene",
    nav: "Hygiene & Sterilgut",
    title: "Hygiene-Software Podologie: Chargen & Fristen",
    description: "Hygiene in der Podologie-Praxis dokumentieren: Sterilgut-Chargen freigeben und zurückverfolgen, Gerätefristen, Tages-Checkliste und Material mit Bestellliste.",
    h1: "Hygiene dokumentieren: Sterilgut, Geräte, Checklisten",
    intro: "Was sonst in Ordnern steckt, steht hier an einer Stelle: offene Chargen, anstehende Prüfungen, die Checkliste für heute und das Material, das nachbestellt werden muss.",
    hero: SHOTS.hygiene,
    sections: [
      {
        heading: "Von der Charge bis zur Behandlung",
        text: "Jede Aufbereitung bekommt eine Chargennummer. Sie geben die Charge frei oder sperren sie; diese Entscheidung ist endgültig. In der Doku scannen Sie das Etikett, damit nachvollziehbar bleibt, bei wem welche Instrumente verwendet wurden.",
        points: ["Etiketten mit QR-Code zum Ausdrucken; er enthält nur die Chargennummer", "Rückverfolgung: alle Behandlungen zu einer Charge", "Freigabe mit Name und Zeitpunkt"],
      },
      {
        heading: "Gerätefristen im Blick",
        text: "Im Gerätebuch hinterlegen Sie Wartung, Validierung und elektrische Prüfung. Beim Öffnen des Bereichs Hygiene legt PodoHero für Fristen innerhalb von 30 Tagen eine Aufgabe an, die danach auf „Heute“ steht.",
        points: ["Überfällige und anstehende Fristen auf einen Blick", "Eigene Aufgaben mit Fälligkeit ergänzen, auf Wunsch mit Link zur Akte"],
        shot: SHOTS.aufgaben,
      },
      {
        heading: "Checkliste und Material",
        text: "Die Checkliste trennt tägliche und wöchentliche Aufgaben und lässt sich an Ihren Hygieneplan anpassen. Abgehakt wird mit Name und Uhrzeit. Beim Material sagt Ihnen der Mindestbestand, was auf die Bestellliste gehört.",
        points: ["Punkte ergänzen oder entfernen", "Bestellliste nach Lieferant zum Ausdrucken"],
      },
    ],
    limits: [
      "PodoHero ersetzt keinen Hygieneplan und keine Validierung. Welche Punkte für Ihre Praxis gelten, legen Sie nach Ihrem Hygieneplan und den Vorgaben Ihrer Behörde fest.",
      "Die Werte des Sterilisators tragen Sie selbst ein; eine direkte Verbindung zum Gerät gibt es nicht.",
    ],
    faq: [
      ["Ersetzt PodoHero den Hygieneplan?", "Nein. PodoHero hilft beim Dokumentieren. Den Hygieneplan erstellen Sie selbst; unsere Checkliste im Wissensbereich nennt Quellen dazu."],
      ["Wie finde ich betroffene Patient:innen nach einem Fehler?", "Öffnen Sie die Charge: PodoHero zeigt alle Behandlungen, bei denen sie eingetragen wurde."],
      ["Kann das Team die Checkliste abhaken?", "Ja, Inhaber:in, Podolog:innen und Azubis. Zu jedem Punkt steht, wer ihn wann erledigt hat."],
      ["Brauche ich einen Etikettendrucker?", "Die Etiketten sind eine druckbare Seite. Welches Papier oder welchen Drucker Sie dafür verwenden, entscheiden Sie."],
    ],
    article: { slug: "hygieneplan-podologie-checkliste", label: "Hygieneplan Podologie: Checkliste für den Praxisalltag" },
    related: ["dokumentation", "mobile-podologie"],
  },
];

export const featurePageBySlug = (slug: string) => FEATURE_PAGES.find((f) => f.slug === slug);

/** Passende Funktionsseite je Bereich auf /funktionen (id aus FEATURE_GROUPS) */
export const GROUP_PAGES: Record<string, readonly string[]> = {
  doku: ["dokumentation"],
  termine: ["terminplaner"],
  verordnungen: ["verordnungen"],
  praxis: ["hygiene", "mobile-podologie"],
};

/** Smartphone-Bilder für /app */
export const APP_PHONES = [KALENDER_PHONE, AKTE_PHONE] as const;
