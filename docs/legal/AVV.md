# Vertrag zur Auftragsverarbeitung (AVV) nach Art. 28 DSGVO

> **Entwurf – vor Verwendung anwaltlich prüfen lassen.** Diese Vorlage ist keine Rechtsberatung.
>
> Version 0.5 · Stand 15.11.2026

zwischen der Praxis des Kunden (nachfolgend **„Verantwortlicher“**)

und Pitt Petruschke, Einzelunternehmer, handelnd unter „PodoHero“, Veltener Straße 33, 16540 Hohen Neuendorf, Deutschland, E-Mail: [cryptohopper1904@gmail.com](mailto:cryptohopper1904@gmail.com) (nachfolgend **„Auftragsverarbeiter“**).

## § 1 Gegenstand und Dauer

1. Der Auftragsverarbeiter betreibt für den Verantwortlichen die Praxissoftware „PodoHero“ als Software-as-a-Service. Dabei verarbeitet er personenbezogene Daten ausschließlich im Auftrag und nach Weisung des Verantwortlichen.
2. Die Dauer dieses Vertrags entspricht der Laufzeit des Hauptvertrags (Nutzungsvertrag nach den [AGB](/agb)). Die Pflichten nach § 10 (Löschung/Rückgabe) gelten über das Vertragsende hinaus.

## § 2 Art, Zweck und Umfang der Verarbeitung

| | |
|---|---|
| **Art der Verarbeitung** | Erheben durch Übernahme (Import) aus Exportdateien anderer Praxissoftware auf Veranlassung des Verantwortlichen, Speichern, Organisieren, Abfragen, Übermitteln (nur auf Veranlassung des Verantwortlichen), Löschen |
| **Zweck** | Praxisverwaltung: Patientenakte, Termine, Behandlungsdokumentation, Abrechnung, Kommunikation, Auswertungen |
| **Kategorien betroffener Personen** | Patientinnen und Patienten, Angehörige/Betreuer, Rechnungsempfänger, Mitarbeitende des Verantwortlichen, verordnende Ärztinnen und Ärzte (Name, LANR, BSNR) |
| **Kategorien von Daten** | Stamm- und Kontaktdaten, Termin- und Abrechnungsdaten, **Gesundheitsdaten nach Art. 9 DSGVO** (Anamnese, Befunde, Behandlungsdokumentation, Fotos), Versicherungsdaten, Kommunikationsinhalte, Protokolldaten |
| **Ort der Verarbeitung** | PodoHero-Cloud: Rechenzentrum bei Hetzner in Deutschland (Hetzner Online GmbH); eine Verarbeitung außerhalb der EU/des EWR findet nur nach § 7 statt. Vom Verantwortlichen aktivierte Schnittstellen (z. B. Messenger, Telefonagent) siehe Unterauftragnehmer-Liste |

## § 3 Weisungen

1. Der Auftragsverarbeiter verarbeitet die Daten nur auf **dokumentierte Weisung** des Verantwortlichen, auch in Bezug auf Übermittlungen in Drittländer, sofern er nicht gesetzlich zu einer anderen Verarbeitung verpflichtet ist (Art. 28 Abs. 3 lit. a DSGVO). In diesem Fall teilt er dem Verantwortlichen die rechtlichen Anforderungen vor der Verarbeitung mit, sofern das Recht dies nicht verbietet.
2. Weisungen erteilt der Verantwortliche grundsätzlich durch die Nutzung und Konfiguration der Software (z. B. Aktivieren einer Schnittstelle, Datenexport, Löschantrag) sowie in Textform an [cryptohopper1904@gmail.com](mailto:cryptohopper1904@gmail.com).
3. Hält der Auftragsverarbeiter eine Weisung für rechtswidrig, informiert er den Verantwortlichen unverzüglich (Art. 28 Abs. 3 UAbs. 2 DSGVO) und darf die Ausführung bis zur Bestätigung aussetzen.
4. Als Standardweisung gilt: Online-Terminanfragen, die nicht zu einem Termin oder einer Behandlung geführt haben, löscht der Auftragsverarbeiter 6 Monate nach Eingang automatisch einschließlich der zugehörigen Posteingangsnachrichten (auch Antworten an die anfragende Person, solange sie keiner Patientenakte zugeordnet sind). Nicht zu einem Termin oder einer Behandlung geführt hat eine Anfrage, deren Terminvormerkung der Verantwortliche keiner Patientenakte zugeordnet und weder bestätigt noch als erledigt oder nicht wahrgenommen erfasst hat und auf die sich keine Behandlungsdokumentation oder Rechnung bezieht. Der Verantwortliche kann eine abweichende Weisung in Textform erteilen.

