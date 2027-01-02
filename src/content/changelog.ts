/**
 * Neuigkeiten („Neu in PodoHero“): erscheinen nach jeder Anmeldung als Popup und dauerhaft unter /neuigkeiten.
 *
 * Regeln für neue Einträge:
 *  - Neueste Einträge OBEN. `id` = Datum (JJJJ-MM-TT), bei mehreren am selben Tag mit Zusatz („2026-11-09-b“).
 *    Die id wird als Text verglichen – sie muss also mit jedem neuen Eintrag größer werden.
 *  - Einfaches Deutsch, Nutzen für die Praxis statt Technik.
 *  - `audience`: "all" (Standard) = alle; "owner" = nur Inhaber:innen; "platform" = nur Plattform-Betreiber.
 *  - Erst eintragen, wenn die Funktion auf main live ist (siehe Entwürfe ganz unten).
 */

export type ChangelogTag = "neu" | "verbessert" | "behoben";
export type ChangelogAudience = "all" | "owner" | "platform";

export type ChangelogItem = { text: string; tag: ChangelogTag; href?: string };

export type ChangelogEntry = {
  id: string;
  /** ISO-Datum (JJJJ-MM-TT) */
  date: string;
  title: string;
  items: ChangelogItem[];
  audience?: ChangelogAudience;
};

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: "2027-01-02-d",
    date: "2027-01-02",
    title: "Kalender abonnieren",
    audience: "owner",
    items: [
      { tag: "neu", text: "Deine PodoHero-Termine siehst du jetzt auch in Apple, Google, Microsoft 365 und anderen Kalendern: Link erzeugen, Anbieter anklicken, fertig. Im Abo stehen nur Initialen, Uhrzeit und Leistungskürzel.", href: "/einstellungen/kalender" },
    ],
  },
  {
    id: "2027-01-02-c",
    date: "2027-01-02",
    title: "Heilpraktikererlaubnis hinterlegen",
    audience: "owner",
    items: [
      { tag: "neu", text: "In der Einrichtung und unter Einstellungen → Praxisdaten gibst du an, ob du eine Heilpraktikererlaubnis hast. Mit Erlaubnis schlägt PodoHero die passende Bezeichnung für deine Belege vor und ergänzt das Impressum deiner Praxis-Website. Trag dort auch deine Aufsichtsbehörde ein.", href: "/einstellungen/praxis#qualifikation" },
      { tag: "neu", text: "Ohne Erlaubnis erinnert PodoHero bei Rechnungen über Heilbehandlungen an die nötige ärztliche Verordnung." },
    ],
  },
  {
    id: "2027-01-02-b",
    date: "2027-01-02",
    title: "Praxis einrichten: mehr Schritte, klare Übersicht",
    audience: "owner",
    items: [
      { tag: "neu", text: "Die Einrichtung fragt jetzt auch Steuer- und Bankangaben und deine Kasse ab, zeigt einen kurzen Rundgang und am Ende, was noch fehlt.", href: "/willkommen" },
    ],
  },
  {
    id: "2027-01-02",
    date: "2027-01-02",
    title: "Admins verwalten und Praxen anlegen",
    audience: "platform",
    items: [
      { tag: "neu", text: "Vom Backend angelegte Praxen stimmen nach der ersten Anmeldung AGB und AVV zu und werden dann durch die Einrichtung geführt." },
      { tag: "neu", text: "Neuer Bereich „Analytics“: Umsatz je Monat, Testphasen, Kündigungen, Praxen zum Nachfassen und die Nutzungszahlen." },
      { tag: "verbessert", text: "Die Plattform-Konsole heißt jetzt Admin und liegt unter /admin. Alte Links führen automatisch dorthin.", href: "/admin" },
      { tag: "neu", text: "Unter Admin → Benutzer fügt der Hauptadmin weitere Admins hinzu oder entzieht ihnen die Rechte. Zur Sicherheit wird dabei das eigene Passwort abgefragt.", href: "/admin/benutzer" },
      { tag: "neu", text: "Der Hauptadmin kann Praxen löschen: Testpraxen im nächsten nächtlichen Lauf, Praxen mit echten Daten nach 30 Tagen. Bis dahin lässt es sich zurücknehmen.", href: "/admin" },
      { tag: "neu", text: "Unter Admin → Praxis anlegen richtest du eine neue Praxis samt Inhaber:in ein. Die Person bekommt einen Link und legt ihr Passwort selbst fest.", href: "/admin/praxis-neu" },
    ],
  },
  {
    id: "2026-12-28",
    date: "2026-12-28",
    title: "Datenauskunft umfangreicher",
    items: [
      { tag: "verbessert", text: "Die Datenauskunft in der Kundenakte enthält jetzt auch Verordnungen, Therapieberichte, Unterschriften, Spangen, Warteliste, Erinnerungen, Aufgaben, Nachrichten, Telefonate, Mahnungen, gekaufte Gutscheine und die eigenen Posten auf Heim-Sammelrechnungen. Fotos und Unterschriften stehen nur als Liste darin. Fehlt dir ein Recht, steht in der Datei, welcher Teil nicht enthalten ist." },
      { tag: "verbessert", text: "Je Rechnung gilt nur noch ein Zahlungslink: Erzeugst du einen neuen oder geht das Geld auf anderem Weg ein, wird der alte abgeschaltet. Das senkt das Risiko doppelter Zahlungen." },
      { tag: "verbessert", text: "Stornierst du eine Rechnung mit Zahlungslink und SumUp ist gerade nicht erreichbar, schaltet PodoHero den Link später selbst ab. Klappt das mehrmals nicht, findest du eine Nachricht im Posteingang." },
    ],
  },
  {
    id: "2026-12-24-j",
    date: "2026-12-24",
    title: "Kartenzahlung am Terminal nicht doppelt",
    items: [
      { tag: "verbessert", text: "Drückst du „Kartenzahlung am Terminal“ ein zweites Mal, sieht PodoHero erst bei SumUp nach. Ist schon bezahlt, wird die Zahlung gebucht. Steht das Ergebnis noch nicht fest, fragt PodoHero nach, bevor der Betrag noch einmal ans Terminal geht." },
    ],
  },
  {
    id: "2026-12-24-i",
    date: "2026-12-24",
    title: "Kassieren auch bei wackligem Internet",
    items: [
      { tag: "verbessert", text: "Bricht die Verbindung ab, während du eine Rechnung, eine Anzahlung oder einen Gutschein ausstellst, eine Zahlung oder Zuzahlung buchst, stornierst oder das Kassenbuch führst, bleiben deine Eingaben stehen und PodoHero sagt dir, was los ist. Lade die Seite nicht neu, sondern sende das Formular noch einmal ab: Es wird nichts doppelt gebucht." },
      { tag: "verbessert", text: "Verordnung nach abgelaufener Frist wieder aufgenommen: Jede Begründung steht jetzt dauerhaft in der Akte, auch wenn du das mehrmals machst." },
      { tag: "behoben", text: "Doku: PodoHero warnt nicht mehr vor ungespeicherten Eingaben, wenn du gar nichts geändert hast." },
    ],
  },
  {
    id: "2026-12-24-h",
    date: "2026-12-24",
    title: "Mehr Schutz für Gesundheitsangaben",
    items: [
      { tag: "verbessert", text: "Der Empfang sieht und ändert Risiken, Allergien und wichtige medizinische Hinweise nicht mehr. Das gilt auch für Heilmittel und Dokumentation in Terminen, die aus Tinana übernommen wurden. Was die Behandlung eingetragen hat, bleibt beim Speichern durch den Empfang unverändert. Allgemeine Notizen sehen weiterhin alle – dort bitte keine Gesundheitsangaben eintragen.", href: "/kunden" },
      { tag: "neu", text: "Die „Wichtige Information“ aus dem Doctolib-Import steht jetzt oben in der Akte. Sie sieht nur, wer medizinische Inhalte sehen darf.", href: "/kunden" },
      { tag: "verbessert", text: "Die Patientenliste für Doctolib exportiert nur noch die Inhaber:in." },
      { tag: "verbessert", text: "Passwort ändern und Entsperr-PIN: Nach fünf falschen Passwörtern ist die Eingabe für 15 Minuten gesperrt.", href: "/einstellungen/sicherheit" },
      { tag: "behoben", text: "Falsche Eingaben, zum Beispiel der 31.02., eine unvollständige Postleitzahl oder ein negativer Preis, führen zu einer verständlichen Meldung. Deine Eingaben bleiben stehen." },
      { tag: "behoben", text: "Excel-Import: Ungewöhnlich aufgebaute Dateien bremsen PodoHero nicht mehr aus. Du bekommst einen Hinweis, was an der Datei nicht passt." },
    ],
  },
  {
    id: "2026-12-24-g",
    date: "2026-12-24",
    title: "Übersichtlicher und leichter zu bedienen",
    items: [
      { tag: "neu", text: "Letzter Befund: In der Akte und beim Dokumentieren steht der letzte Eintrag jetzt ganz oben, mit markierten Stellen am Fuß und Empfehlung. Sichtbar ist er nur für alle, die Behandlungsdaten sehen dürfen." },
      { tag: "neu", text: "Ungespeicherte Doku: PodoHero fragt nach, bevor du die Seite neu lädst, über das Menü wechselst, dich abmeldest oder zurückgehst – aber nur, wenn du etwas geändert hast." },
      { tag: "verbessert", text: "Funkloch beim Speichern: In der Doku, der Anamnese, bei Patienten, Terminen, Verordnungen und vielen Einstellungen bleiben deine Eingaben stehen, und PodoHero sagt dir, was los ist. Eine Doku kannst du danach einfach noch einmal speichern, sie wird nicht doppelt angelegt." },
      { tag: "verbessert", text: "„Heute“ zeigt den laufenden oder nächsten Termin groß mit allen Aktionen. Die übrigen Termine stehen kompakt darunter, weitere Aktionen findest du dort unter „⋯“.", href: "/heute" },
      { tag: "verbessert", text: "Einwilligungen haben einen deutlichen Knopf neben dem Status. Vor dem Erfassen und Widerrufen fragt PodoHero nach." },
      { tag: "verbessert", text: "Verordnungen am Handy und Tablet: Frist und Hinweis siehst du ohne seitliches Wischen. Die Ampel hat jetzt je Stand ein eigenes Zeichen und ist auch ohne Farbe zu unterscheiden.", href: "/verordnungen" },
      { tag: "verbessert", text: "Einstellungen „Praxis“ und „Schnittstellen“ sind viel kürzer: Abschnitte klappst du bei Bedarf auf, der Stand steht in der Kopfzeile. Bei einem Fehler öffnet sich der Abschnitt von selbst." },
      { tag: "verbessert", text: "Lässt sich eine Rechnung noch nicht ausstellen, steht der Grund direkt am Knopf." },
      { tag: "verbessert", text: "Fußschema: Unter dem Bild erklärt PodoHero alle Kürzel." },
      { tag: "verbessert", text: "Bedienung mit Tastatur, Screenreader und großer Schrift: Felder verschwinden nicht mehr hinter der Leiste mit „Speichern“, der Fokus bleibt nach dem Speichern an seiner Stelle, und schwache Farben sind kräftiger." },
    ],
  },
  {
    id: "2026-12-24-f",
    date: "2026-12-24",
    title: "Verordnungen: berichtigen, abbrechen, abrechnen",
    items: [
      { tag: "neu", text: "Angaben berichtigen: Ein Tippfehler bei Krankenkasse, Diagnose oder Position lässt sich auch nach der ersten Behandlung korrigieren, solange die Verordnung nicht abgerechnet ist. Du gibst eine Begründung an, und der alte Wert bleibt an der Verordnung sichtbar. Was nur die Ärztin oder der Arzt ändern darf, fragt PodoHero eigens ab.", href: "/verordnungen" },
      { tag: "neu", text: "Verordnung beim Speichern der Doku vergessen? Du kannst die Behandlung nachträglich zuordnen. Der Eintrag selbst bleibt unverändert." },
      { tag: "neu", text: "Frist überschritten: Mit „Erbrachtes abrechnen“ rechnest du die schon geleisteten Behandlungen direkt ab.", href: "/verordnungen" },
      { tag: "verbessert", text: "Stornieren fragt jetzt nach und lässt sich mit Begründung zurücknehmen." },
      { tag: "verbessert", text: "Endet eine Verordnung vorzeitig, bestätigst du bei Bedarf, welche Leistungen an welchem Tag erbracht wurden. Mehr als die Höchstmenge musst du vor der Abrechnung bewusst bestätigen. Bei langfristigem Bedarf entfällt der Hinweis." },
      { tag: "verbessert", text: "Behandlungsrhythmus wie „6-wöchentlich“ oder „1x monatlich“ wird jetzt verstanden. Bei unklaren Angaben bittet PodoHero dich, selbst zu prüfen." },
      { tag: "verbessert", text: "eVerordnung: Weitere Diagnosen werden übernommen oder angezeigt." },
      { tag: "behoben", text: "Zuzahlung bei abgebrochenen und abgelaufenen Verordnungen: Berechnet werden nur noch die erbrachten Behandlungen. Nach einem Storno zeigt PodoHero, dass die bezahlte Zuzahlung ganz zu erstatten ist." },
      { tag: "behoben", text: "Die Abrechnungsliste zeigt bei der Zuzahlung, was wirklich bezahlt ist – auch bei Teilzahlungen und Erstattungen.", href: "/verordnungen/abrechnung" },
      { tag: "behoben", text: "Passt das Behandlungsdatum nicht zur gewählten Verordnung, sagt die Doku jetzt warum, statt ohne Verordnung zu speichern." },
    ],
  },
  {
    id: "2026-12-24-e",
    date: "2026-12-24",
    title: "Termine und Suche: verlässlicher, auch in großen Praxen",
    items: [
      { tag: "neu", text: "Online- und Telefon-Termine: Über „Termin bestätigen“ sagst du verbindlich zu, danach verschwindet der Hinweis „Unbestätigt“. PodoHero schickt dabei keine Nachricht: Bitte gib selbst Bescheid, Telefon oder E-Mail aus der Akte stehen direkt dabei. Ist die falsche Person eingetragen, ordnest du den Termin einer anderen zu.", href: "/kalender" },
      { tag: "neu", text: "Posteingang: Nachrichten ordnest du jetzt per Namenssuche zu, nicht mehr über die Patientennummer. Ältere offene Nachrichten erreichst du durch Blättern, die Gesamtzahl steht dabei.", href: "/posteingang" },
      { tag: "neu", text: "Online-Buchung lässt sich in den Einstellungen ein- und ausschalten. Neue Praxen starten ausgeschaltet, bei bestehenden Praxen bleibt alles, wie es ist.", href: "/einstellungen/praxis#online-buchung" },
      { tag: "verbessert", text: "Patient:in wählen: Beim neuen Termin, beim Zuordnen, im Pflegeheim und in der Rechnung durchsucht PodoHero jetzt alle Personen deiner Praxis, egal wie viele es sind.", href: "/kalender/neu" },
      { tag: "verbessert", text: "Patientenliste: Filter wie „Überfällig“ erfassen alle Personen, mit Gesamtzahl und Seiten zum Blättern.", href: "/kunden" },
      { tag: "verbessert", text: "Neuer Termin und Verschieben: PodoHero weist auf Zeiten in der Vergangenheit hin und lehnt Tage ab, die es nicht gibt. Hat jemand den Termin inzwischen verschoben, wirst du gewarnt." },
      { tag: "verbessert", text: "Neue Person mit gleichem Vor- und Nachnamen: Der Hinweis auf einen möglichen doppelten Eintrag kommt jetzt auch, wenn ein Geburtsdatum fehlt." },
      { tag: "behoben", text: "Warteliste und Patientenportal bieten nur noch Zeiten an, an denen die Behandler:in wirklich da und frei ist. Der Termin einer Kollegin verhindert kein Angebot mehr. Geht nach einer Absage kein Angebot raus, nennt die Meldung den Grund.", href: "/kalender/warteliste" },
      { tag: "behoben", text: "Kalender-Abo: Überschneidungen mit Online-Terminen ohne Behandler:in werden angezeigt. Neue Termine am Ende des Zeitraums fehlen nicht mehr." },
      { tag: "behoben", text: "Verstorbene und archivierte Personen lassen sich keinem kommenden Termin mehr zuordnen. Nachrichten von Angehörigen ordnest du Verstorbenen weiterhin zu." },
    ],
  },
  {
    id: "2026-12-24-d",
    date: "2026-12-24",
    title: "Belege, Gutscheine und Buchhaltung",
    items: [
      { tag: "neu", text: "Gutschein verkaufen: Zahlart wählen, fertig ist der Verkaufsbeleg. Das Geld steht am selben Tag in Kasse und Tagesabschluss. Bei Einzweckgutscheinen fällt die Umsatzsteuer beim Verkauf an, bei Mehrzweckgutscheinen erst beim Einlösen – gezählt wird nur einmal. Verschenkte und ältere Gutscheine ohne Verkauf legt nur noch die Inhaber:in an.", href: "/gutscheine" },
      { tag: "neu", text: "Buchhaltung prüfen: Unter Rechnungen siehst du Anzahlungen, die nie angerechnet wurden, fehlende Stornos, fehlende Gutscheinverkäufe und unklare Übertragungen an lexoffice.", href: "/rechnungen" },
      { tag: "verbessert", text: "Jeder neue Beleg trägt das heutige Datum als Rechnungsdatum. Den Tag der Behandlung gibst du wie bisher als Leistungsdatum an." },
      { tag: "verbessert", text: "Fehlen Name oder Anschrift deiner Praxis, erstellt PodoHero keine Rechnung mehr, sondern führt dich zu den Praxisdaten. Der Hinweis steht für Inhaber:innen auch auf „Heute“. Über 250 € ist auch die Steuernummer oder USt-IdNr. nötig. Quittungen über die Zuzahlung gehen immer.", href: "/einstellungen/praxis" },
      { tag: "verbessert", text: "Beleg zur Behandlung: Vorgeschlagen werden die dokumentierten Leistungen. Fehlt die Doku, nimmt PodoHero die des Termins und sagt es dazu. Kassenleistungen aus einer Verordnung schlägt es nicht noch einmal privat vor." },
      { tag: "verbessert", text: "Rechnung mit Gutschein storniert: Der Gutscheinanteil geht zurück auf denselben Gutschein. Bar oder per Karte erstattest du nur, was so bezahlt wurde." },
      { tag: "verbessert", text: "Tagesabschluss: Der älteste offene Tag wird zuerst vorgeschlagen, auch über den Jahreswechsel.", href: "/kasse" },
      { tag: "verbessert", text: "lexoffice: Kein Beleg wird mehr doppelt gesendet. Bricht die Verbindung ab, fragt PodoHero nach, statt still zu wiederholen. Ein Storno geht nur hinüber, wenn der ursprüngliche Beleg dort ist." },
      { tag: "behoben", text: "Rechnungsliste: Die Summen zählen jetzt alle Treffer, nicht nur die angezeigten. Offene Beträge und Erstattungen stehen getrennt.", href: "/rechnungen" },
      { tag: "behoben", text: "Wird ein Beleg in mehreren Teilen bezahlt, stimmt die Umsatzsteuer in Kasse und Tagesabschluss auf den Cent." },
    ],
  },
  {
    id: "2026-12-24-b",
    date: "2026-12-24",
    title: "Einwilligungen klarer, Hinweise auf allen Patientenseiten",
    items: [
      { tag: "neu", text: "Rückholung und Spangen-Erinnerung brauchen jetzt eine eigene, freiwillige Einwilligung: „Hinweise auf fällige Folgetermine“. Die Zustimmung zu Terminerinnerungen reicht dafür nicht mehr. Bis die neue Einwilligung vorliegt, schreibt PodoHero diese Personen nicht an. Wen das betrifft und wie du die Einwilligung nachholst, siehst du unter Erinnerungen.", href: "/einstellungen/erinnerungen" },
      { tag: "neu", text: "E-Mails an deine Patient:innen gehen über das E-Mail-Konto deiner Praxis. Ist noch keines verbunden, sagt dir PodoHero das auf „Heute“ und beim Senden. Erinnerungen gehen dann per SMS oder WhatsApp raus, wenn das erlaubt und eingerichtet ist. Sonst schiebt PodoHero sie auf. Bei der Warteliste bekommst du einen Vorschlag zum Anrufen.", href: "/einstellungen/schnittstellen" },
      { tag: "neu", text: "Patientenportal, Online-Anamnesebogen und Terminangebote der Warteliste zeigen unten Impressum und Datenschutzhinweise deiner Praxis – auch wenn du keine Website mit PodoHero hast. Fehlen Angaben im Impressum, sagt dir PodoHero das." },
      { tag: "verbessert", text: "Warteliste: Beim Eintragen hältst du fest, ob die Person über freie Termine benachrichtigt werden möchte." },
      { tag: "verbessert", text: "Anamnesebogen: Der Langzeitzucker (HbA1c) lässt sich auch mit Prozentzeichen eingeben. Steht dort ein Wert in mmol/mol, erklärt der Bogen, welche Angabe gebraucht wird." },
      { tag: "verbessert", text: "Patientenportal und Anamnesebogen melden nach dem Absagen, Buchen oder Absenden deutlich, dass es geklappt hat – auch für Menschen, die sich die Seite vorlesen lassen." },
      { tag: "behoben", text: "Online-Anamnese: Kreuzt jemand eine Einwilligung nicht an, bleibt eine früher erteilte Einwilligung bestehen. Vorher galt das als Widerruf. Unter Erinnerungen siehst du, bei wem das vielleicht ungewollt passiert ist, damit du nachfragen kannst.", href: "/einstellungen/erinnerungen" },
    ],
  },
  {
    id: "2026-12-24-a",
    date: "2026-12-24",
    title: "Einladungen, Adressen und Zuzahlung",
    items: [
      { tag: "neu", text: "Einladungen sind besser geschützt: Wer mit einem bestehenden Konto in ein Team eingeladen wird, kann erst annehmen, wenn die eigene E-Mail-Adresse bestätigt ist. An der Anmeldung und deinen bisherigen Praxen ändert sich nichts. Bestätigen kannst du unter Einstellungen → Sicherheit. Neue Teammitglieder mit Startpasswort steigen wie gewohnt ein." },
      { tag: "neu", text: "Verordnung aus einem anderen Programm, schon abgerechnet: Hast du beim Quittieren ein falsches Datum für die erste Behandlung eingetragen, kannst du es ohne Storno berichtigen, wenn danach nichts mehr zu zahlen ist.", href: "/verordnungen" },
      { tag: "verbessert", text: "Zuzahlung bei solchen Verordnungen: Beginnt oder endet eine Befreiung zum Jahreswechsel, zählt der Tag der ersten Behandlung. Möglicherweise fällige 10 € und zu viel gezahlte Beträge zeigt PodoHero jetzt an.", href: "/verordnungen" },
      { tag: "verbessert", text: "Mehr Datenschutz bei Adressen: PodoHero fragt keine öffentliche Adresssuche im Internet mehr an. Ohne eigene Adresssuche tippst du Adressen von Hand ein und trägst bei Fahrten die Kilometer selbst ein.", href: "/touren" },
      { tag: "verbessert", text: "Testphase: Solange die E-Mail-Adresse der Inhaberin oder des Inhabers nicht bestätigt ist, verschickt PodoHero höchstens 20 Terminerinnerungen am Tag. Bestätigen kannst du sie unter Einstellungen → Sicherheit.", href: "/einstellungen/sicherheit" },
    ],
  },
  {
    id: "2026-12-23-h",
    date: "2026-12-23",
    title: "Abrechnung: weniger doppelt, weniger übersehen",
    items: [
      { tag: "neu", text: "Privat und Krankenkasse: Läuft eine Behandlung schon über eine Verordnung, fragt PodoHero beim privaten Beleg nach – und umgekehrt beim Setzen auf „abrechnungsreif“ und beim Abrechnungslauf. Zusätzliche private Leistungen bestätigst du mit einem Haken.", href: "/rechnungen" },
      { tag: "neu", text: "Verordnung aus einem anderen Programm: Du kannst angeben, wann die erste Behandlung war. Davon hängt ab, ob 10 € oder ab 01.01.2027 15 € Zuzahlung je Verordnung anfallen. Ist der Tag unbekannt, fragt PodoHero nach. Wurden bei einer schon abgerechneten Verordnung 10 € quittiert, erinnert ein Hinweis an den möglichen Rest.", href: "/verordnungen" },
      { tag: "verbessert", text: "Vor der ersten Behandlung steht bei der Zuzahlung jetzt überall „geschätzt“." },
      { tag: "verbessert", text: "Neue Hinweise an der Verordnung: wenn eine Befreiung erst nach „abrechnungsreif“ eingetragen wurde und wenn eine schon gezahlte Zuzahlung zu erstatten ist, weil die Verordnung ohne Behandlung storniert wurde oder verfallen ist." },
      { tag: "verbessert", text: "Tagesabschluss: Kommt nach dem Anzeigen noch eine Zahlung dazu, auch mit Karte, zeigt PodoHero den neuen Stand und lässt dich neu bestätigen.", href: "/kasse" },
      { tag: "verbessert", text: "Weicht der Behandlungstag in der Doku vom Leistungsdatum einer schon ausgestellten Quittung ab, zeigt die Doku die Quittung an, damit du sie berichtigen kannst." },
      { tag: "behoben", text: "Der Vorschlag für Sammelrechnungen lässt keinen Termin mehr aus, wenn am selben Tag eine Behandlung zu einem anderen Termin dokumentiert wurde. Stehen zwei Leistungen vom selben Tag auf einem Beleg, fragt PodoHero im Zweifel nach." },
      { tag: "behoben", text: "Doku: Werden zwei Einträge zur selben Person fast gleichzeitig gespeichert, lassen sich danach weiterhin neue Einträge anlegen." },
    ],
  },
  {
    id: "2026-12-23-g",
    date: "2026-12-23",
    title: "Kalender-Abo: bitte neuen Link erzeugen",
    items: [
      { tag: "verbessert", text: "Wichtig: Alle bisherigen Kalender-Abo-Links enden mit diesem Update. Deine Termine erscheinen in der Kalender-App auf Handy oder Computer erst wieder, wenn du in den Einstellungen einen neuen Link erzeugst und dort einträgst. Jede Person im Team macht das für sich.", href: "/einstellungen/schnittstellen" },
      { tag: "neu", text: "Einen Kalender-Abo-Link kannst du jetzt jederzeit ungültig machen, zum Beispiel wenn du dein Handy verloren hast.", href: "/einstellungen/schnittstellen" },
      { tag: "verbessert", text: "Verschickt deine Praxis E-Mails über PodoHero statt über ein eigenes Postfach, steht als Absender jetzt „PodoHero im Auftrag von …“ mit deinem Praxisnamen." },
      { tag: "verbessert", text: "Testphase und Kostenlos-Tarif ohne eigenes Postfach: Terminerinnerungen haben ein eigenes Tageslimit von 100 E-Mails, alle anderen E-Mails eines von 20. Was darüber liegt, siehst du als „nicht versendet – Tageslimit“. Terminerinnerungen versucht PodoHero bis drei Stunden vor dem Termin erneut, andere E-Mails nicht.", href: "/einstellungen/erinnerungen" },
      { tag: "verbessert", text: "Einladungen ins Team nimmt die eingeladene Person jetzt selbst an. Bis dahin steht sie unter „Offene Einladungen“.", href: "/einstellungen/team" },
    ],
  },
  {
    id: "2026-12-23-f",
    date: "2026-12-23",
    title: "Aufgeräumt: ruhigere Startseite, geführter Tagesabschluss, besser lesbar",
    items: [
      { tag: "verbessert", text: "Heute: Die Kennzahlen führen per Tipp direkt zu Kalender, Kasse, Rechnungen und Posteingang. Bei erledigten Terminen steht „Quittung“ gleich in der Zeile – auch unter „Behandlung“. Der Vertrags-Hinweis (AVV) ist kürzer, die Schnittstellen-Karte meldet sich nur noch bei Fehlern oder echten Verbindungen.", href: "/heute" },
      { tag: "verbessert", text: "Terminliste: Normale Termine sind neutral, erledigte grün, Hausbesuche gelb – Rot gibt es nur noch bei Problemen. „Nicht da“ und „Absagen“ liegen im Menü „⋯“, auf dem Handy steht die Uhrzeit über dem Namen." },
      { tag: "verbessert", text: "Kasse: Den Tagesabschluss startest du oben mit einem Knopf und gehst ihn in drei Schritten durch – Zählen, Prüfen, Abschließen. Die Differenz siehst du erst nach dem Zählen. Auf dem Handy sind die Zahlungen als Liste lesbar.", href: "/kasse" },
      { tag: "neu", text: "Verordnungen: „Verordnung erfassen“ direkt in der Übersicht (mit Patientensuche). Jede Verordnung zeigt, wo sie steht: erfasst, in Behandlung (z. B. 2 von 6), abgeschlossen, abrechnungsreif, abgerechnet.", href: "/verordnungen" },
      { tag: "neu", text: "Warteliste auf einen Blick: Im Kalender siehst du jetzt, wer wartet, seit wann und welche Angebote gerade laufen – mit „Anrufen“ und „Erledigt“. Nach einer Absage sagt dir die Meldung gleich, ob jemand passt.", href: "/kalender/warteliste" },
      { tag: "verbessert", text: "Neuer Termin: Leistungen stehen mit vollem Namen da statt als Kürzel. Neue Rechnung: ein Suchfeld für die Patient:in, und jede Belegart sagt kurz, wofür sie ist." },
      { tag: "verbessert", text: "Online-Buchung für deine Patient:innen: größere Schrift, „Termin anfragen“ statt „buchen“, Festnetznummern sind erlaubt, und die Bestätigung nennt Wunschtag und Uhrzeit." },
      { tag: "neu", text: "Neue Praxen starten mit der Ansicht „Einfach“ und richten im Assistenten auch gleich die Öffnungszeiten ein. Deine bisherige Ansicht bleibt unverändert.", href: "/einstellungen/ansicht" },
      { tag: "verbessert", text: "Besser bedienbar: deutlichere Rahmen an Eingabefeldern, ein Sprunglink „Zum Inhalt“ für die Tastatur, Fehlermeldungen bleiben stehen, bis du sie schließt, und der aktive Bereich in der unteren Leiste ist klarer markiert." },
      { tag: "verbessert", text: "Einstellungen → Praxisdaten beginnt jetzt mit Name, Anschrift und Kontakt; die Angaben zur Kassenzulassung stehen eingeklappt am Ende. Im Menü heißt „News“ jetzt „Fachnews“.", href: "/einstellungen/praxis" },
    ],
  },
  {
    id: "2026-12-23-e",
    date: "2026-12-23",
    title: "Behandlungsdatum wählbar, Erinnerung nach dem Verschieben",
    items: [
      { tag: "neu", text: "In der Doku wählst du jetzt das Behandlungsdatum. Vorbelegt ist der Tag des Termins, sonst heute. So kannst du eine Behandlung bis zu 14 Tage nachtragen – Fristen der Verordnung, Preise, Zuzahlung und das Leistungsdatum der Rechnung richten sich nach diesem Tag. In der Akte steht dann „nachgetragen am …“. Die Listen-Doku im Pflegeheim-Modus hat kein Datumsfeld: Sie gilt immer für heute." },
      { tag: "verbessert", text: "War die Behandlung an einem anderen Tag als der Termin, bleibt die Doku trotzdem mit dem Termin verknüpft – so wird sie nicht versehentlich zweimal abgerechnet. Eine weitere Behandlung speicherst du mit „ohne Termin“. Bei einem zweiten Beleg für denselben Tag fragt PodoHero nach." },
      { tag: "neu", text: "Wurde zu viel Zuzahlung quittiert, zeigt PodoHero den überzahlten Betrag an der Verordnung an – zum Beispiel, wenn du nach dem Quittieren eine Behandlung aus dem alten Jahr nachträgst." },
      { tag: "verbessert", text: "Verschiebst du einen Termin auf einen anderen Tag, bekommt die Patient:in am Vortag eine neue Erinnerung mit der neuen Zeit." },
      { tag: "behoben", text: "Konnte eine Erinnerung nicht verschickt werden (z. B. kurze Störung beim Anbieter), versucht PodoHero es jetzt bis zu dreimal." },
      { tag: "behoben", text: "Die Rückholung zählt auch Behandlungen ohne Kalendertermin als letzten Besuch – niemand wird kurz nach einer Behandlung erinnert." },
      { tag: "verbessert", text: "Termine aus Doctolib oder dem Kalender-Abo sowie abgerechnete Termine und Termine mit Anzahlung lassen sich im Patientenportal nicht mehr absagen oder verschieben. Die Patient:in wird gebeten, in der Praxis anzurufen." },
      { tag: "verbessert", text: "Ist eine Zahlung für dein PodoHero-Abo offen, kannst du 14 Tage ab Beginn des Zahlungsverzugs normal weiterarbeiten. Danach ist deine Praxis nur noch lesbar, bis die Zahlung da ist. Dann verschickt PodoHero auch keine Erinnerungen an deine Patient:innen mehr.", href: "/einstellungen/abo" },
      { tag: "verbessert", text: "Der Doctolib-Import erkennt vorhandene Patient:innen jetzt auch am Namen mit Geburtsdatum und legt sie nicht doppelt an.", href: "/einstellungen/import" },
    ],
  },
  {
    id: "2026-12-23-d",
    date: "2026-12-23",
    title: "Praxis-Alltag: Folgetermin nach der Doku, eigene Textbausteine, Terminzettel, Aufgaben",
    items: [
      { tag: "neu", text: "Nach dem Speichern einer Behandlung schlägt PodoHero gleich den nächsten Termin vor. Das Datum kommt aus dem Wunsch-Intervall der Akte oder aus der Frequenz der Verordnung, sonst sind es 6 Wochen; Wochenenden und Feiertage werden übersprungen. Mit „Termin vergeben“ öffnest du die Terminanlage – Patient:in, Leistung und Datum sind schon eingetragen." },
      { tag: "neu", text: "Eigene Textbausteine für die Doku: Lege deine Formulierungen unter Einstellungen → Textbausteine an. In der Behandlungsdokumentation tippst du in ein Feld und fügst den Baustein über „Textbaustein einfügen“ ein. Anlegen und ändern können Inhaber:in und Podolog:in. PodoHero bringt keine fertigen medizinischen Texte mit.", href: "/einstellungen/textbausteine" },
      { tag: "neu", text: "Terminzettel zum Mitgeben: Am Termin und in der Akte (Kommende Termine) findest du „Terminzettel drucken“ und „Kalenderdatei (.ics)“. Darauf stehen nur Name, Datum, Uhrzeit und deine Praxis – keine Leistung." },
      { tag: "neu", text: "Aufgaben auf „Heute“: Aufgaben anlegen, mit Fälligkeit versehen und abhaken. Über „Aufgabe“ in der Akte bekommt die Aufgabe einen Link zur Akte. Bitte keine Gesundheitsangaben in den Titel schreiben.", href: "/heute#aufgaben" },
    ],
  },
  {
    id: "2026-12-23-b",
    date: "2026-12-23",
    title: "Zuzahlung ab 2027: 15 € je Verordnung",
    items: [
      { tag: "neu", text: "Ab 01.01.2027 beträgt die Zuzahlung je Verordnung 15 € statt 10 € (maßgeblich ist der erste Behandlungstag). PodoHero rechnet das automatisch." },
      { tag: "neu", text: "Beginnt eine Verordnung vom Dezember erst im Januar, siehst du in der Akte einen Hinweis: Die Schätzung rechnet noch mit 10 €, bei Beginn ab 01.01.2027 sind es 15 €." },
      { tag: "verbessert", text: "Die Zuzahlungsquittung nennt den Betrag, der für diese Verordnung gilt. Bereits ausgestellte Quittungen bleiben unverändert." },
    ],
  },
  {
    id: "2026-12-23",
    date: "2026-12-23",
    title: "Anamnese: IWGDF-Risikoklasse trägst du selbst ein",
    items: [
      { tag: "verbessert", text: "Die IWGDF-Risikoklasse trägst du jetzt selbst ein; die Kriterien der Leitlinie stehen zum Nachschlagen daneben. Einen Vorschlag der Software gibt es nicht mehr." },
      { tag: "verbessert", text: "Das Merkmal „Neuropathie“ in der Patientenakte wird nur noch gesetzt, wenn du es in der Anamnese ankreuzt – nicht mehr automatisch aus Monofilament- oder Stimmgabelwerten oder aus dem Online-Bogen. Bereits gespeicherte Merkmale und Klassen bleiben erhalten; ein in der Akte gesetztes Merkmal ist beim Aktualisieren der Anamnese vorangekreuzt." },
    ],
  },
  {
    id: "2026-11-13-z",
    date: "2026-11-13",
    title: "Kalender: Termine ziehen, Farben je Behandler:in, Sperrzeiten",
    items: [
      { tag: "neu", text: "Termine per Ziehen verschieben: In der vollständigen Ansicht einen Termin auf eine andere Zeit, einen anderen Tag oder (in der Tagesansicht) zu einer anderen Behandler:in ziehen; am unteren Rand ziehen ändert die Dauer. Auf iPad und Handy kurz gedrückt halten. Nach dem Verschieben kannst du es mit „Rückgängig“ zurücknehmen.", href: "/kalender" },
      { tag: "neu", text: "Jede Behandler:in hat eine eigene Farbe im Kalender. Festlegen unter Einstellungen → Team, die eigene Farbe auch unter Einstellungen → Ansicht.", href: "/einstellungen/team" },
      { tag: "neu", text: "Sperrzeiten für Pausen, Schulungen, früheren Feierabend, Wartung oder Reinigung – einmalig oder wiederkehrend, für eine Person oder die ganze Praxis. Online-Buchung, Patientenportal und KI-Telefon bieten in dieser Zeit keine Termine an.", href: "/kalender/sperrzeit/neu" },
      { tag: "behoben", text: "Terminserien behalten bei der Umstellung auf Sommer- oder Winterzeit ihre gewohnte Uhrzeit." },
    ],
  },
  {
    id: "2026-11-13-y",
    date: "2026-11-13",
    title: "Eine Quittung statt zwei, Belege im A4-Format",
    items: [
      { tag: "verbessert", text: "Am Termin und in der Doku gibt es nur noch „Rechnung erstellen“ und „Quittung“. Bezahlte Quittungen kannst du später in die Sammelrechnung übernehmen." },
      { tag: "verbessert", text: "Eine Anzahlung ist jetzt eine Vorauszahlung für einen künftigen Termin. In der Sammelrechnung wird sie erst angerechnet, wenn der Termin stattgefunden hat." },
      { tag: "neu", text: "„Anzahlung ohne Termin“ (z. B. für eine Nagelspange) direkt aus der Rechnungsliste oder der Patientenakte.", href: "/rechnungen/anzahlung" },
      { tag: "verbessert", text: "Rechnungen und Mahnungen im A4-Format: lange Belege laufen sauber über mehrere Seiten mit „Seite X von Y“, Folgeseiten tragen oben die Belegnummer. Entwürfe sind beim Drucken als Entwurf gekennzeichnet." },
    ],
  },
  {
    id: "2026-11-13-x",
    date: "2026-11-13",
    title: "Öffnungszeiten je Wochentag und neue Auswertungen",
    audience: "owner",
    items: [
      { tag: "neu", text: "Öffnungszeiten je Wochentag mit einem oder mehreren Zeitfenstern, z. B. mit Mittagspause. Sie gelten für Online-Buchung, KI-Telefon, deine Praxis-Website und für Teammitglieder ohne eigene Arbeitszeiten.", href: "/einstellungen/oeffnungszeiten" },
      { tag: "neu", text: "Auswertung mit neuen Reitern zu Terminen sowie Leistungen & Produkten: welche Termine schnell ausgebucht sind, stärkste und schwächste Tage, meistverkaufte Produkte und gefragteste Leistungen.", href: "/auswertung/termine" },
      { tag: "verbessert", text: "Die Tabellen in der Auswertung passen jetzt vollständig in ihre Karten – kein seitliches Scrollen mehr.", href: "/auswertung" },
    ],
  },
  {
    id: "2026-11-13-w",
    date: "2026-11-13",
    title: "Patientensuche mit Vorschlägen, übersichtlichere Bedienung",
    items: [
      { tag: "neu", text: "Patientensuche oben rechts: Schon nach wenigen Buchstaben erscheinen passende Patient:innen zum Antippen. Bei einem Tippfehler fragt PodoHero „Meintest du …?“." },
      { tag: "verbessert", text: "Der Knopf zum Einklappen der Navigation bleibt beim Scrollen sichtbar." },
      { tag: "verbessert", text: "In Terminlisten stehen die Knöpfe immer an derselben Stelle – so findest du sie schneller." },
      { tag: "neu", text: "Detailseiten haben oben einen Zurück-Link. Er führt dorthin, wo du herkamst – etwa zu „Heute“, zur Doku oder zu deiner gefilterten Liste." },
    ],
  },
  {
    id: "2026-11-13-v",
    date: "2026-11-13",
    title: "Vertrieb: Aktionscodes, Pipeline und Kampagnen",
    audience: "platform",
    items: [
      { tag: "neu", text: "Aktionscodes anlegen (z. B. 90 Tage kostenlos testen) mit Höchstzahl, Ablaufdatum und optionalem Tarif; Einlösung bei der Registrierung oder auf der Abo-Seite, Aktionsseite /aktion/<Code>.", href: "/admin/vertrieb/aktionscodes" },
      { tag: "neu", text: "Vertrieb neu: Pipeline mit Kennzahlen, Board-Ansicht, Filter, Kampagnen und Verlauf je Kontakt. Mails gehen nur an Kontakte mit einzeln dokumentierter Einwilligung und erst, wenn der Versanddienstleister bestätigt ist.", href: "/admin/vertrieb" },
    ],
  },
  {
    id: "2026-11-13-u",
    date: "2026-11-13",
    title: "Aktionscode einlösen",
    audience: "owner",
    items: [
      { tag: "neu", text: "Hast du einen Aktionscode erhalten, löse ihn unter Abo & Tarif ein – die Testphase verlängert sich entsprechend. Je Praxis ist ein Code möglich, nicht bei laufendem Abo.", href: "/einstellungen/abo" },
    ],
  },
  {
    id: "2026-11-13-t",
    date: "2026-11-13",
    title: "Leistungsdatum, aufgeräumte Formulare und neue Einstellungen",
    items: [
      { tag: "verbessert", text: "Belege nennen das richtige Leistungsdatum bzw. den Leistungszeitraum – aus Terminen, Behandlungen und übernommenen Quittungen. Es wird beim Ausstellen fest gespeichert und ändert sich später nicht mehr. Sammelrechnungen ohne Termine können einen Zeitraum „von – bis“ angeben.", href: "/rechnungen/neu" },
      { tag: "verbessert", text: "Rechnungen für Termine in der Zukunft sind nicht mehr möglich (dafür gibt es die Anzahlung). Beim Ausfallhonorar muss das Datum des versäumten Termins angegeben werden." },
      { tag: "verbessert", text: "Alle Formularfelder sind einheitlich ausgerichtet; lange Beschriftungen werden nicht mehr abgeschnitten." },
      { tag: "neu", text: "Einstellungen mit neuer Navigation: am großen Bildschirm links nach Gruppen sortiert, auf iPad und Handy als Auswahlliste. Es erscheinen nur Bereiche, die du auch öffnen darfst.", href: "/einstellungen" },
    ],
  },
  {
    id: "2026-11-13-s",
    date: "2026-11-13",
    title: "Quittungen in die Sammelrechnung, Schutz vor Doppelabrechnung",
    items: [
      { tag: "neu", text: "Bezahlte Quittungen (Q) können jetzt – wie Anzahlungen (AZ) – in die Sammelrechnung des Jahres übernommen werden. Die Sammelrechnung listet jede Quittung mit Nummer auf, rechnet die bezahlten Beträge an und weist die verbleibende USt. je Steuersatz aus.", href: "/rechnungen/neu" },
      { tag: "neu", text: "Eine Behandlung oder ein Termin kann nicht mehr doppelt abgerechnet werden: PodoHero zeigt den vorhandenen Beleg mit Link („bereits mit Quittung Q… abgerechnet“). Bei gleicher Leistung am selben Tag ohne Terminbezug gibt es einen Hinweis, den du bewusst bestätigen kannst." },
      { tag: "verbessert", text: "Gibt es zu einem Termin eine offene Anzahlung, weist PodoHero beim Abrechnen darauf hin und schlägt sie zur Anrechnung vor." },
    ],
  },
  {
    id: "2026-11-13-r",
    date: "2026-11-13",
    title: "Produkte und kleine Warenwirtschaft",
    items: [
      { tag: "neu", text: "Neuer Bereich Produkte (z. B. Salben): in der Rechnung auswählbar. In der Behandlung angewendete Produkte werden einer Behandlung zugeordnet und ohne USt. berechnet, Verkauf ohne Behandlung mit regulärem Satz. Bitte die steuerliche Einordnung mit deiner Steuerberatung abstimmen.", href: "/produkte" },
      { tag: "neu", text: "Kleine Warenwirtschaft: Bestand, Wareneingang, Inventur, Nachbestellliste und Lieferanten. Verkäufe buchen den Bestand automatisch ab; beim Storno wählst du je Produkt, ob es zurück ins Lager geht.", href: "/produkte/bestand" },
      { tag: "verbessert", text: "Leistungen wahlweise als Kacheln, Liste oder kompakt anzeigen; nicht mehr benötigte Leistungen archivieren und bei Bedarf wiederherstellen.", href: "/einstellungen/leistungen" },
    ],
  },
  {
    id: "2026-11-13-q",
    date: "2026-11-13",
    title: "Vertrieb: nächtliche Praxissuche",
    audience: "platform",
    items: [
      { tag: "neu", text: "Optional jede Nacht: Suche nach Podologie-Praxen im wachsenden Umkreis (öffentliche Kartendaten, robots.txt beachtet). Übernommen werden nur Praxisname und öffentliche Geschäfts-E-Mail – keine Ansprechpersonen. Standardmäßig aus.", href: "/admin/vertrieb/einstellungen" },
    ],
  },
  {
    id: "2026-11-13-p",
    date: "2026-11-13",
    title: "Kalender: Anzeige nach Wunsch",
    items: [
      { tag: "neu", text: "Im Kalender unter „Anzeige“ ein- und ausschalten: Feiertage, Schulferien (alle Bundesländer), Abwesenheiten, abgesagte Termine, Wochenende, Arbeitszeiten, Kalenderwoche und Zeitachse. Deine Einstellung wird gemerkt.", href: "/kalender" },
      { tag: "verbessert", text: "Ausgeblendete Wochenend-Termine werden mit Hinweis angezeigt, damit nichts übersehen wird. Sonntag erscheint automatisch, wenn dort Termine liegen." },
    ],
  },
  {
    id: "2026-11-13-o",
    date: "2026-11-13",
    title: "Mahnwesen",
    items: [
      { tag: "neu", text: "Offene Rechnungen im Blick: Zahlungserinnerung, 1. und 2. Mahnung als PDF oder per E-Mail. Die nächste Stufe ist erst möglich, wenn die vorige verschickt und ihre Frist abgelaufen ist. Mahngebühren sind standardmäßig 0 €.", href: "/rechnungen/mahnungen" },
      { tag: "neu", text: "Texte, Fristen und Gebühren der Mahnstufen lassen sich unter Einstellungen → Praxis anpassen.", href: "/einstellungen/praxis" },
    ],
  },
  {
    id: "2026-11-13-n",
    date: "2026-11-13",
    title: "Empfang belegt keinen bezahlten Platz mehr",
    audience: "owner",
    items: [
      { tag: "verbessert", text: "Personen mit der Rolle Empfang sind in jedem Tarif kostenlos. Einen Platz belegen nur Behandlungsrollen (Inhaber:in, Podolog:innen, Azubis). Empfang kann nicht als Behandler:in eingetragen werden.", href: "/einstellungen/team" },
      { tag: "verbessert", text: "Preise werden zusätzlich brutto (inkl. 19 % USt.) angezeigt.", href: "/einstellungen/abo" },
    ],
  },
  {
    id: "2026-11-13-m",
    date: "2026-11-13",
    title: "Patient:in als verstorben markieren",
    items: [
      { tag: "neu", text: "In der Akte: „Als verstorben markieren“ (Sterbedatum optional). Danach keine Erinnerungen, Rückholung, Warteliste, Portal- oder Anamnese-Links und keine neuen Termine mehr; künftige Termine werden nach Bestätigung abgesagt. Akte und Rechnungen bleiben erhalten. Bei Fehleingabe zurücknehmbar." },
      { tag: "verbessert", text: "Im Rechnungsformular passen die Texte unten jetzt zur gewählten Belegart (Quittung, Sammelrechnung, Ausfallhonorar)." },
    ],
  },
  {
    id: "2026-11-13-l",
    date: "2026-11-13",
    title: "Kalender: vollständige Ansicht und freie Termine finden",
    items: [
      { tag: "neu", text: "Im Kalender kannst du zwischen „Einfach“ (Terminliste wie bisher) und „Vollständig“ wählen: Tag, Woche und Monat mit Zeitachse wie in Outlook, in der Tagesansicht eine Spalte je Behandler:in. Deine Wahl wird gemerkt.", href: "/kalender" },
      { tag: "neu", text: "Freie Zeit im Kalender anklicken (oder einen Tag in der Monatsansicht) – das Formular „Neuer Termin“ ist mit Datum, Uhrzeit und Behandler:in vorausgefüllt.", href: "/kalender" },
      { tag: "neu", text: "„Freien Termin finden“: ab sofort, morgen oder in 1, 2, 4 oder 6 Wochen die nächsten freien Zeiten anzeigen – passend zu Leistung/Dauer und Behandler:in (oder egal wer). Termine, Abwesenheiten und Arbeitszeiten werden berücksichtigt.", href: "/kalender" },
      { tag: "verbessert", text: "Belegte Zeiten und Abwesenheiten sind als „nicht verfügbar“ markiert. Beim Eintragen und Verschieben warnt PodoHero sofort, wenn die Behandler:in schon einen Termin hat (mit Uhrzeit) oder abwesend ist – gespeichert wird dann nur nach ausdrücklicher Bestätigung." },
    ],
  },
  {
    id: "2026-11-13-k",
    date: "2026-11-13",
    title: "Ansicht: Einfach, Kompakt oder Komplex",
    items: [
      { tag: "neu", text: "Unter Einstellungen → Ansicht (oder direkt unten links in der Navigation) wählst du, wie viel du siehst: „Einfach“ zeigt nur Heute, Kalender, Patienten, Behandlung, Rechnungen und Kasse, „Kompakt“ zusätzlich Posteingang, Verordnungen, Touren, Gutscheine und Auswertung, „Komplex“ alles wie bisher. Die Einstellung gilt nur für dein Konto.", href: "/einstellungen/ansicht" },
      { tag: "neu", text: "Ausgeblendete Bereiche bleiben erreichbar: unten in der Navigation unter „Mehr“ oder über „Alle Bereiche“ – auf dem Handy über „Mehr“ in der unteren Leiste.", href: "/bereiche" },
      { tag: "verbessert", text: "Die Startseite „Heute“ passt sich an: „Einfach“ zeigt die heutigen Termine, einen Schnellzugriff und offene Aufgaben, „Kompakt“ verzichtet auf die Karte „Schnittstellen“." },
    ],
  },
  {
    id: "2026-11-13-j",
    date: "2026-11-13",
    title: "iPad an Patient:in übergeben – gesperrt bis zur PIN",
    items: [
      { tag: "neu", text: "In der Akte unter „Anamnese“: „An Patient:in übergeben“. Das Gerät zeigt dann nur noch den Anamnesebogen mit den Datenschutz-Einwilligungen – Zurück-Taste oder andere Adressen führen zur Sperrseite. Zurück in die Praxisdaten nur mit deiner PIN oder deinem Passwort; nach 5 Fehlversuchen oder 30 Minuten ist eine neue Anmeldung nötig." },
      { tag: "neu", text: "PIN einrichten unter Einstellungen → Sicherheit (4–8 Ziffern).", href: "/einstellungen/sicherheit" },
    ],
  },
  {
    id: "2026-11-13-g",
    date: "2026-11-13",
    title: "Neuer Tarif „Kostenlos“: bis 20 Patient:innen",
    audience: "owner",
    items: [
      { tag: "neu", text: "Ohne Zeitlimit kostenlos für kleine Praxen: bis zu 20 Patient:innen, 1 Person, mit Terminen, Doku, Rechnungen und Kasse. Unter Einstellungen → Abo & Tarif „Kostenlos weiter nutzen“ – auch nach Ende der Testphase. Archivierte Patient:innen zählen mit; weitere Teammitglieder werden beim Wechsel deaktiviert.", href: "/einstellungen/abo" },
    ],
  },
  {
    id: "2026-11-13-f",
    date: "2026-11-13",
    title: "Sammelrechnung: Quittungen der Patient:in auswählen",
    items: [
      { tag: "neu", text: "Bei „Sammelrechnung“ erscheinen nach der Wahl der Patient:in direkt alle offenen Quittungen (für die Sammelrechnung) zum Anhaken. Gewählte Quittungen kommen mit ihrer Behandlung als Position auf die Sammelrechnung, der bereits bezahlte Betrag wird angerechnet – „Alle wählen“ oder einzeln abwählen.", href: "/rechnungen/neu" },
      { tag: "verbessert", text: "Hinweis bei normalen Quittungen: Sie sind bereits fertige, bezahlte Belege und werden nicht noch einmal in die Sammelrechnung übernommen." },
    ],
  },
  {
    id: "2026-11-13-e",
    date: "2026-11-13",
    title: "USt-Wächter einmal bestätigen statt bei jeder Rechnung",
    audience: "owner",
    items: [
      { tag: "neu", text: "Unter Einstellungen → Praxisdaten → Belege kannst du einmalig bestätigen, dass deine 0-%-Leistungen Heilbehandlungen mit therapeutischem Ziel sind. Dann ist der Haken auf neuen Rechnungen schon gesetzt. Bei kosmetischen Leistungen auf der Rechnung 19 % wählen – die Bestätigung wird weiterhin je Rechnung gespeichert.", href: "/einstellungen/praxis" },
    ],
  },
  {
    id: "2026-11-13-d",
    date: "2026-11-13",
    title: "Patient:innen statt Kund:innen",
    audience: "all",
    items: [
      { tag: "verbessert", text: "PodoHero spricht jetzt überall von Patient:innen statt Kund:innen – in Menü, Patientenakte, Patientenportal, Suche und Hinweisen. Links und Lesezeichen funktionieren weiter wie bisher.", href: "/kunden" },
    ],
  },
  {
    id: "2026-11-13-c",
    date: "2026-11-13",
    title: "Zahlungsziel nach deiner Gewohnheit",
    audience: "owner",
    items: [
      { tag: "neu", text: "Standard-Zahlungsziel: Unter Einstellungen → Praxisdaten → Belege legst du fest, wie viele Tage neue Rechnungen Zeit haben – oder 0 für „Zahlbar sofort“. Auf jeder Rechnung lässt es sich weiter ändern.", href: "/einstellungen/praxis" },
      { tag: "verbessert", text: "Termin-QR auf der Rechnung ohne langen Link darunter – der QR-Code reicht." },
    ],
  },
  {
    id: "2026-11-13-b",
    date: "2026-11-13",
    title: "Dein Logo auf Rechnungen, QR-Code zum Bezahlen und Anamnese am iPad",
    items: [
      { tag: "neu", text: "Logos im Profil: Lade dein vollständiges Logo und dein Zeichen hoch. Das Logo steht oben auf jeder Rechnung und in deinen E-Mails, das Zeichen dezent auf Anamnesebögen, Ausdrucken und Quittungen.", href: "/einstellungen/praxis" },
      { tag: "neu", text: "QR-Code zum Bezahlen: Auf offenen Rechnungen steht ein GiroCode. Deine Patient:innen scannen ihn mit der Banking-App – Betrag, IBAN und Rechnungsnummer sind schon ausgefüllt. Bar bezahlte Quittungen bekommen keinen." },
      { tag: "neu", text: "Nächsten Termin buchen: Auf Wunsch zeigt jede Rechnung einen QR-Code zu deiner Online-Buchung – PodoHero, Doctolib oder ein eigener Link.", href: "/einstellungen/praxis" },
      { tag: "verbessert", text: "Neues Rechnungsdesign: Logo oben, Kasten mit Rechnungsnummer und Terminvereinbarung (auch WhatsApp), „Rechnung zur Behandlung am …“, Zahlungshinweis passend zur Zahlart und eine Fußzeile mit Bankverbindung, Steuernummer und Berufsbezeichnung." },
      { tag: "neu", text: "Anamnesebogen am iPad: Datum, Name und Patientennummer sind schon ausgefüllt – direkt aus der Patientenakte oder über „Anamnese“ beim heutigen Termin. Große Felder zum Antippen, dazu eine Druckfassung mit gleichem Kopf.", href: "/heute" },
    ],
  },
  {
    id: "2026-11-13",
    date: "2026-11-13",
    title: "Rechnungen schneller schreiben",
    items: [
      { tag: "neu", text: "Kürzel-Eingabe: In jeder Rechnungsposition einfach das Kürzel der Leistung tippen (z. B. „PK“) – Leistung und Preis stehen sofort drin. Mit Enter geht es direkt zur nächsten Position. Das Auswahlmenü daneben bleibt wie gewohnt.", href: "/rechnungen/neu" },
    ],
  },
  {
    id: "2026-11-09-h",
    date: "2026-11-09",
    title: "Termine verschieben, Rechnung und Quittung direkt aus dem Termin",
    items: [
      { tag: "neu", text: "Termin verschieben: Uhrzeit im Kalender antippen, neues Datum und neue Uhrzeit wählen – fertig. Termine aus Doctolib oder dem Kalender-Abo änderst du weiter dort, sie kommen automatisch zurück.", href: "/kalender" },
      { tag: "neu", text: "Rechnung direkt aus dem Termin oder der Behandlung: Die Leistungen sind schon eingetragen, weitere Positionen ergänzt du vor dem Ausstellen.", href: "/kalender" },
      { tag: "neu", text: "Quittung für die Sammelrechnung: Zahlt jemand gleich bar oder mit Karte, bekommt er sofort eine Quittung. Der Betrag wird auf der Sammelrechnung zum Jahresende automatisch abgezogen." },
      { tag: "neu", text: "Erinnerung zum Jahresende: Ab Dezember zeigt „Heute“, wer noch eine Sammelrechnung braucht – mit einem Klick ist sie vorbereitet.", href: "/rechnungen/sammelrechnungen" },
    ],
  },
  {
    id: "2026-11-09-g",
    date: "2026-11-09",
    title: "Touren & Fahrtenbuch",
    items: [
      { tag: "neu", text: "Hausbesuche als Tour planen: PodoHero schlägt eine sinnvolle Reihenfolge vor und zeigt die Strecke – ab Praxis, Zuhause oder vom letzten Patienten.", href: "/touren" },
      { tag: "neu", text: "„Ich fahre los“: Ein Tipp genügt, die Kilometer werden automatisch ins Fahrtenbuch eingetragen – praktisch für die Steuer und fürs Wegegeld.", href: "/touren" },
      { tag: "neu", text: "Startorte, Fahrzeug und km-Satz legst du unter Einstellungen → Fahrten & Startorte fest." },
    ],
  },
  {
    id: "2026-11-09-f",
    date: "2026-11-09",
    title: "Doctolib-Termine im Kalender",
    items: [
      { tag: "neu", text: "Kalender-Abo: Termine aus Doctolib erscheinen automatisch in deinem PodoHero-Kalender – über deinen Google-Kalender, ohne doppeltes Eintragen.", href: "/einstellungen/kalender-abo" },
    ],
  },
  {
    id: "2026-11-09-e",
    date: "2026-11-09",
    title: "Nur Privat & Selbstzahler",
    audience: "owner",
    items: [
      { tag: "neu", text: "Neuer Modus „nur Privat & Selbstzahler“: Behandelst du keine Kassenpatient:innen, blendet PodoHero Verordnungen und Kassenabrechnung einfach aus – alles wird übersichtlicher.", href: "/einstellungen/praxis" },
    ],
  },
  {
    id: "2026-11-09-d",
    date: "2026-11-09",
    title: "Schneller eintippen, gezieltere News",
    items: [
      { tag: "neu", text: "Adressen vervollständigen sich beim Tippen: Straße eingeben, Vorschlag antippen – Postleitzahl und Ort stehen sofort richtig da.", href: "/kunden/neu" },
      { tag: "verbessert", text: "Die News zeigen jetzt nur noch Meldungen, die für Podologie und Fußpflege wirklich wichtig sind – ohne allgemeine Gesundheitsthemen.", href: "/news" },
    ],
  },
  {
    id: "2026-11-09-c",
    date: "2026-11-09",
    title: "Für Betreiber: Plattform-Konsole",
    audience: "platform",
    items: [
      { tag: "neu", text: "Die Plattform-Konsole zeigt, wie PodoHero genutzt wird – Praxen, Anmeldungen und Aktivität auf einen Blick, ohne Einsicht in Patientendaten.", href: "/admin" },
      { tag: "neu", text: "Eine Demo-Praxis mit Beispieldaten lässt sich mit einem Klick anlegen und zurücksetzen – ideal für Vorführungen. Zwischen Praxis und Plattform wechselst du oben im Menü.", href: "/admin" },
      { tag: "verbessert", text: "Testphase: Praxen können während des Tests jetzt bis zu 10 Plätze für ihr Team bekommen.", href: "/admin" },
    ],
  },
  {
    id: "2026-11-09-b",
    date: "2026-11-09",
    title: "Neu für Inhaber:innen",
    audience: "owner",
    items: [
      { tag: "neu", text: "Eigene Praxis-Website als Zusatzmodul: Öffnungszeiten, Leistungen und Kontakt – fertig gestaltet und direkt mit deiner Online-Buchung verbunden.", href: "/einstellungen/website" },
      { tag: "verbessert", text: "Die Einstellungen sind jetzt in übersichtliche Gruppen sortiert – du findest schneller, was du suchst.", href: "/einstellungen" },
      { tag: "neu", text: "Patient:innen löschen oder anonymisieren: Wünscht jemand die Löschung seiner Daten, erledigst du das direkt in der Patientenakte unter „Bearbeiten“ – gesetzliche Aufbewahrungsfristen werden dabei beachtet.", href: "/kunden" },
    ],
  },
  {
    id: "2026-11-09",
    date: "2026-11-09",
    title: "Aus PodoCRM wird PodoHero",
    items: [
      { tag: "neu", text: "Neuer Name, neues Logo: Deine Praxissoftware heißt jetzt PodoHero. Alles andere bleibt, wie du es kennst." },
      { tag: "neu", text: "Neue Startseite: Auf unserer Website sehen Interessierte jetzt auf einen Blick, was PodoHero alles kann." },
      { tag: "neu", text: "Zwei-Faktor-Anmeldung: Einfach den QR-Code mit einer Authenticator-App scannen – dein Konto ist damit deutlich besser geschützt. Für Inhaber:innen ist sie Pflicht.", href: "/einstellungen/sicherheit" },
      { tag: "neu", text: "„Passwort vergessen“: Du kannst dein Passwort jetzt selbst per E-Mail zurücksetzen – ohne beim Support anzurufen." },
      { tag: "verbessert", text: "Online-Buchung: Patient:innen sehen nur noch Termine, die zu deinen Arbeitszeiten passen – Urlaub und freie Tage werden automatisch berücksichtigt." },
      { tag: "neu", text: "Kasse mit Tagesabschluss: Am Ende des Tages zählst du die Kasse und schließt mit einem Klick ab – der Abschlussbericht ist sofort fertig.", href: "/kasse" },
    ],
  },
];

// Kommende Einträge (beim Merge der jeweiligen Funktion freischalten)
// Zum Freischalten: Eintrag OBEN in CHANGELOG einfügen, id/Datum auf den Tag des Merges setzen.
//
