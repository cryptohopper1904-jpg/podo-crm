# Technische und organisatorische Maßnahmen (TOM) nach Art. 32 DSGVO

> **Entwurf – vor Verwendung anwaltlich prüfen lassen.**
>
> Fassung: Entwurf, Stand 24.12.2026
>
> Änderungen gegenüber der Fassung vom 13.11.2026: für die Website neu gefasst. Inhaltlich ergänzt oder berichtigt: Verarbeitung durch KI-Dienste, Initialen im Kalender-Feed, Protokollierung bei Support-Zugriffen, Ausnahmen für vorgesehene Löschwege, Angaben zu den Rechten des Empfangs und die Liste „Noch offen“.

Anlage zum [Vertrag zur Auftragsverarbeitung (AVV)](/avv). Auftragsverarbeiter und Betreiber von PodoHero ist Pitt Petruschke; Anschrift und Kontakt stehen im [Impressum](/impressum). Was noch aussteht, steht hier ausdrücklich dabei und auf der Seite [Sicherheit](/sicherheit#offen).

## 1. Vertraulichkeit

| Maßnahme | Umsetzung |
|---|---|
| Zugangskontrolle | Passwörter mit mindestens 12 Zeichen, gespeichert als Argon2id-Prüfwert. Sperre für 15 Minuten nach 8 Fehlversuchen je Konto und Anschluss bzw. nach 50 je Konto über alle Anschlüsse. Das Startpasswort einer Einladung muss vor dem ersten Zugriff ersetzt werden. Einladungen einer Praxis nimmt ein bestehendes Konto nur mit bestätigter E-Mail-Adresse an (Einmal-Link, 30 Minuten gültig). Zwei-Faktor-Anmeldung mit Authenticator-App (TOTP) |
| Sitzungen | Zufälliger Sitzungsschlüssel (256 Bit), in der Datenbank nur als Prüfwert gespeichert; geschütztes Cookie, nur über HTTPS; Laufzeit 12 Stunden |
| Zugriffskontrolle | Rollen mit festen Rechten: Inhaber:in, Podolog:in, Empfang, Azubi, Steuerberatung. Der Empfang sieht in der Akte keine Diagnosen, Befunde, Behandlungsdokumentation, Fotos, Anamnesen, Risiken und Allergien; sichtbar bleiben Stammdaten und Termine mit Notizen, Nachrichten, Rechnungen mit Leistungen sowie Fristen und Restmengen von Verordnungen. Freitexte in Notizen und Nachrichten können Gesundheitsangaben enthalten |
| Mandantentrennung | Jede Abfrage ist in der Anwendung auf die eigene Praxis beschränkt. Zusätzlich trennt die Datenbank die Praxen selbst (Row-Level-Security); die Anwendung hat dort keine Sonderrechte. Automatische Tests prüfen die Trennung |
| Verschlüsselung gespeicherter Daten | Fotos, Audio und Dokumente werden vor dem Speichern mit AES-256-GCM verschlüsselt, ebenso Zugangsdaten zu Schnittstellen und Geheimnisse der Zwei-Faktor-Anmeldung |
| Verschlüsselung der Übertragung | HTTPS mit automatisch erneuerten Zertifikaten; Browser werden angewiesen, nur verschlüsselt zu verbinden (HSTS) |
| Datensparsamkeit gegenüber Dritten | Anschriften sendet PodoHero an keinen Kartendienst: Die Adresssuche ist ausgeschaltet und nur mit einem selbst betriebenen Dienst möglich, Kilometer lassen sich von Hand eintragen. Erst wenn eine Person der Praxis die Navigation öffnet, erhält der gewählte Kartendienst die Zieladresse bzw. die Koordinaten der Strecke, keine Namen. An lexoffice gehen keine medizinischen Angaben, im eigenen Kalender-Feed stehen nur Initialen. KI-Funktionen sind standardmäßig aus und senden erst nach Freigabe durch die Praxis Daten an den gewählten Anbieter. Texte für Antwortvorschläge und Sprachberichte werden vorher um bekannte Namen gekürzt, soweit technisch möglich. Sprachaufnahmen und Fotos von Verordnungen gehen ungekürzt an den Anbieter; sie enthalten personenbezogene Daten und Gesundheitsdaten, bei Verordnungen auch Name, Geburtsdatum und Versichertennummer |
| Zugriff des Betreibers | Kein Dauerzugriff auf Patientendaten in der Anwendung. Zugriff nur mit zeitlich begrenzter, an eine Person gebundener Support-Freigabe der Praxis, standardmäßig nur lesend. Erteilen, Widerrufen, Betreten, jede Änderung und die aufgerufenen Seiten stehen im Zugriffsprotokoll der Praxis; wird dieselbe Seite mehrmals aufgerufen, höchstens einmal je Minute |

## 2. Integrität

| Maßnahme | Umsetzung |
|---|---|
| Unveränderbare Dokumentation (§ 630f BGB) | Die Datenbank verhindert, dass Behandlungseinträge, Nachträge, Anamnesen, Einwilligungen und das Zugriffsprotokoll nachträglich geändert oder gelöscht werden. Ausgenommen sind nur die vorgesehenen Löschwege nach [AVV](/avv) § 8 und § 10 |
| Nachweis von Manipulationen | Prüfsummen-Kette (SHA-256) je Patient:in; eine Signatur durch eine externe Stelle ist geplant |
| Belege (GoBD) | Ausgestellte Rechnungen sind unveränderbar, Korrektur nur per Storno; lückenlose Nummernkreise |
| Protokollierung | Zugriffsprotokoll für Lesen und Schreiben von Akten und Fotos, Exporte, Anmeldungen und Einstellungen |

## 3. Verfügbarkeit und Belastbarkeit

| Maßnahme | Umsetzung |
|---|---|
| Datensicherung | Täglich, verschlüsselt, 14 Tage aufbewahrt. Kopie an einem zweiten Standort, dort höchstens 30 Tage: **noch einzurichten** |
| Wiederherstellung | Vierteljährlicher Test der Wiederherstellung vorgesehen |
| Überwachung | Automatische Funktionsprüfung des Dienstes, automatischer Neustart nach einem Ausfall |

## 4. Organisation

- Der Betreiber ist Einzelunternehmer. Nur er greift administrativ auf Server und Plattform zu. Support-Freigaben können nur Betreiberkonten mit aktiver Zwei-Faktor-Anmeldung erhalten.
- Werden künftig Mitarbeitende oder Dienstleister eingesetzt, werden sie vorher auf Vertraulichkeit und nach § 203 StGB verpflichtet.
- Datenpannen meldet der Betreiber der betroffenen Praxis unverzüglich, spätestens binnen 24 Stunden (AVV § 8 Nr. 3).
- Betreiberzugänge und Support-Freigaben werden halbjährlich überprüft.

## 5. Noch offen

- Externer Penetrationstest vor dem Start mit fremden Praxen.
- Ein C5-Testat liegt nicht vor. Ob und wie § 393 SGB V auf PodoHero anzuwenden ist, ist noch nicht geklärt.
- Vorgaben für die Arbeitsgeräte des Betreibers (Bildschirmsperre, Geräteverschlüsselung) sind hier noch zu ergänzen.