## § 4 Vertraulichkeit und Berufsgeheimnis (§ 203 StGB)

1. Der Auftragsverarbeiter gewährleistet, dass alle zur Verarbeitung befugten Personen zur **Vertraulichkeit** verpflichtet sind (Art. 28 Abs. 3 lit. b DSGVO).
2. Dem Auftragsverarbeiter ist bekannt, dass der Verantwortliche als Angehöriger eines Heilberufs mit staatlich geregelter Ausbildung der **beruflichen Schweigepflicht nach § 203 StGB** unterliegt. Der Auftragsverarbeiter ist **sonstige mitwirkende Person im Sinne des § 203 Abs. 3 Satz 2 StGB**. Er verpflichtet sich zur Geheimhaltung und verpflichtet seine Mitarbeitenden sowie Unterauftragnehmer, die Kenntnis von fremden Geheimnissen erlangen können, in Textform zur Geheimhaltung unter Belehrung über die strafrechtlichen Folgen einer Pflichtverletzung (§ 203 Abs. 4 Satz 2 Nr. 1 StGB).
3. Der Auftragsverarbeiter verschafft sich nur insoweit Kenntnis von fremden Geheimnissen, wie dies zur Erfüllung des Auftrags erforderlich ist. Zugriffe des Betreibers auf Praxisdaten erfolgen **nur mit zeitlich begrenzter Freigabe des Verantwortlichen** (Support-Freigabe) und werden im Zugriffsprotokoll der Praxis vermerkt.

## § 5 Technische und organisatorische Maßnahmen

1. Der Auftragsverarbeiter trifft die Maßnahmen nach **Art. 32 DSGVO**, die in der Anlage **[Technische und organisatorische Maßnahmen (TOM)](/tom)** beschrieben sind. Die Anlage ist Bestandteil dieses Vertrags.
2. Wesentliche Maßnahmen sind u. a.: Verschlüsselung der Übertragung (TLS) und der gespeicherten Fotos/Dokumente (AES-256-GCM, eigener Schlüssel je Praxis), Mandantentrennung in der Anwendung und per Row-Level-Security der Datenbank, Rollen- und Rechtekonzept, Zwei-Faktor-Anmeldung, unveränderbares Zugriffsprotokoll, verschlüsselte Datensicherungen.
3. Die Maßnahmen dürfen an den technischen Fortschritt angepasst werden, sofern das Schutzniveau nicht unterschritten wird. Wesentliche Änderungen werden dokumentiert und dem Verantwortlichen mitgeteilt.

## § 6 Unterauftragsverhältnisse

1. Der Verantwortliche erteilt die **allgemeine Genehmigung** zum Einsatz der in der [Liste der Unterauftragnehmer](/unterauftragnehmer) genannten Unterauftragnehmer.
2. Der Auftragsverarbeiter informiert den Verantwortlichen mindestens **vier Wochen** vor jeder beabsichtigten Hinzuziehung oder Ersetzung eines Unterauftragnehmers in Textform. Der Verantwortliche kann aus wichtigem datenschutzrechtlichem Grund widersprechen; im Fall eines Widerspruchs kann jede Partei den Vertrag außerordentlich kündigen.
3. Der Auftragsverarbeiter legt Unterauftragnehmern vertraglich dieselben Datenschutzpflichten auf, die in diesem Vertrag festgelegt sind, einschließlich der Verschwiegenheit nach § 203 StGB (Art. 28 Abs. 4 DSGVO).
4. Dienste, die der Verantwortliche selbst beauftragt und in der Software verbindet (z. B. Buchhaltung, Kartenzahlung, Nachrichtendienste, KI-Anbieter mit eigenem Vertrag), sind keine Unterauftragnehmer des Auftragsverarbeiters. Der Verantwortliche schließt mit diesen eigene Verträge.

