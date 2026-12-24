# Lösch- und Aufbewahrungskonzept – Entwurf

| Datenklasse | Aufbewahrung | Grundlage | Umsetzung |
|---|---|---|---|
| Behandlungsdoku, Fotos, Anamnese | 10 Jahre nach Abschluss der Behandlung | § 630f Abs. 3 BGB | Akte wird archiviert (nicht gelöscht); Löschlauf nach Fristablauf (Phase 2, mit Freigabe durch Inhaber) |
| Minderjährige | mind. bis Volljährigkeit + 10 Jahre (rechtlich prüfen) | Rechtsprechung | Sonderregel im Löschlauf |
| Rechnungen, Buchungsbelege | 8 Jahre (seit 2025) | § 147 AO, § 14b UStG | unveränderbar; Löschlauf nach Frist |
| Bücher, Jahresabschlüsse | 10 Jahre | § 147 AO | lexoffice/Steuerberatung |
| Einwilligungen | Dauer der Verarbeitung + Nachweis (3 J.) | Art. 7 Abs. 1 DSGVO | versioniert, append-only |
| Kommunikation (Nachrichten) | 3 Jahre | Verjährung § 195 BGB | Löschlauf |
| Audio der Sprachberichte | nicht gespeichert | Datensparsamkeit | nur flüchtig im Arbeitsspeicher |
| Audit-Log: IP-Adressen | 2 Jahre (prüfen) | Art. 32 | täglicher Löschlauf (Cron `/api/cron/aufbewahrung`, DB-Funktion `podo_audit_ip_retention`) leert nur die IP-Adresse |
| Audit-Log: Einträge ohne IP-Adresse | Dauer festlegen (rechtlich prüfen) | Art. 32 | unveränderbar; bisher kein Löschlauf |
| Vertrieb: Praxen (Leads) samt Verlauf | 6–12 Monate ab Erhebung (Standard 12), gelöscht am Löschdatum; mit gültiger Einwilligung 24 Monate nach letzter Antwort, Formular-Anfrage oder Einwilligung; bei Widerspruch/Abmeldung sofort | Art. 5 Abs. 1 lit. e, Art. 21 Abs. 3 DSGVO | nächtlicher Löschlauf `purgeStaleLeads` (Cron `/api/cron/lead-search`); Bestandskunden ausgenommen |
| Anfragen über das Kontaktformular (auch Telefonnummer, unbestätigtes Häkchen „Neuigkeiten“) | mit dem Lead, höchstens 12 Monate ab Anlage; eine neue Anfrage oder das Häkchen verlängert nicht | Art. 5 Abs. 1 lit. e DSGVO | Verlaufseintrag `inquiry`, wird mit dem Lead gelöscht; Hinweis in der Lead-Ansicht ab 30 Tagen vor der Löschung |
| E-Mail mit Anfrage einer gesperrten Adresse (nur Postfach des Betreibers) | nach Erledigung, spätestens nach 12 Monaten | Art. 5 Abs. 1 lit. e DSGVO | **von Hand** im Postfach löschen (Hinweis steht in der E-Mail) |
| Sperrliste des Vertriebs (HMAC-Prüfwerte) | solange Vertriebsschreiben versendet werden | Art. 6 Abs. 1 lit. f, Art. 21 Abs. 3 DSGVO | Tabelle `sales_blocklist`, Löschung von Hand nach Ende des Vertriebs |
| Anwendungsprotokolle (Container-Logs) | höchstens 7 Tage, in Server-Sicherungen bis zum Überschreiben | Art. 32 | logrotate, `deploy/log-retention.sh` |
| Backups | Server 14 Tage rollierend; zweiter Standort (sobald eingerichtet) höchstens 30 Tage | – | Backup-Container, `deploy/offsite-backup.example.sh` |

**Löschbegehren (Art. 17)** während laufender Aufbewahrungspflicht: Sperrung statt Löschung (Art. 17 Abs. 3 lit. b), Patient wird informiert, Vorgang protokolliert.
**Kündigung eines SaaS-Kunden:** Vollexport (JSON + Fotos) durch die Praxis; nach Vertragsende höchstens 12 Monate Nur-Lesen-Modus, dann automatische Löschung (Ankündigung mindestens 30 Tage vorher, Erinnerung 7 Tage vorher; Cron `/api/cron/nur-lesen`). Auf Löschantrag Löschung des Mandanten inkl. Dateien nach 30 Tagen Karenzzeit. Backups laufen spätestens 30 Tage nach der Löschung aus.
