# Abgrenzung Medizinprodukt: keine patientenbezogene Berechnung oder Bewertung

> ⚠️ Entwurf als Arbeitsgrundlage, **keine Rechtsberatung**. Die Einstufung nach MDR (Verordnung (EU) 2017/745) vor dem Echtbetrieb mit Fachanwält:in für Medizinrecht bzw. einer Regulatory-Affairs-Stelle abstimmen.

## Grundsatz

PodoHero ist Praxisverwaltungs- und Dokumentationssoftware. Die Software **speichert, zeigt und überträgt** Angaben, die die Fachkraft oder die Patient:in eingibt. Sie verarbeitet Daten einer einzelnen Patient:in **nicht zu diagnostischen oder therapeutischen Zwecken**. Patientenbezogene Auswertungen dienen ausschließlich Verwaltung und Abrechnung (Fristen, Einheiten, Pflichtangaben der Verordnung, Terminabstände) sowie der Eingabeprüfung.

Hintergrund: Software, die Informationen liefert, die zu Entscheidungen für diagnostische oder therapeutische Zwecke herangezogen werden, fällt unter MDR Anhang VIII **Regel 11**; maßgeblich ist die Zweckbestimmung (Art. 2 Nr. 1 MDR, Leitfaden **MDCG 2019-11**). Reines Speichern, Archivieren, Anzeigen und Nachschlagen ohne patientenbezogene Verarbeitung wird nach MDCG 2019-11 in der Regel nicht als Medizinprodukt-Funktion eingeordnet; die statische Leitlinien-Tabelle ordnen wir als allgemeine Fachinformation ein (Bestätigung durch Regulatory offen).

## Regeln für die Entwicklung

1. **Kein Vorschlag, keine Einstufung, kein Score** aus Angaben einer Patient:in (auch nicht „nur als Hilfestellung“).
2. **Keine patientenbezogene Empfehlung** zu Kontrollabständen, Behandlung oder Dringlichkeit.
3. **Kein abgeleitetes Merkmal**: Risikomerkmale der Akte entstehen nur durch 1:1-Übernahme einer angekreuzten Angabe, nie aus Messwerten oder Kombinationen.
4. **Leitlinieninhalte nur als statischer Nachschlagetext** mit Quelle und Stand, ohne Verknüpfung mit den Daten der Patient:in (keine Hervorhebung „passt zu dieser Patient:in“).
5. Erinnerungen und Wiedervorstellungen richten sich nach dem **von der Praxis eingestellten** Abstand, nie nach einem errechneten Wert. Ist kein Abstand eingestellt, gilt ein fester, für alle gleiche Standardwert (6 Wochen); er hängt nicht von Gesundheitsdaten ab.
6. KI-Funktionen sind Dokumentationshilfe (Diktat, Formulierung), keine Diagnose oder Therapieempfehlung; Fotoverläufe ohne KI-Bewertung.

## Umsetzung im Code (Stand 23.12.2026)

| Bereich | Verhalten | Stelle |
|---|---|---|
| IWGDF-Risikoklasse | reines Eingabefeld „Einstufung durch die Fachkraft“; kein Vorschlag | `src/components/anamnesis-fields.tsx`, `src/lib/anamnesis.ts` |
| Leitlinie | aufklappbare, statische Tabelle „IWGDF-Risikoklassen laut Leitlinie (zum Nachschlagen)“ mit Quelle und Stand | `IWGDF_REFERENCE` in `src/lib/anamnesis.ts` |
| Kontrollabstände | nur in der Nachschlagetabelle als allgemeiner Leitlinientext; die Bezeichnung der eingetragenen Klasse (Akte, Ausdruck) nennt keinen Abstand | `IWGDF_LABEL` |
| Merkmal „Neuropathie“ | wird nur gesetzt, wenn die Fachkraft es in der Praxis-Anamnese ankreuzt; Monofilament-/Stimmgabelwerte und der Online-Bogen setzen es nicht; die Symptomangabe aus dem Online-Bogen („Taubheitsgefühle oder Kribbeln“) wird beim Vorbelegen des Praxisformulars nicht als „Neuropathie bekannt“ übernommen. Ein in der Akte bereits gesetztes Merkmal (auch direkt im Patientenformular setzbar) wird 1:1 vorangekreuzt, damit es nicht unbemerkt entfällt | `riskFlagsFromAnamnesis`, `submitOnlineAnamnesis` in `src/server/anamnesis.ts` |
| Sensibilitätsbefunde | werden gespeichert und angezeigt, nicht ausgewertet (kein Grenzwert im Code) | `src/lib/anamnesis.ts` |
| Erinnerungen / Recall | hängen nicht an der Risikoklasse; es gilt der von der Praxis eingestellte Abstand | `src/lib/reminders.ts`, `src/lib/patient-status.ts` |
| Verordnungsprüfung / Fristen-Ampel | prüft Vertrags- und Richtlinienvorgaben (Beginnfrist, Frequenz, Höchstmengen, Pflichtangaben); Zweck ist die Abrechnung, keine Therapieempfehlung | `src/lib/rules/prescription.ts` |
| Risiko-Hinweise im Aktenkopf | reine Anzeige angekreuzter Merkmale, keine Kombination oder Gewichtung | `src/components/risk-badges.tsx` |
| KI-Telefon | fester Sicherheitshinweis bei geschilderten Beschwerden (Verweis an Ärzt:in, 116 117 bzw. 112) und Kennzeichnung der Nachricht als dringend; **größtes Restrisiko, fachliche/regulatorische Prüfung offen**; nicht als „erkennt Notfälle“ bewerben | `src/integrations/voice/` |
| Fotoverlauf | Vorher/Nachher-Anzeige ohne KI-Bewertung | `src/app/(app)/kunden/[id]/fotos/page.tsx` |

Abgesichert durch Tests in `src/lib/anamnesis.test.ts` („Abgrenzung Medizinprodukt“) und `src/db/anamnesis-link.test.ts`.

## Bestandsdaten

Bis 12/2026 zeigte die Anamnese einen errechneten Klassen-Vorschlag an und setzte „Neuropathie“ auch aus auffälligen Testwerten. Bereits gespeicherte Klassen und Merkmale bleiben **unverändert** erhalten (keine Migration, keine Löschung); sie sind nicht als „automatisch gesetzt“ gekennzeichnet. Die Praxis kann sie in der Akte bzw. mit einer neuen Anamnese-Version jederzeit ändern.

## Bei neuen Funktionen prüfen

- Verarbeitet die Funktion Daten einer einzelnen Patient:in über Speichern/Anzeigen hinaus?
- Entsteht eine Aussage, die eine diagnostische oder therapeutische Entscheidung nahelegt (Klasse, Ampel, Priorität, Intervall)?
- Wenn ja: nicht bauen oder vorher regulatorisch klären (Zweckbestimmung, ggf. Klasse IIa nach Regel 11).