## § 7 Drittlandübermittlung

1. Eine Verarbeitung in Drittländern außerhalb der EU/des EWR durch den Auftragsverarbeiter oder seine Unterauftragnehmer erfolgt nur, wenn die Voraussetzungen der Art. 44 ff. DSGVO erfüllt sind und der Verantwortliche zugestimmt hat. Der Auftragsverarbeiter und seine Unterauftragnehmer übermitteln keine Gesundheitsdaten in Drittländer.
2. Davon abzugrenzen sind Dienste, die der Verantwortliche selbst beauftragt und in der Software verbindet (§ 6 Nr. 4), insbesondere ein KI-Dienst für Antwortvorschläge im Posteingang (ausgenommen KIM-Nachrichten, die nicht an den Dienst übermittelt werden). Solche Dienste verarbeiten auf Grundlage eines eigenen Vertrags zwischen dem Verantwortlichen und dem Anbieter; die Wahl des Anbieters, den Ort der Verarbeitung und die Garantien nach Art. 44 ff. DSGVO (z. B. Angemessenheitsbeschluss oder Standardvertragsklauseln) verantwortet der Verantwortliche. Die Funktion ist standardmäßig ausgeschaltet; der Verantwortliche schaltet sie selbst ein und bestätigt dabei Vertrag und Geheimhaltungsverpflichtung des Anbieters (§ 203 Abs. 3 und 4 StGB). Der Auftragsverarbeiter leitet Nachrichteninhalte nur nach Entfernung der bekannten Namen sowie der Telefonnummern und E-Mail-Adressen an diesen Dienst weiter. Die Übermittlung an diesen Dienst nimmt der Auftragsverarbeiter ausschließlich auf dokumentierte Weisung des Verantwortlichen vor (Art. 28 Abs. 3 Satz 2 lit. a DSGVO), die durch das Einschalten der Funktion und die Anforderung je Nachricht erteilt wird; Nr. 1 Satz 2 gilt insoweit nicht. Die Prüfung der Garantien nach Art. 44 ff. DSGVO obliegt dem Verantwortlichen.

## § 8 Unterstützung des Verantwortlichen

1. Der Auftragsverarbeiter unterstützt den Verantwortlichen mit geeigneten Maßnahmen bei der Erfüllung der **Betroffenenrechte** (Art. 12–22 DSGVO). Die Software stellt hierzu u. a. eine Auskunft je Patient (maschinenlesbar), eine Archivierung (Sperre) und eine Löschfunktion je Patient bereit: vollständige Löschung, wenn keine Aufbewahrungspflicht besteht; sonst Löschung der Kontaktdaten und Widerruf der Werbe-Einwilligungen bis zum Ende der Aufbewahrungsfrist.
2. Er unterstützt den Verantwortlichen bei den Pflichten nach Art. 32–36 DSGVO (Sicherheit, Meldung von Datenpannen, Datenschutz-Folgenabschätzung, vorherige Konsultation).
3. Verletzungen des Schutzes personenbezogener Daten meldet der Auftragsverarbeiter dem Verantwortlichen **unverzüglich, spätestens innerhalb von 24 Stunden** nach Kenntnis, mit den Angaben nach Art. 33 Abs. 3 DSGVO, soweit verfügbar.

## § 9 Kontrollrechte

