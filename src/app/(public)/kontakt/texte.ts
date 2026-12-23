/** Texte des Kontaktformulars (/kontakt) – an einer Stelle, damit Seite, Server Action und Tests dieselben Sätze nutzen. */

export const KONTAKT_TITLE = "Testzugang oder Demo anfragen";
export const KONTAKT_DESCRIPTION =
  "Testzugang für PodoHero anfragen, eine Vorführung per Video (20 Minuten) vereinbaren oder um Rückruf bitten – direkt bei uns, ohne Fremddienste.";
export const KONTAKT_H1 = "Testzugang anfragen";
export const KONTAKT_INTRO =
  "Wir schalten Praxen derzeit schrittweise frei. Schreiben Sie uns kurz, wie Ihre Praxis arbeitet – wir melden uns mit Ihrem Zugang oder einem Termin für eine kurze Vorführung per Video.";
export const KONTAKT_PILOT =
  "PodoHero befindet sich in der Pilotphase: Testzugänge sind für erfundene Testdaten gedacht, nicht für echte Patientendaten.";

export const KONTAKT_SUBMIT = "Anfrage senden";
export const KONTAKT_OK_TITLE = "Danke – Ihre Anfrage ist angekommen.";
export const KONTAKT_OK = "Wir melden uns per E-Mail bei Ihnen. Sie müssen nichts weiter tun.";
export const KONTAKT_FIELDS = "Bitte prüfen Sie die markierten Felder.";
export const KONTAKT_TIMING = "Das Formular wurde sehr schnell abgeschickt oder war lange geöffnet. Bitte senden Sie es noch einmal ab.";
export const KONTAKT_LIMIT = "Von Ihrem Anschluss kamen gerade viele Anfragen. Bitte versuchen Sie es in einer Stunde noch einmal.";
export const KONTAKT_FAIL =
  "Ihre Anfrage konnte gerade nicht angenommen werden. Bitte versuchen Sie es später noch einmal oder nutzen Sie die Kontaktdaten im Impressum.";

/** Kurzer Datenschutzhinweis unter dem Formular (Art. 13 DSGVO); ausführlich: Datenschutzerklärung, Abschnitt 6 */
export const KONTAKT_PRIVACY = [
  "Verantwortlich ist der im Impressum genannte Betreiber von PodoHero.",
  "Wir verwenden Ihre Angaben, um Ihre Anfrage zu beantworten und einen Testzugang oder eine Vorführung vorzubereiten (Art. 6 Abs. 1 lit. b DSGVO). Praxisname, Name, E-Mail-Adresse und Ihr Wunsch sind dafür nötig, alle anderen Angaben sind freiwillig.",
  "Eine Telefonnummer nutzen wir nur für den gewünschten Rückruf oder für Rückfragen zu dieser Anfrage, nicht für Werbeanrufe.",
  "Neuigkeiten per E-Mail erhalten Sie nur, wenn Sie das Kästchen ankreuzen (Art. 6 Abs. 1 lit. a DSGVO). Diese Einwilligung können Sie jederzeit widerrufen.",
  "Wir speichern Ihre Anfrage höchstens 12 Monate und löschen sie dann automatisch. Haben Sie in Neuigkeiten eingewilligt, speichern wir sie bis 24 Monate nach Ihrer letzten Anfrage, Antwort oder Einwilligung. Kommt ein Vertrag zustande, gelten dessen Fristen.",
] as const;
