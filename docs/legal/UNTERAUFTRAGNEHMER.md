# Unterauftragnehmer und verbundene Dienste

> **Entwurf – vor Verwendung anwaltlich prüfen lassen.**
>
> Version 0.6 · Stand 24.12.2026

## 1. Unterauftragnehmer des Betreibers

Diese Dienstleister setzen wir ein bzw. werden wir einsetzen. Vor der Verarbeitung von Praxisdaten schließen wir mit ihnen einen Auftragsverarbeitungsvertrag und eine Geheimhaltungsverpflichtung nach § 203 StGB; der Stand steht in der Spalte „Status“ (siehe auch [AVV](/avv) § 6).

| Dienst | Zweck | Standort | Daten | Status |
|---|---|---|---|---|
| Hetzner Online GmbH (PodoHero-Cloud) | Server, Datenbank, verschlüsselte Dateiablage, Datensicherung; Hosting der öffentlichen Website (einschließlich Erklärvideo) | Deutschland | alle Praxisdaten (Fotos und Dokumente verschlüsselt); beim Aufruf der Website technisch notwendige Verbindungsdaten (u. a. IP-Adresse) | AVV und § 203-Verpflichtung **abzuschließen** |
| Hetzner Online GmbH (Storage Box) | zweite Kopie der bereits verschlüsselten Datensicherung | Deutschland | nur verschlüsselte Sicherungen (Schlüssel liegt nicht beim Speicheranbieter) | **einzurichten** |
| E-Mail-Versand der Plattform | Systemnachrichten (z. B. Passwort zurücksetzen) und E-Mails von Praxen, die keinen eigenen Mailzugang hinterlegt haben | noch festzulegen | Empfängeradresse, Betreff, Text und Anhänge (z. B. Rechnungen) | **vorbereitet, Anbieter noch festzulegen** – Name, Sitz, Serverstandort und AVV stehen hier, bevor Praxisdaten darüber versendet werden |

### Dienstleister für eigene Zwecke des Betreibers (Vertrieb)

