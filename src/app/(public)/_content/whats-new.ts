/**
 * Öffentliche Seite „Was ist neu“: von Hand ausgewählte und für Außenstehende (Sie-Form) formulierte Neuerungen aus
 * src/content/changelog.ts. Bewusst keine automatische Übernahme: Der Changelog duzt, verweist auf App-Seiten und enthält
 * Einträge nur für den Betreiber. Nur aufnehmen, was auf main ist; Kasse nur mit TSE-Hinweis, Schnittstellen mit „Testmodus“.
 */
export type NewsItem = {
  /** Eintrag im Changelog, aus dem der Text stammt (Test: muss existieren und darf nicht „platform“ sein) */
  source: string;
  title: string;
  text: string;
  link?: { href: string; label: string };
};

export const WHATS_NEW: readonly { month: string; label: string; items: readonly NewsItem[] }[] = [
  {
    month: "2026-12",
    label: "Dezember 2026",
    items: [
      { source: "2026-12-23-d", title: "Folgetermin nach der Doku", text: "Nach dem Speichern einer Behandlung schlägt PodoHero den nächsten Termin vor: aus dem Wunsch-Intervall der Akte oder der Frequenz der Verordnung, sonst nach 6 Wochen.", link: { href: "/funktionen/terminplaner", label: "Terminplaner" } },
      { source: "2026-12-23-d", title: "Eigene Textbausteine", text: "Formulierungen, die Sie oft brauchen, legen Sie einmal an und fügen sie in der Doku ein. PodoHero bringt keine fertigen medizinischen Texte mit.", link: { href: "/funktionen/dokumentation", label: "Dokumentation" } },
      { source: "2026-12-23-d", title: "Terminzettel und Kalenderdatei", text: "Zum Mitgeben als Ausdruck oder als .ics-Datei. Darauf stehen nur Name, Datum, Uhrzeit und Praxis, keine Leistung." },
      { source: "2026-12-23-d", title: "Aufgaben mit Fälligkeit", text: "Aufgaben erscheinen auf der Startseite „Heute“ und lassen sich mit einer Akte verknüpfen." },
      { source: "2026-12-23-b", title: "Zuzahlung ab 2027", text: "Ab 01.01.2027 rechnet PodoHero mit 15 € statt 10 € je Verordnung. Maßgeblich ist der erste Behandlungstag.", link: { href: "/funktionen/verordnungen", label: "GKV-Verordnungen" } },
      { source: "2026-12-23", title: "IWGDF-Risikoklasse", text: "Die Einstufung trägt die Fachkraft selbst ein; die Leitlinien-Tabelle steht zum Nachschlagen daneben, die Software schlägt nichts vor." },
    ],
  },
  {
    month: "2026-11",
    label: "November 2026",
    items: [
      { source: "2026-11-13-z", title: "Termine ziehen, Farben, Sperrzeiten", text: "Termine verschieben Sie per Ziehen, jede Behandler:in hat eine Farbe, und Pausen oder Schulungen tragen Sie als Sperrzeit ein." },
      { source: "2026-11-13-l", title: "Freie Termine finden", text: "PodoHero zeigt die nächsten freien Zeiten passend zu Leistung, Dauer und Behandler:in." },
      { source: "2026-11-13-o", title: "Mahnwesen", text: "Zahlungserinnerung, erste und zweite Mahnung als PDF, mit Fristen je Stufe. Mahngebühren stehen anfangs auf 0 €." },
      { source: "2026-11-13-j", title: "iPad an Patient:innen übergeben", text: "Für die Anamnese geben Sie das iPad aus der Hand. Die übrigen Praxisdaten bleiben gesperrt, zurück geht es nur mit PIN oder Passwort." },
      { source: "2026-11-09-g", title: "Touren und Fahrtenbuch", text: "Hausbesuche als Tour planen; die Kilometer landen mit „Ich fahre los“ im Fahrtenbuch.", link: { href: "/funktionen/mobile-podologie", label: "Hausbesuch & Pflegeheim" } },
    ],
  },
];