1. Der Verantwortliche ist berechtigt, die Einhaltung dieses Vertrags zu überprüfen, insbesondere durch Einholung von Auskünften, Einsicht in Nachweise (z. B. Zertifikate, Prüfberichte, Penetrationstest-Zusammenfassungen) vorrangig durch Vorlage von Nachweisen oder Remote-Audit, oder durch **Inspektionen** nach rechtzeitiger Anmeldung (in der Regel 14 Tage) zu den üblichen Geschäftszeiten (Art. 28 Abs. 3 lit. h DSGVO).
2. Der Auftragsverarbeiter stellt alle erforderlichen Informationen zum Nachweis der Einhaltung der Pflichten zur Verfügung. Inspektionen dürfen den Betrieb und die Vertraulichkeit anderer Kunden nicht beeinträchtigen.
3. Für Inspektionen vor Ort kann der Auftragsverarbeiter eine angemessene Aufwandsentschädigung verlangen, sofern kein Anlass in einem Verstoß des Auftragsverarbeiters liegt.

## § 10 Löschung und Rückgabe nach Ende des Auftrags

1. Der Verantwortliche kann jederzeit einen **vollständigen Datenexport** (JSON je Tabelle, entschlüsselte Fotos/Dokumente) in der Software erstellen. Dies gilt als Rückgabe der Daten.
2. Nach Ende der Leistungserbringung stellt der Auftragsverarbeiter die Daten höchstens 12 Monate im Nur-Lesen-Modus zur Einsicht und zum Export bereit (Rückgabe nach Nr. 1) und verarbeitet sie in dieser Zeit ausschließlich zur Speicherung, Anzeige und zum Export sowie zur Löschung nach § 3 Nr. 4; verzögert sich die Ankündigung in Textform, verlängert sich dieser Zeitraum bis zum Ablauf von 30 Tagen nach Zugang der Ankündigung. Mindestens 30 Tage vor Ablauf kündigt er die Löschung in Textform an. Mit Ablauf dieses Zeitraums (spätestens 14 Tage danach) oder nach einem Löschantrag des Verantwortlichen nach einer Karenzzeit von 30 Tagen, spätestens jedoch 14 Tage nach deren Ablauf, löscht der Auftragsverarbeiter alle personenbezogenen Daten des Verantwortlichen (Art. 28 Abs. 3 lit. g DSGVO), sofern nicht eine gesetzliche Pflicht zur Speicherung beim Auftragsverarbeiter besteht. Die Löschung umfasst Datenbankeinträge und gespeicherte Dateien. Verschlüsselte Datensicherungen werden spätestens 30 Tage nach der Löschung gelöscht oder überschrieben; bis dahin werden sie nur zur Wiederherstellung des Gesamtsystems verwendet. Wird eine Sicherung wiederhergestellt, werden bereits gelöschte Daten unverzüglich erneut gelöscht.
3. **Aufbewahrungspflichten des Verantwortlichen** (u. a. § 630f Abs. 3 BGB: 10 Jahre Behandlungsdokumentation; § 147 AO, § 14b UStG: 8 bzw. 10 Jahre für Belege und Bücher) bleiben unberührt. Der Verantwortliche stellt durch einen rechtzeitigen Export sicher, dass er diesen Pflichten nachkommen kann.
4. Die Löschung wird protokolliert und dem Verantwortlichen auf Anfrage bestätigt.

## § 11 Haftung, Schlussbestimmungen

1. Für die Haftung gilt Art. 82 DSGVO. Im Übrigen gelten die Haftungsregelungen des Hauptvertrags.
2. Bei Widersprüchen geht dieser Vertrag den Regelungen des Hauptvertrags vor, soweit es um den Schutz personenbezogener Daten geht.
3. Änderungen und Ergänzungen bedürfen der Textform.

## Anlagen

1. [Technische und organisatorische Maßnahmen (TOM)](/tom) – Fassung: Entwurf, Stand 13.11.2026
2. [Liste der Unterauftragnehmer](/unterauftragnehmer)