Für die Kontaktaufnahme mit Praxen (siehe [Datenschutzerklärung](/datenschutz#vertrieb)) setzen wir einen eigenen Dienstleister ein. Er verarbeitet nur Daten der angeschriebenen Praxen, keine Patientendaten.

| Dienst | Zweck | Sitz / Serverstandort | Vertrag | Status |
|---|---|---|---|---|
| E-Mail-Versand | Versand der Vertriebs-E-Mails | noch festzulegen | AVV, ggf. SCC/DPF | **noch festzulegen – vor dem ersten Vertriebsversand eintragen (Name, Sitz, Serverstandort, AVV, ggf. SCC/DPF)** |

**Hinweis Zahlungsabwicklung:** Für die Abrechnung des Abonnements der Praxis nutzen wir Stripe Payments Europe Ltd., Dublin (Irland). Stripe verarbeitet nur Rechnungs- und Zahlungsdaten der Praxis, **keine Patientendaten**, und handelt dabei als eigenständig Verantwortlicher – das ist **keine Auftragsverarbeitung** (siehe [Datenschutzerklärung](/datenschutz), Abschnitt 5).

### Adresssuche und Streckenberechnung

PodoHero sendet Anschriften und Koordinaten von Patientinnen und Patienten an **keinen** externen Adress- oder Kartendienst. Vorschläge beim Eingeben einer Anschrift sind ausgeschaltet. Der Betreiber kann sie nur mit einer selbst betriebenen Adresssuche einschalten. Setzen wir dafür oder für die Streckenberechnung später einen Dienstleister ein, tragen wir ihn vorher in die Tabelle oben ein und informieren die Praxen (Abschnitt 3).

Öffnet eine Person der Praxis selbst die Navigation oder eine Karte (Google Maps, Apple Karten, OpenStreetMap), erhält der gewählte Anbieter die Zieladresse bzw. die Koordinaten der Strecke, keine Namen.

## 2. Dienste, die die Praxis selbst aktiviert

Die folgenden Schnittstellen sind in PodoHero vorbereitet. Sie sind standardmäßig im **Testmodus** (es werden keine Daten übertragen). Für den Echtbetrieb schließt die Praxis einen eigenen Vertrag mit dem jeweiligen Anbieter; diese Anbieter sind dann **nicht** Unterauftragnehmer des Betreibers.

| Dienst | Zweck | Standort | Hinweis |
|---|---|---|---|
| lexoffice / Lexware | Buchhaltung (Belege) | DE | keine Gesundheitsdaten übertragen |
| SumUp | Kartenzahlung, Zahlungslinks | EU | nur Betrag und Referenz |
| Doctolib | Online-Termine | EU/DE | CSV-Import; keine Live-Schnittstelle |
| Google Business Profile | Bewertungen lesen und beantworten | USA (Data Privacy Framework) | keine Gesundheitsdaten in Antworten |
| WhatsApp Business (über einen Business Solution Provider) | organisatorische Nachrichten | EU/USA | nur mit Einwilligung, keine Befunde; AVV mit dem Anbieter |
| E-Mail-Anbieter der Praxis (eigener Mailzugang) | Rechnungen, Erinnerungen und Antworten senden | je nach Anbieter der Praxis | wählt die Praxis; aktiv erst, wenn sie ihre Zugangsdaten hinterlegt; nur verschlüsselte Verbindung; AVV mit dem Anbieter |
| SMS-Anbieter | Terminerinnerungen | DE | AVV mit dem Anbieter |
| KI/LLM (EU-Anbieter empfohlen) | Sprachbericht strukturieren, Antwortvorschläge | EU empfohlen; Anbieter und Land gibt die Praxis beim Einschalten der Antwortvorschläge an | Sprachbericht: **nur mit AVV und Zero Data Retention**; vorher technisch gesperrt. Antwortvorschläge: kein Unterauftragnehmer, sondern vom Verantwortlichen selbst beauftragt (AVV § 7 Nr. 2), Zero Data Retention empfohlen; Antwortvorschläge standardmäßig aus, Einschalten nur durch die Inhaber:in nach Bestätigung von AVV und Geheimhaltungsverpflichtung (§ 203 Abs. 3 und 4 StGB), bei Drittland zusätzlich Angemessenheitsbeschluss/Standardvertragsklauseln; KIM-Nachrichten nie |
| Verordnung per Foto auslesen (KI-Bilddienst) | Felder einer Papierverordnung aus dem Foto vorschlagen | EU vorgesehen; Anbieter wählt die Praxis | Übertragen wird das Foto mit Name, Geburtsdatum, Versichertennummer und Diagnose. Standardmäßig **aus**; Einschalten nur durch die Inhaber:in nach Bestätigung von AVV und Verarbeitung durch den Anbieter. Die Vorschläge werden erst nach Prüfung in der Praxis übernommen |
| Transkription | Sprachbericht | EU oder selbst gehostet | **nur mit AVV**; vorher technisch gesperrt |
| KI-Telefon | Anrufannahme | je nach gewähltem Anbieter (vor Aktivierung prüfen) | Pilot; Hinweis auf KI zu Beginn des Gesprächs (AI Act) |
| Kalender-Abo (z. B. Google Kalender, gespeist über Docal.io oder CalMedi) | Termine aus einem fremden Kalender lesen | je nach Anbieter, bei Google auch USA | wählt die Praxis; aktiv erst, wenn sie eine private Kalenderadresse einträgt (kein Testmodus). PodoHero ruft den Kalender nur ab und sendet keine Termine dorthin. Die Anbieter erhalten die Termine von der Praxis bzw. aus Doctolib, nicht von PodoHero; AVV und Verschwiegenheit vereinbart die Praxis |
| KIM-Anbieter (Telematikinfrastruktur) | KIM-Nachrichten abrufen und senden | je nach zugelassenem Anbieter | wählt die Praxis; **vorbereitet**, bisher nicht mit einer echten TI-Umgebung getestet. Aktiv erst mit den Zugangsdaten der Praxis; Ver- und Entschlüsselung übernimmt das KIM-Clientmodul des Anbieters |
| fiskaly (technische Sicherheitseinrichtung der Kasse, TSE) | Kassenvorgänge signieren | vor der Freigabe zu prüfen | **nur vorbereitet und gesperrt**: Bis zur Freigabe durch den Betreiber entstehen nur Test-Signaturen, an fiskaly wird nichts übertragen. Vorgesehen sind Beträge, Steuersätze und Zahlungsarten, keine Gesundheitsdaten; Vertragspartner und AVV werden hier vor dem Start genannt |
| Abrechnungszentrum (GKV) | Übermittlung nach § 302 SGB V | DE | Übergabe durch die Praxis als Exportpaket, keine direkte Verbindung; Vertrag der Praxis mit dem Zentrum |

## 3. Änderungen

Über beabsichtigte Änderungen an Abschnitt 1 informieren wir die Praxen mindestens vier Wochen im Voraus in Textform.
