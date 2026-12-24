# Verzeichnis der Verarbeitungstätigkeiten (Art. 30 DSGVO) – Entwurf

| Nr. | Tätigkeit | Zweck | Rechtsgrundlage | Betroffene / Daten | Empfänger | Frist |
|---|---|---|---|---|---|---|
| 1 | Behandlungsdokumentation | Behandlung, Nachweis | Art. 9 Abs. 2 lit. h DSGVO, § 22 BDSG, § 630f BGB | Patienten: Stamm-, Gesundheitsdaten, Fotos | – (ggf. Ärzte auf Wunsch) | 10 J. nach Behandlungsende |
| 2 | Terminverwaltung | Organisation | Art. 6 Abs. 1 lit. b | Name, Kontakt, Termine | Doctolib (AVV) falls genutzt | 3 J. |
| 3 | Abrechnung | Rechnung, Buchhaltung | Art. 6 Abs. 1 lit. b, c (AO/HGB) | Rechnungsdaten (ohne Befunde) | lexoffice, Steuerberatung | 8/10 J. (AO) |
| 4 | Kartenzahlung | Zahlung | Art. 6 Abs. 1 lit. b | Betrag, Referenz | SumUp | nach AO |
| 5 | Erinnerungen | Termintreue | Art. 6 Abs. 1 lit. b/a | Kontakt, Termin | SMS-/WhatsApp-Anbieter (AVV) | bis Widerruf |
| 5a | Hinweise auf fällige Folgetermine (Rückholung, Spangen-Erinnerung) | Wiedervorstellung überfälliger Patient:innen | Art. 6 Abs. 1 lit. a (eigene Einwilligung `recall_notices`, eigene Textversion; anwaltlich zu prüfen) | Kontakt, Datum des letzten Besuchs | wie Nr. 5 | bis Widerruf |
| 5b | Warteliste | Angebot frei gewordener Termine auf Wunsch der Person | Art. 6 Abs. 1 lit. b/a (Wunsch wird beim Eintragen festgehalten) | Kontakt, Terminwünsche | wie Nr. 5 | bis erledigt |
| 6 | Marketing/Newsletter | Werbung | Art. 6 Abs. 1 lit. a, § 7 UWG | Kontakt | E-Mail-Dienst | bis Widerruf |
| 7 | Bewertungen | Reputation | Art. 6 Abs. 1 lit. f/a | öffentliches Profil | Google | – |
| 8 | KI-Sprachbericht | Dokumentationshilfe | Art. 9 Abs. 2 lit. h + AVV | Audio (flüchtig), Transkript | KI-Anbieter EU (AVV, ZDR) | Audio sofort gelöscht |
| 9 | KI-Telefon (geplant) | Terminannahme | Art. 6 Abs. 1 lit. b/a; AI Act Art. 50 | Anrufdaten | Voice-Anbieter (AVV) | 30 T. |
| 10 | Audit-Log | Datensicherheit | Art. 6 Abs. 1 lit. c/f, Art. 32 | Nutzer-ID, Aktion, IP | – | 2 J. (prüfen) |
| 11 | Datenübernahme aus Fremdsystemen (Übernahme-Assistent) | Übernahme des Bestands beim Wechsel der Praxissoftware (Patient:innen, Termine, Verordnungen, Rechnungs-PDFs als Dokument, Excel-Rechnungsmanager) | Art. 6 Abs. 1 lit. b, c; Art. 9 Abs. 2 lit. h DSGVO, § 22 BDSG (wie Nr. 1–3) | Patienten: Stamm-, Kontakt-, Versicherungs- und Gesundheitsdaten (Verordnungen); verordnende Ärzt:innen (Name, LANR, BSNR); Rechnungsdaten. Upload nur im Arbeitsspeicher, gespeichert wird nur, was die Vorschau als „wird übernommen“ zeigt; keine Einwilligungen übernommen | – (PodoHero als Auftragsverarbeiter, AVV § 2 ab Version 0.5) | wie Nr. 1–3; Exportdateien bewahrt die Praxis selbst auf |

## Verarbeitungen des Betreibers (eigene Verantwortung, keine Patientendaten)

| Nr. | Tätigkeit | Zweck | Rechtsgrundlage | Betroffene / Daten | Empfänger | Frist |
|---|---|---|---|---|---|---|
| B1 | Kontaktformular der Website (`/kontakt`) | Anfragen zu Testzugang, Vorführung und Rückruf beantworten | Art. 6 Abs. 1 lit. b DSGVO; bei Anfragen von Mitarbeitenden für ihre Praxis lit. f; Missbrauchsschutz (Drosselung) lit. f | Anfragende: Praxisname, Name, E-Mail, Wunsch; freiwillig Telefon (nur im Verlaufseintrag der Anfrage), Behandlerzahl, Software, Kassenzulassung, Nachricht; Häkchen „Neuigkeiten“ mit Wortlaut und Zeitpunkt (unbestätigt, keine Einwilligung, kein Versand). IP-Adresse nur zur Drosselung im Arbeitsspeicher | Hosting (Hetzner, DE); E-Mail-Postfach des Betreibers (derzeit Google Ireland Limited/Gmail, USA möglich, EU-U.S. DPF) | mit dem Lead: 12 Monate ab Anlage, eine neue Anfrage verlängert nicht; Drosselung höchstens 1 Stunde |
| B2 | Vertrieb (Ansprache von Praxen, `/plattform/vertrieb`) | Praxen per Brief informieren, Antworten zuordnen, doppelte Anschreiben vermeiden; Werbung per E-Mail/Telefon nur mit Einwilligung | Art. 6 Abs. 1 lit. f DSGVO (Brief); lit. a, § 7 Abs. 2 UWG (E-Mail, Telefon) | Praxen, Ansprechpersonen: Praxisname, geschäftliche Kontaktdaten, Anschrift, Entfernung, Quelle und Abrufdatum, Schreiben, Antworten, Notizen, Einwilligungen je Kanal | Hosting (Hetzner, DE); E-Mail-Versanddienstleister (noch festzulegen) | 6–12 Monate ab Erhebung (Standard 12); mit gültiger Einwilligung 24 Monate nach letzter Antwort, Formular-Anfrage oder Einwilligung; bei Widerspruch sofort |
| B3 | Sperrliste des Vertriebs | Widersprüche und Abmeldungen dauerhaft beachten | Art. 6 Abs. 1 lit. f DSGVO (Art. 21 Abs. 3 DSGVO) | Praxen: E-Mail-Adresse, Website-Host, Name + PLZ nur als HMAC-Prüfwert, Datum, Anlass | Hosting (Hetzner, DE); fragt eine gesperrte Adresse über das Formular an, geht die Anfrage nur per E-Mail an das Postfach des Betreibers | solange Vertriebsschreiben versendet werden; E-Mail mit der Anfrage: nach Erledigung, spätestens nach 12 Monaten (von Hand) |
