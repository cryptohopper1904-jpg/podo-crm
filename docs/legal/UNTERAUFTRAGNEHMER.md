# Unterauftragnehmer und verbundene Dienste

> **Entwurf – vor Verwendung anwaltlich prüfen lassen.**
>
> Version 0.5 · Stand 23.12.2026

## 1. Unterauftragnehmer des Betreibers

Diese Dienstleister setzen wir ein bzw. werden wir einsetzen. Vor der Verarbeitung von Praxisdaten schließen wir mit ihnen einen Auftragsverarbeitungsvertrag und eine Geheimhaltungsverpflichtung nach § 203 StGB; der Stand steht in der Spalte „Status“ (siehe auch [AVV](/avv) § 6).

| Dienst | Zweck | Standort | Daten | Status |
|---|---|---|---|---|
| Hetzner Online GmbH (PodoHero-Cloud) | Server, Datenbank, verschlüsselte Dateiablage, Datensicherung; Hosting der öffentlichen Website (einschließlich Erklärvideo) | Deutschland | alle Praxisdaten (Fotos und Dokumente verschlüsselt); beim Aufruf der Website technisch notwendige Verbindungsdaten (u. a. IP-Adresse) | AVV und § 203-Verpflichtung **abzuschließen** |
| Hetzner Online GmbH (Storage Box) | zweite Kopie der bereits verschlüsselten Datensicherung | Deutschland | nur verschlüsselte Sicherungen (Schlüssel liegt nicht beim Speicheranbieter) | **einzurichten** |

<!-- TODO (Betreiber): System- und Vertriebs-E-Mail-Versand (SMTP_URL in deploy/.env) – Anbieter, Standort und AVV hier eintragen, BEVOR Vertriebs-E-Mails versendet werden (Datenschutzerklärung Abschnitt 6a/7 verweist hierher); bis dahin versenden Praxen über ihren eigenen SMTP-Zugang (Abschnitt 2). -->

### Dienstleister für eigene Zwecke des Betreibers (Vertrieb)

Für die Kontaktaufnahme mit Praxen (siehe [Datenschutzerklärung](/datenschutz#vertrieb)) setzen wir einen eigenen Dienstleister ein. Er verarbeitet nur Daten der angeschriebenen Praxen, keine Patientendaten.

| Dienst | Zweck | Sitz / Serverstandort | Vertrag | Status |
|---|---|---|---|---|
| E-Mail-Versand | Versand der Vertriebs-E-Mails | noch festzulegen | AVV, ggf. SCC/DPF | **noch festzulegen – vor dem ersten Vertriebsversand eintragen (Name, Sitz, Serverstandort, AVV, ggf. SCC/DPF)** |

**Hinweis Zahlungsabwicklung:** Für die Abrechnung des Abonnements der Praxis nutzen wir Stripe Payments Europe Ltd., Dublin (Irland). Stripe verarbeitet nur Rechnungs- und Zahlungsdaten der Praxis, **keine Patientendaten**, und handelt dabei als eigenständig Verantwortlicher – das ist **keine Auftragsverarbeitung** (siehe [Datenschutzerklärung](/datenschutz), Abschnitt 5).

### Adress-Vorschläge (vom Betreiber eingeschaltet)

Für Adress-Vorschläge bei der Eingabe von Anschriften nutzt PodoHero den Dienst Photon (Komoot GmbH, OpenStreetMap-Daten, EU). Diese Funktion schaltet nicht die Praxis ein, sondern der Betreiber. Der Dienst wird nur genutzt, solange die Funktion eingeschaltet ist (Einstellung des Betreibers, derzeit standardmäßig an; der Betreiber kann sie abschalten oder eine selbst gehostete Instanz ohne Dritte verwenden). Übertragen wird nur der eingetippte Adresstext bzw. die PLZ – keine Namen, keine Gesundheitsdaten, keine Client-IP. Öffentlicher Dienst ohne AVV.

## 2. Dienste, die die Praxis selbst aktiviert

Die folgenden Schnittstellen sind in PodoHero vorbereitet. Sie sind standardmäßig im **Testmodus** (es werden keine Daten übertragen). Für den Echtbetrieb schließt die Praxis einen eigenen Vertrag mit dem jeweiligen Anbieter; diese Anbieter sind dann **nicht** Unterauftragnehmer des Betreibers.

| Dienst | Zweck | Standort | Hinweis |
|---|---|---|---|
| lexoffice / Lexware | Buchhaltung (Belege) | DE | keine Gesundheitsdaten übertragen |
| SumUp | Kartenzahlung, Zahlungslinks | EU | nur Betrag und Referenz |
| Doctolib | Online-Termine | EU/DE | CSV-Import; keine Live-Schnittstelle |
| Google Business Profile | Bewertungen lesen und beantworten | USA (Data Privacy Framework) | keine Gesundheitsdaten in Antworten |
| WhatsApp Business (über einen Business Solution Provider) | organisatorische Nachrichten | EU/USA | nur mit Einwilligung, keine Befunde; AVV mit dem Anbieter |
| SMS-Anbieter | Terminerinnerungen | DE | AVV mit dem Anbieter |
| KI/LLM (EU-Anbieter empfohlen) | Sprachbericht strukturieren, Antwortvorschläge | EU empfohlen; Anbieter und Land gibt die Praxis beim Einschalten der Antwortvorschläge an | Sprachbericht: **nur mit AVV und Zero Data Retention**; vorher technisch gesperrt. Antwortvorschläge: kein Unterauftragnehmer, sondern vom Verantwortlichen selbst beauftragt (AVV § 7 Nr. 2), Zero Data Retention empfohlen; Antwortvorschläge standardmäßig aus, Einschalten nur durch die Inhaber:in nach Bestätigung von AVV und Geheimhaltungsverpflichtung (§ 203 Abs. 3 und 4 StGB), bei Drittland zusätzlich Angemessenheitsbeschluss/Standardvertragsklauseln; KIM-Nachrichten nie |
| Transkription | Sprachbericht | EU oder selbst gehostet | **nur mit AVV**; vorher technisch gesperrt |
| KI-Telefon | Anrufannahme | je nach gewähltem Anbieter (vor Aktivierung prüfen) | Pilot; Hinweis auf KI zu Beginn des Gesprächs (AI Act) |
| Abrechnungszentrum (GKV) | Übermittlung nach § 302 SGB V | DE | Export als CSV, Vertrag der Praxis mit dem Zentrum |

## 3. Änderungen

Über beabsichtigte Änderungen an Abschnitt 1 informieren wir die Praxen mindestens vier Wochen im Voraus in Textform.
