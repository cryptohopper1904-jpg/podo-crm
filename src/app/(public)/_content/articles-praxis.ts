/**
 * Artikel zu Telematikinfrastruktur, Kassenabrechnung, Zuzahlung, Nagelspange und Gründung.
 * Regeln wie in articles.ts: nur belegte Aussagen, Quellen am 24.12.2026 abgerufen; Beträge und Fristen vor Änderungen
 * neu prüfen und mit docs/GKV.md abgleichen.
 */
import { G, HEILM_RL, PODOLOGY_ADMISSION, PODOLOGY_BRACE, PODOLOGY_CONTRACT, PODOLOGY_PRICES } from "./article-sources";
import type { Article } from "./articles";

const DATE = "2026-12-24";
const CONTRACT = { label: "GKV-Spitzenverband – Vertrag nach § 125 Abs. 1 SGB V Podologie (Lesefassung, PDF)", url: PODOLOGY_CONTRACT };
const PRICES = { label: "GKV-Spitzenverband – Anlage 2 zum Vertrag: Vergütung (PDF)", url: PODOLOGY_PRICES };

export const PRACTICE_ARTICLES: Article[] = [
  {
    slug: "ti-anbindung-podologie",
    title: "TI-Anbindung für Podologie-Praxen: Frist, Bausteine, Pauschale",
    seoTitle: "TI-Anbindung Podologie: Frist 1. Oktober 2027",
    description: "Bis wann Podologie-Praxen an die Telematikinfrastruktur müssen, welche Karten und Geräte nötig sind und wie die TI-Pauschale funktioniert.",
    summary:
      "Podologie-Praxen mit Kassenzulassung müssen bis zum 1. Oktober 2027 an die Telematikinfrastruktur (TI) angeschlossen sein (§ 360 Abs. 8 SGB V). Nötig sind Praxisausweis (SMC-B), Heilberufsausweis (eHBA), Kartenterminal und ein Zugang über Konnektor oder TI-Gateway. Die Krankenkassen beteiligen sich mit einer monatlichen Pauschale.",
    faq: [
      ["Bis wann muss eine Podologie-Praxis an die TI angeschlossen sein?", "Bis zum 1. Oktober 2027. Das steht in § 360 Abs. 8 SGB V für alle Heilmittelerbringer. Das Bundesgesundheitsministerium kann die Frist per Verordnung verlängern (Abs. 15); das ist bisher nicht geschehen (Stand 24.12.2026)."],
      ["Gibt es die elektronische Heilmittelverordnung schon?", "Nach geltendem Gesetz müssen Ärztinnen und Ärzte Heilmittel ab dem 1. Januar 2027 elektronisch verordnen, außer es ist technisch nicht möglich. Ein Gesetzentwurf der Bundesregierung will diesen Start auf den 1. Juni 2029 verschieben; er ist noch nicht beschlossen (Stand 24.12.2026). Rechnen Sie vorerst weiter mit Papierverordnungen."],
      ["Wer bekommt die TI-Pauschale?", "Zugelassene Heilmittelpraxen, die den Anschluss und die nötigen Komponenten nachweisen. Der Antrag läuft über das Antragsportal des GKV-Spitzenverbands. Die Pauschale wird monatlich berechnet und vierteljährlich ausgezahlt."],
      ["Ist PodoHero ein TI-Produkt?", "Nein. PodoHero ist kein zugelassenes TI-Produkt und ersetzt weder Konnektor noch Kartenterminal. Vorbereitet sind ein KIM-Postfach und der Import einer eVerordnung als Datei; beides ist noch nicht mit einer echten TI-Umgebung getestet."],
    ],
    related: ["podologie-praxis-gruenden", "gkv-abrechnung-podologie-abrechnungszentrum-oder-direkt", "verordnung-df-nf-qf-praxissoftware"],
    published: DATE,
    modified: DATE,
    minutes: 5,
    topic: "Telematikinfrastruktur",
    intro:
      "Die Telematikinfrastruktur ist das geschützte Netz des Gesundheitswesens. Darüber laufen zum Beispiel E-Rezept, elektronische Patientenakte und KIM, der sichere Mailversand zwischen Praxen, Kliniken und Kassen. Heilmittelpraxen kommen jetzt dazu.",
    sections: [
      {
        heading: "Welche Fristen gelten",
        list: [
          "1. Januar 2027: Ärztinnen und Ärzte müssen Heilmittel elektronisch verordnen, soweit das technisch möglich ist (§ 360 Abs. 7 SGB V).",
          "1. Oktober 2027: Heilmittelpraxen müssen an die TI angeschlossen sein (§ 360 Abs. 8 SGB V).",
          "Im Gesetzgebungsverfahren: Der Entwurf auf Bundestagsdrucksache 21/8279 (§ 360 Abs. 7 im Entwurf) würde den Start der elektronischen Heilmittelverordnung auf den 1. Juni 2029 verschieben. Die Anschlussfrist für Heilmittelpraxen bleibt darin beim 1. Oktober 2027. Beschlossen ist er noch nicht (Stand 24.12.2026).",
        ],
        links: [{ href: "https://www.bundesgesundheitsministerium.de/service/gesetze-und-verordnungen/detail/gedig", label: "Stand des Gesetzes beim Bundesgesundheitsministerium" }],
      },
      {
        heading: "Was Ihre Praxis dafür braucht",
        list: [
          "eHBA: persönlicher elektronischer Heilberufsausweis. Er wird über das elektronische Gesundheitsberuferegister (eGBR) beantragt.",
          "SMC-B: Ausweis der Praxis für die TI, ebenfalls über das eGBR.",
          "Zugang zur TI: ein Konnektor in der Praxis oder ein TI-Gateway, also der Zugang über ein Rechenzentrum.",
          "E-Health-Kartenterminal, in dem die Karten stecken.",
          "KIM-Adresse bei einem zugelassenen Anbieter.",
        ],
      },
      {
        heading: "Eine sinnvolle Reihenfolge",
        ordered: true,
        list: [
          "eHBA beim eGBR beantragen. Berufsurkunde bereithalten.",
          "SMC-B für die Praxis beantragen.",
          "Angebote für den Zugang vergleichen: Konnektor oder TI-Gateway, Kartenterminal, KIM, Einrichtung und laufende Kosten.",
          "Mit dem Anbieter Ihrer Praxissoftware klären, was die Software mit der TI schon kann.",
          "Einrichten, testen und danach die Pauschale beantragen.",
        ],
        after: ["Nehmen Sie sich dafür mehrere Monate Zeit und warten Sie nicht bis zum Sommer 2027."],
      },
      {
        heading: "Was die Krankenkassen zahlen",
        paragraphs: [
          "Rechtsgrundlage ist § 380 SGB V. Die Praxis stellt den Antrag über das Antragsportal des GKV-Spitzenverbands. Für die Podologie gilt als Frist grundsätzlich das Ende des Quartals, das auf den Monat des Anschlusses folgt. Die Pauschale wird je Monat berechnet und alle drei Monate ausgezahlt.",
          "Voll ausgezahlt wird nur, wenn alle geforderten Anwendungen vorhanden sind. Fehlt eine, halbiert sich die Pauschale. Fehlen zwei oder besteht kein Anschluss, gibt es nichts. Wer Nachweise zu spät einreicht, bekommt für die Zeit davor kein Geld nachgezahlt. Die aktuellen Beträge stehen in den Informationen der Kassen.",
        ],
        links: [{ href: "https://www.aok.de/gp/e-health/telematikinfrastruktur-heilmittelbereich", label: "AOK: Fragen und Antworten zur TI im Heilmittelbereich" }],
      },
      {
        heading: "Was PodoHero kann und was nicht",
        paragraphs: [
          "PodoHero ist kein zugelassenes TI-Produkt. Die Karten, das Terminal und den Zugang beziehen Sie bei einem TI-Anbieter.",
          "Vorbereitet ist ein KIM-Postfach im Posteingang. Es arbeitet mit dem KIM-Modul Ihres Anbieters zusammen, wenn dieses über das Internet erreichbar ist. Eine eVerordnung lässt sich als Datei einlesen; der Abruf aus der TI ist nicht enthalten. Beides haben wir noch nicht mit einer echten TI-Umgebung getestet.",
        ],
        links: [
          { href: "/funktionen/verordnungen", label: "GKV-Verordnungen in PodoHero" },
          { href: "/sicherheit", label: "Schnittstellen und ihr Stand" },
        ],
      },
    ],
    sources: [
      { label: "§ 360 SGB V – Elektronische Verordnungen und Anschlussfristen", url: G("sgb_5/__360.html") },
      { label: "§ 380 SGB V – Finanzierung der TI-Kosten bei Heilmittelerbringern und weiteren Berufen", url: G("sgb_5/__380.html") },
      { label: "Bundestag – Gesetzentwurf, Drucksache 21/8279 (PDF)", url: "https://dserver.bundestag.de/btd/21/082/2108279.pdf" },
      { label: "AOK – Telematikinfrastruktur im Heilmittelbereich", url: "https://www.aok.de/gp/e-health/telematikinfrastruktur-heilmittelbereich" },
      { label: "AOK – Was ändert sich 2027 im Heilmittelbereich?", url: "https://www.aok.de/gp/news-heilmittel/newsdetail/was-aendert-sich-2027-im-heilmittelbereich" },
      { label: "gematik – Checkliste TI-Anbindung für Heilmittelerbringer (PDF)", url: "https://www.gematik.de/media/gematik/Medien/Sektoren/Dokumente/gematik_Checkliste_TI-Anbindung_Heilmittelerbringer_BF.pdf" },
    ],
    feature: { href: "/funktionen/verordnungen", label: "GKV-Verordnungen in PodoHero" },
    legal: true,
  },
  {
    slug: "gkv-abrechnung-podologie-abrechnungszentrum-oder-direkt",
    title: "Mit Krankenkassen abrechnen: Abrechnungszentrum oder direkt?",
    seoTitle: "GKV-Abrechnung Podologie: Zentrum oder direkt?",
    description: "Wie Podologie-Praxen mit Krankenkassen abrechnen: Unterschiede zwischen Abrechnungszentrum und Direktabrechnung, Fristen, Belege und Kürzungen.",
    summary:
      "Beide Wege sind erlaubt. In beiden Fällen gehen die Abrechnungsdaten elektronisch und die Papierverordnungen im Original an die Annahmestellen der Kassen. Ein Abrechnungszentrum nimmt der Praxis die Technik ab und kostet Gebühren; wer direkt abrechnet, braucht eine passende Software und die Zulassung zum Datenaustausch. Verantwortlich bleibt immer die Praxis.",
    faq: [
      ["Darf eine Podologie-Praxis selbst mit den Krankenkassen abrechnen?", "Ja. Voraussetzung sind die Zulassung nach § 124 SGB V, ein Institutionskennzeichen und Abrechnungsdaten in dem Format, das die Richtlinien nach § 302 SGB V vorgeben. Eine Papierrechnung allein genügt nicht."],
      ["Wie lange kann ich eine Verordnung abrechnen?", "Neun Kalendermonate, gerechnet vom Ende des Monats, in dem die Leistungen abgeschlossen wurden. Es zählt, wann die vollständigen Unterlagen bei der Annahmestelle eingehen. Danach besteht kein Anspruch mehr (§ 18 Abs. 5 des Podologie-Vertrags)."],
      ["Wann zahlt die Krankenkasse?", "21 Kalendertage nach Eingang der vollständigen Unterlagen ist die Rechnung fällig (§ 18 Abs. 14 des Vertrags). Mit einem Abrechnungszentrum gilt, was Sie mit dem Zentrum vereinbart haben."],
      ["Haftet das Abrechnungszentrum für Fehler?", "Gegenüber den Kassen bleibt die Praxis dafür verantwortlich, dass gesetzliche und vertragliche Regeln eingehalten werden (§ 18 Abs. 15 des Vertrags). Was das Zentrum prüft und wofür es einsteht, regelt Ihr Vertrag mit dem Zentrum."],
    ],
    related: ["zuzahlung-heilmittel-2027-podologie", "verordnung-df-nf-qf-praxissoftware", "nagelkorrekturspange-verordnen-und-abrechnen"],
    published: DATE,
    modified: DATE,
    minutes: 6,
    topic: "Abrechnung",
    intro:
      "Podologische Leistungen auf Verordnung rechnet die Praxis mit der Krankenkasse ab, nicht mit der behandelten Person. Wie das geht, steht in § 302 SGB V und im bundesweiten Podologie-Vertrag. Die Entscheidung für ein Zentrum oder die Direktabrechnung ist vor allem eine Frage von Zeit, Technik und Kosten.",
    sections: [
      {
        heading: "Was für beide Wege gilt",
        list: [
          "Institutionskennzeichen (IK): Ohne gültiges IK weisen die Kassen die Rechnung ab. Es wird bei der ARGE·IK beantragt. Auf das dort hinterlegte Konto zahlen die Kassen, halten Sie es also aktuell.",
          "Elektronische Daten: Können die Daten nicht maschinell verarbeitet werden und liegt das an der Praxis, wird die Rechnung pauschal um 5 % gekürzt.",
          "Belege: Zur Abrechnung gehören die Originalverordnungen mit den Unterschriften für jede Behandlung.",
          "Rhythmus: bis zu zweimal im Monat, für abgeschlossene oder beendete Verordnungen. Nach drei Behandlungseinheiten ist eine Zwischenrechnung möglich.",
          "Prüfung: Die Kassen können innerhalb von neun Kalendermonaten beanstanden. Ein Widerspruch muss ebenfalls innerhalb von neun Monaten kommen, sonst gilt die Beanstandung als anerkannt.",
        ],
        links: [{ href: "https://www.dguv.de/arge-ik/index.jsp", label: "Institutionskennzeichen bei der ARGE·IK" }],
      },
      {
        heading: "Abrechnen über ein Abrechnungszentrum",
        paragraphs: [
          "Die Praxis gibt Verordnungen und Daten an das Zentrum. Es erstellt die Abrechnungsdateien, sendet sie an die Annahmestellen und bearbeitet je nach Vertrag auch Rückfragen und Absetzungen.",
          "Beginn, Ende oder Wechsel müssen Sie den Kassen unverzüglich mitteilen, ebenso eine Inkasso-Vollmacht. Mit dieser Vollmacht zahlt die Kasse an das Zentrum und hat damit ihre Schuld erfüllt. Prüfen Sie deshalb, wie Ihr Geld beim Zentrum abgesichert ist.",
        ],
        list: [
          "Welche Gebühr fällt an: Anteil am Umsatz, Betrag je Verordnung, Mindestbetrag?",
          "Wann wird ausgezahlt und was kostet eine Vorauszahlung?",
          "Welche Prüfungen macht das Zentrum vor dem Versand?",
          "Wer bearbeitet Absetzungen und in welcher Frist?",
          "Welche Dateien kann das Zentrum aus Ihrer Praxissoftware übernehmen?",
          "Wie lange läuft der Vertrag?",
        ],
      },
      {
        heading: "Direkt mit den Kassen abrechnen",
        paragraphs: [
          "Hier erzeugt die Praxis die Abrechnungsdateien selbst, verschlüsselt sie, sendet sie an die Datenannahmestellen und schickt die Papierbelege an die Belegannahmestellen. Vor dem Echtbetrieb steht ein Testlauf mit den Annahmestellen. Technische Vorgaben und Schlüssel veröffentlicht der GKV-Spitzenverband.",
          "Dafür entfallen die Gebühren des Zentrums. Dagegen stehen Kosten für Software und Zertifikat und die Zeit für Fehlermeldungen, Zahlungseingänge und Absetzungen.",
        ],
        links: [{ href: "https://www.gkv-datenaustausch.de/leistungserbringer/sonstige_leistungserbringer/sonstige_leistungserbringer.jsp", label: "Technische Vorgaben zum Datenaustausch" }],
      },
      {
        heading: "Welcher Weg passt?",
        list: [
          "Für ein Zentrum spricht: wenig Zeit für Verwaltung, neue Praxis, kleines Team, niemand möchte sich um den Datenaustausch kümmern.",
          "Für die Direktabrechnung spricht: viele Verordnungen im Monat, jemand im Team ist fest dafür zuständig, die Software beherrscht das Verfahren vollständig.",
          "Rechnen Sie mit Ihren eigenen Zahlen: Gebühr des Zentrums im Jahr gegen Softwarekosten und Arbeitszeit.",
        ],
      },
      {
        heading: "Was PodoHero kann und was nicht",
        paragraphs: [
          "PodoHero prüft Verordnungen auf Fristen, Mengen und fehlende Angaben und stellt abrechnungsreife Verordnungen als Paket mit Daten und PDF-Nachweisen für Ihr Abrechnungszentrum zusammen. Das Format ist neutral; eine feste Partneranbindung gibt es noch nicht. Klären Sie bitte vorab mit Ihrem Zentrum, ob es das Paket übernimmt. Die Papierverordnungen gehen weiterhin dorthin.",
          "Direkt mit den Kassen abrechnen können Sie mit PodoHero noch nicht. Ein Prüflauf und eine Testdatei sind eingebaut, ein Versand nicht.",
        ],
        links: [
          { href: "/funktionen/verordnungen", label: "Verordnungen prüfen und übergeben" },
          { href: "/wissen/zuzahlung-heilmittel-2027-podologie", label: "Zuzahlung ab 2027" },
        ],
      },
    ],
    sources: [
      CONTRACT,
      { label: "§ 302 SGB V – Abrechnung der sonstigen Leistungserbringer", url: G("sgb_5/__302.html") },
      { label: "§ 303 SGB V – Ergänzende Regelungen (Kürzung bis 5 %)", url: G("sgb_5/__303.html") },
      { label: "§ 124 SGB V – Zulassung", url: G("sgb_5/__124.html") },
      { label: "GKV-Datenaustausch – Sonstige Leistungserbringer", url: "https://www.gkv-datenaustausch.de/leistungserbringer/sonstige_leistungserbringer/sonstige_leistungserbringer.jsp" },
      { label: "DGUV – ARGE·IK, Institutionskennzeichen", url: "https://www.dguv.de/arge-ik/index.jsp" },
    ],
    feature: { href: "/funktionen/verordnungen", label: "Verordnungen in PodoHero" },
    legal: true,
  },
  {
    slug: "zuzahlung-heilmittel-2027-podologie",
    title: "Zuzahlung ab 2027: 15 Euro je Verordnung in der Podologie",
    seoTitle: "Zuzahlung ab 2027 in der Podologie: 15 € je VO",
    description: "Ab 1. Januar 2027 zahlen gesetzlich Versicherte 10 % der Kosten plus 15 € je Verordnung. Welcher Tag zählt, mit Beispielen für den Jahreswechsel.",
    summary:
      "Ab dem 1. Januar 2027 beträgt die Zuzahlung für Heilmittel 10 % der Kosten plus 15 Euro je Verordnung; bisher waren es 10 Euro (§ 61 SGB V). Welcher Betrag je Verordnung gilt, richtet sich nach dem ersten Behandlungstag, nicht nach dem Ausstellungsdatum.",
    faq: [
      ["Die Verordnung ist vom Dezember 2026, die Behandlung beginnt im Januar 2027. Was gilt?", "15 Euro. Der Podologie-Vertrag stellt für den Betrag je Verordnung auf den ersten Behandlungstag ab (§ 8 Abs. 2). Eine eigene Übergangsregel haben wir weder im Gesetz noch im Vertrag gefunden."],
      ["Die Behandlung hat schon 2026 begonnen und läuft 2027 weiter. Muss nachgezahlt werden?", "Nein, der Betrag je Verordnung bleibt bei 10 Euro, weil der erste Behandlungstag 2026 lag. Die 10 % richten sich nach dem Tag der jeweiligen Behandlung."],
      ["Wer muss nichts zuzahlen?", "Versicherte unter 18 Jahren und alle, die eine gültige Befreiungsbescheinigung ihrer Krankenkasse vorlegen. Eine Befreiung gilt für ein Kalenderjahr: Prüfen Sie sie bei laufenden Verordnungen zum Jahreswechsel neu."],
      ["Was mache ich, wenn jemand nicht zahlt?", "Fordern Sie nach dem Ende der Behandlungsserie gesondert schriftlich zur Zahlung auf. Zahlt die Person trotzdem nicht, zieht die Krankenkasse den Betrag ein (§ 43c SGB V, § 8 Abs. 2 des Vertrags)."],
    ],
    related: ["gkv-abrechnung-podologie-abrechnungszentrum-oder-direkt", "sammelrechnung-und-quittung-podologie", "nagelkorrekturspange-verordnen-und-abrechnen"],
    published: DATE,
    modified: DATE,
    minutes: 4,
    topic: "Abrechnung",
    intro:
      "Die Zuzahlung zieht die Praxis ein und verrechnet sie mit der Krankenkasse. Zum Jahreswechsel ändert sich der feste Betrag je Verordnung. Das betrifft vor allem Verordnungen, die im Dezember ausgestellt wurden.",
    sections: [
      {
        heading: "Was sich ändert",
        list: [
          "Bis 31. Dezember 2026: 10 % der Kosten plus 10 Euro je Verordnung.",
          "Ab 1. Januar 2027: 10 % der Kosten plus 15 Euro je Verordnung.",
          "Unverändert: Mehr als die tatsächlichen Kosten der Behandlung darf die Zuzahlung nicht betragen.",
        ],
        paragraphs: ["Grundlage ist das GKV-Beitragssatzstabilisierungsgesetz vom 24. Juli 2026 (Bundesgesetzblatt 2026 I Nr. 228)."],
      },
      {
        heading: "Welcher Tag entscheidet",
        list: [
          "Der Betrag je Verordnung richtet sich nach dem ersten Behandlungstag.",
          "Die 10 % richten sich nach dem Tag der jeweiligen Behandlung.",
          "Beispiel 1: Verordnung vom 22. Dezember 2026, erste Behandlung am 4. Januar 2027: 15 Euro.",
          "Beispiel 2: Verordnung vom 14. Dezember 2026, erste Behandlung am 29. Dezember 2026, weitere Termine 2027: 10 Euro.",
        ],
      },
      {
        heading: "Rechenbeispiel",
        paragraphs: [
          "Sechs große podologische Behandlungen (Position 78020) zu je 51,92 Euro, alle Termine 2027, keine Befreiung. Die Vergütungsliste nennt je Behandlung 5,19 Euro Zuzahlung. Das sind 31,14 Euro, dazu 15 Euro für die Verordnung: zusammen 46,14 Euro. Nach der alten Regel wären es 41,14 Euro gewesen.",
          "Befundungen und Hausbesuche kommen gegebenenfalls dazu. Der Preis gilt seit 1. Juli 2026 (Anlage 2 zum Podologie-Vertrag, abgerufen am 24.12.2026).",
        ],
      },
      {
        heading: "Checkliste für den Jahreswechsel",
        ordered: true,
        list: [
          "Offene Verordnungen heraussuchen, bei denen noch keine Behandlung stattgefunden hat.",
          "Patient:innen mit erstem Termin 2027 über den neuen Betrag informieren.",
          "Neue Befreiungsbescheinigungen für 2027 vorlegen lassen.",
          "Aushang, Preisliste und Textvorlagen anpassen.",
          "Prüfen, ob Ihre Software nach dem ersten Behandlungstag rechnet und nicht nach dem Verordnungsdatum.",
          "Für jede Zuzahlung eine Quittung ausstellen (§ 61 SGB V).",
        ],
      },
      {
        heading: "So rechnet PodoHero",
        paragraphs: [
          "PodoHero ermittelt den Betrag nach dem ersten Behandlungstag und die 10 % je Behandlung, begrenzt auf die Kosten. Befreiungen und das Alter werden berücksichtigt. Solange im Jahr 2026 der Beginn einer Verordnung noch offen ist und er ins neue Jahr fallen kann, weist die Akte auf die 15 Euro hin. Eine Zuzahlungsquittung lässt sich erstellen. Für Bareinnahmen im Echtbetrieb ist sie erst mit TSE-Anbindung geeignet, und die ist noch nicht freigeschaltet.",
        ],
        links: [
          { href: "/funktionen/verordnungen", label: "Zuzahlung und Verordnungen in PodoHero" },
          { href: "/wissen/gkv-abrechnung-podologie-abrechnungszentrum-oder-direkt", label: "Mit Krankenkassen abrechnen" },
        ],
      },
    ],
    sources: [
      { label: "Bundesgesetzblatt 2026 I Nr. 228 – GKV-Beitragssatzstabilisierungsgesetz", url: "https://www.recht.bund.de/bgbl/1/2026/228/VO.html" },
      { label: "§ 61 SGB V – Zuzahlungen", url: G("sgb_5/__61.html") },
      { label: "§ 62 SGB V – Belastungsgrenze (Befreiung)", url: G("sgb_5/__62.html") },
      { label: "§ 32 SGB V – Heilmittel (Zuzahlung ab 18 Jahren)", url: G("sgb_5/__32.html") },
      { label: "§ 43c SGB V – Zahlungsweg", url: G("sgb_5/__43c.html") },
      CONTRACT,
      PRICES,
      { label: "AOK – Was ändert sich 2027 im Heilmittelbereich?", url: "https://www.aok.de/gp/news-heilmittel/newsdetail/was-aendert-sich-2027-im-heilmittelbereich" },
    ],
    feature: { href: "/funktionen/verordnungen", label: "Zuzahlung in PodoHero" },
    legal: true,
  },
  {
    slug: "nagelkorrekturspange-verordnen-und-abrechnen",
    title: "Nagelkorrekturspange verordnen und abrechnen: UI1 und UI2",
    seoTitle: "Nagelkorrekturspange abrechnen: UI1 und UI2",
    description: "Nagelspange auf Kassenrezept: Unterschied UI1 und UI2, Mengen, Angaben auf der Verordnung, Fotodokumentation und Positionsnummern mit Preisen.",
    summary:
      "Die Krankenkasse zahlt eine Nagelspangenbehandlung bei eingewachsenem Zehennagel. UI1 steht für Stadium 1 mit bis zu 8 Einheiten je Verordnung, UI2 für Stadium 2 und 3 mit bis zu 4 Einheiten. Jeder Nagel braucht eine eigene Verordnung; bei UI2 sind Fotos vorgeschrieben.",
    faq: [
      ["Was ist der Unterschied zwischen UI1 und UI2?", "UI1 steht für einen eingewachsenen Zehennagel im Stadium 1, UI2 für Stadium 2 oder 3 mit entzündetem Gewebe. Bei UI2 arbeitet die Podologin oder der Podologe eng mit der verordnenden Praxis zusammen und macht Fotos. Die Wundversorgung bleibt ärztliche Aufgabe."],
      ["Wie viele Einheiten darf eine Verordnung enthalten?", "Bei UI1 bis zu 8, bei UI2 bis zu 4. Als Orientierung gelten in beiden Gruppen 8 Einheiten insgesamt. Weitere Einheiten bei UI2 setzen eine erneute ärztliche Vorstellung voraus."],
      ["Reicht eine Verordnung für zwei Nägel?", "Nein. Für jeden behandelten Nagel ist eine eigene Verordnung nötig (§ 28 Heilmittel-Richtlinie)."],
      ["Wann sind Fotos Pflicht?", "Bei UI2 vor Beginn, bei einer Verschlechterung und nach Abschluss der Spangenbehandlung (§ 28a Heilmittel-Richtlinie). Bei UI1 schreibt die Richtlinie keine Fotos vor."],
    ],
    related: ["verordnung-df-nf-qf-praxissoftware", "zuzahlung-heilmittel-2027-podologie", "gkv-abrechnung-podologie-abrechnungszentrum-oder-direkt"],
    published: DATE,
    modified: DATE,
    minutes: 6,
    topic: "Verordnungen",
    intro:
      "Für Nagelspangen gelten eigene Diagnosegruppen, Mengen und Positionsnummern. Für Verordnungen ab dem 1. Oktober 2025 wurde das Abrechnungssystem umgestellt. Dieser Überblick beschreibt die neue Fassung.",
    sections: [
      {
        heading: "UI1 oder UI2: das Stadium entscheidet",
        list: [
          "UI1, Stadium 1: Der Nagel wächst ein, die Stelle beginnt sich zu entzünden.",
          "UI2, Stadium 2: Am Nagelrand hat sich neues, entzündetes Gewebe gebildet; es nässt und eitert.",
          "UI2, Stadium 3: Der Bereich ist chronisch entzündet, das Gewebe wächst bereits über den Nagel.",
        ],
        after: [
          "Das Stadium legt die Ärztin oder der Arzt fest. Gegen eine Spange können zum Beispiel Tumoren im Bereich des Nagels, ein sich ablösender Nagel (Onycholyse) oder abgestorbenes Gewebe sprechen.",
        ],
      },
      {
        heading: "Das sollte auf der Verordnung stehen",
        list: [
          "Diagnosegruppe UI1 oder UI2 und der ICD-10-Code L60.0 (eingewachsener Nagel). Ein anderer Code passt nicht zu UI1 und UI2.",
          "Heilmittel Nagelspangenbehandlung und die Zahl der Einheiten: höchstens 8 bei UI1, höchstens 4 bei UI2.",
          "Eine Verordnung je Nagel.",
          "Bei UI2: Ist ein Therapiebericht gewünscht, muss er angefordert sein. Nur dann ist er abrechenbar.",
          "Welcher Nagel behandelt wird, trägt die Podologie-Praxis selbst ein: auf der Rückseite im Feld „Begründung“, zum Beispiel „U1 links“ für den linken großen Zeh.",
        ],
      },
      {
        heading: "Ablauf der Behandlung",
        ordered: true,
        list: [
          "Erstbefundung, einmal zu Beginn der Behandlungsserie für diesen Nagel. Bei UI2 vor Beginn fotografieren.",
          "Spangensystem auswählen, Nagel vorbereiten, Spange anlegen.",
          "Kontrolle auf Sitz und Passform. Bei UI2 ist sie nach der ersten Anlage vorgeschrieben. Weitere Kontrollen, auch bei UI1, sind nur in Ausnahmefällen möglich, zum Beispiel bei Schmerzen. Den Grund dokumentieren.",
          "Nachregulieren oder erneuern. Zeigt der Folgetermin keinen Behandlungsbedarf, rechnen Sie eine Kontrolle ab statt einer Nachregulierung.",
          "Spange entfernen und abschließen. Bei UI2 wieder fotografieren.",
        ],
        after: [
          "Wird es bei UI2 schlechter, etwa durch offene Wunden, mehr Entzündung oder Eiter, informieren Sie unverzüglich die verordnende Praxis und weisen auf eine erneute ärztliche Vorstellung hin.",
        ],
      },
      {
        heading: "Positionsnummern und Preise seit 1. Juli 2026",
        list: [
          "78110 Erstbefundung klein: 28,63 €. Das ist der Regelfall (20 Minuten).",
          "78100 Erstbefundung groß: 57,52 €, nur bei Bedarf (45 Minuten), zum Beispiel bei mehreren Erkrankungen. Höchstens einmal je Person im Kalenderjahr.",
          "78610 Nagelspangenbehandlung: 57,20 €, bis zu zweimal am Tag.",
          "78620 Aufschlag für besonderen Aufwand: 17,33 €, bis zu zweimal je Termin, bei Kindern bis 14 Jahre oder im Stadium 2 und 3. Den Grund dokumentieren.",
          "78510 Kontrolle auf Sitz und Passform: 17,64 €. Pflicht nach der ersten Anlage bei UI2, sonst nur im begründeten und dokumentierten Ausnahmefall. Nicht mehr Kontrollen als verordnete Einheiten.",
          "78520 Abschluss und Entfernung der Spange: 26,59 €.",
          "78530 Therapiebericht UI2: 17,33 €, ohne Zuzahlung.",
        ],
        after: [
          "Nicht auf die verordneten Einheiten angerechnet werden Modellwechsel, Kontrolle, Fertigung der Spange und Aufschlag (§ 3b des Vertrags). Die Preise stammen aus Anlage 2 zum Podologie-Vertrag (abgerufen am 24.12.2026).",
          "Die Positionen 78210 bis 78400 gelten nur noch für Verordnungen bis zum 30. September 2025.",
        ],
      },
      {
        heading: "Was PodoHero prüft und was nicht",
        paragraphs: [
          "PodoHero kennt UI1 und UI2, prüft Höchstmengen und ob die Positionsnummern zu Diagnosegruppe und Verordnungsdatum passen. Zu jeder Spangenbehandlung fragt die Dokumentation ein Foto vor dem Setzen und zum Abschluss ab.",
          "Noch nicht abgebildet ist die Angabe des Nagels im Feld „Begründung“; bitte tragen Sie sie auf der Papierverordnung ein. Auch ob die Beschwerden zur Diagnosegruppe passen, prüft PodoHero bei UI nicht.",
        ],
        links: [
          { href: "/funktionen/verordnungen", label: "Verordnungen in PodoHero" },
          { href: "/funktionen/dokumentation", label: "Doku mit Fotos in PodoHero" },
        ],
      },
    ],
    sources: [
      { label: "G-BA – Heilmittel-Richtlinie, §§ 28 bis 28b und Heilmittelkatalog", url: HEILM_RL },
      { label: "Podologie-Vertrag, § 3b – Nagelspangenbehandlung (Lesefassung, PDF)", url: PODOLOGY_CONTRACT },
      { label: "GKV-Heilmittel – Anlage 1c: Leistungsbeschreibung Nagelspange (PDF)", url: PODOLOGY_BRACE },
      PRICES,
    ],
    feature: { href: "/funktionen/dokumentation", label: "Dokumentation in PodoHero" },
    legal: true,
  },
  {
    slug: "podologie-praxis-gruenden",
    title: "Podologie-Praxis gründen: Zulassung, Räume, Anmeldungen",
    seoTitle: "Podologie-Praxis gründen: Checkliste mit Quellen",
    description: "Podologie-Praxis eröffnen: Berufserlaubnis, Kassenzulassung, Anforderungen an Räume und Ausstattung, Anmeldungen und Fristen als Checkliste.",
    summary:
      "Wer eine Podologie-Praxis eröffnen will, braucht die Erlaubnis nach dem Podologengesetz. Für Kassenpatient:innen kommt die Zulassung nach § 124 SGB V dazu: mit einem geschlossenen Behandlungsraum von 8 m², Pflichtausstattung und Hygieneplan. Beim Finanzamt und bei der Unfallversicherung gelten kurze Meldefristen.",
    faq: [
      ["Wer darf sich Podologin oder Podologe nennen?", "Nur wer die Erlaubnis nach § 1 Podologengesetz hat. Die Ausbildung dauert in Vollzeit zwei Jahre, in Teilzeit höchstens vier. Wer die Bezeichnung ohne Erlaubnis führt, riskiert ein Bußgeld bis 2.500 Euro."],
      ["Brauche ich eine Kassenzulassung?", "Nur, wenn Sie Verordnungen gesetzlicher Krankenkassen annehmen möchten. Ohne Zulassung behandeln Sie Selbstzahler:innen. Auch dann gilt: Behandlungen, die zur Heilkunde zählen, setzen eine ärztliche Verordnung oder eine auf die Podologie beschränkte Heilpraktikererlaubnis voraus (Bundesverwaltungsgericht, Urteil vom 29.08.2024, 3 C 4.23)."],
      ["Wie groß muss der Behandlungsraum sein?", "Für die Kassenzulassung mindestens 8 m², mit festen Wänden und Tür. Die Deckenhöhe soll 2,40 m nicht unterschreiten (Anlage 5 zum Podologie-Vertrag)."],
      ["Wie lange muss die Praxis geöffnet sein?", "Wer zugelassen ist, muss mindestens 25 Stunden in der Woche für gesetzlich Versicherte da sein (§ 12 des Podologie-Vertrags)."],
    ],
    related: ["hygieneplan-podologie-checkliste", "ti-anbindung-podologie", "umsatzsteuer-podologie-paragraf-4-nr-14-ustg"],
    published: DATE,
    modified: DATE,
    minutes: 7,
    topic: "Gründung",
    intro:
      "Zwischen Mietvertrag und erster Behandlung liegen mehrere Schritte, die aufeinander aufbauen. Vor allem die Räume sollten Sie prüfen, bevor Sie unterschreiben. Diese Übersicht nennt die Pflichten mit Quelle.",
    sections: [
      {
        heading: "Die Schritte im Überblick",
        ordered: true,
        list: [
          "Berufserlaubnis nach dem Podologengesetz bereithalten.",
          "Entscheiden: mit Kassenzulassung oder nur Selbstzahler:innen? Heilkundliche Behandlungen brauchen auch bei Selbstzahler:innen eine ärztliche Verordnung oder die Heilpraktikererlaubnis für Podologie.",
          "Räume suchen und vor der Unterschrift mit Anlage 5 des Podologie-Vertrags vergleichen. Klären Sie mit Vermieter und Bauamt, ob eine Praxis dort erlaubt ist.",
          "Hygiene planen: Aufbereitung der Instrumente, Hygieneplan, Kontakt zum Gesundheitsamt.",
          "Ausstattung beschaffen und Geräteliste anlegen.",
          "Institutionskennzeichen bei der ARGE·IK beantragen.",
          "Kassenzulassung bei der zuständigen Arbeitsgemeinschaft beantragen.",
          "Finanzamt und Unfallversicherung informieren.",
          "Abrechnungsweg, Praxissoftware und Datenschutz klären.",
        ],
      },
      {
        heading: "Kassenzulassung: diese Unterlagen",
        list: [
          "Urkunde über die Berufsbezeichnung",
          "Mietvertrag oder Eigentumsnachweis",
          "Raumskizze mit Quadratmetern und Deckenhöhe je Raum",
          "Liste der Geräte und Einrichtung",
          "Bei Gesellschaften ein Registerauszug",
        ],
        after: [
          "Über die Zulassung entscheidet die Arbeitsgemeinschaft der Krankenkassen in Ihrem Land; sie darf die Praxis auch vor Ort prüfen. Wer selbst nicht ausgebildet ist, muss nachweisen, dass nur qualifizierte Kräfte behandeln. Änderungen, zum Beispiel ein Umzug, melden Sie mindestens 14 Kalendertage vorher.",
        ],
        links: [{ href: "https://www.gkv-heilmittel.de/", label: "Informationen zur Zulassung auf gkv-heilmittel.de" }],
      },
      {
        heading: "Räume und Ausstattung für die Zulassung",
        list: [
          "Praxis öffentlich zugänglich und von privaten Räumen getrennt",
          "Geschlossener Behandlungsraum mit mindestens 8 m², in der Regel kein Durchgangsraum",
          "Boden trittsicher (R9 oder höher), fugenarm und desinfizierbar",
          "Wände bis 1,80 m Höhe glatt und abwaschfest",
          "Handdesinfektion in jedem Behandlungsraum, Waschplatz dort oder in der Nähe",
          "Geeigneter Raum für die Aufbereitung der Instrumente",
          "Behandlungsstuhl, Leuchte und Motor mit Absaugung oder Nasstechnik",
          "Mindestens fünf sterilisierbare Instrumentensätze je Behandlungsraum",
          "Dampfsterilisator oder Vertrag mit einer Aufbereitungsstelle",
          "Hygieneplan, vom ganzen Team unterschrieben",
        ],
        after: ["Wer Hausbesuche macht, braucht zusätzlich einen mobilen Motor und einen Transportbehälter für benutzte Instrumente. Die vollständige Liste steht in Anlage 5."],
        links: [
          { href: PODOLOGY_ADMISSION, label: "Anlage 5: Zulassungsvoraussetzungen (PDF)" },
          { href: "/wissen/hygieneplan-podologie-checkliste", label: "Hygieneplan mit Checkliste zum Drucken" },
        ],
      },
      {
        heading: "Anmeldungen und Fristen",
        list: [
          "Finanzamt: Den Beginn der Tätigkeit innerhalb eines Monats mitteilen und den Fragebogen zur steuerlichen Erfassung elektronisch übermitteln (§ 138 AO).",
          "Unfallversicherung: Das Unternehmen binnen einer Woche nach Beginn beim zuständigen Träger melden (§ 192 SGB VII).",
          "Gesundheitsamt: Fragen Sie früh nach, was in Ihrem Bundesland für Anzeige und Begehung gilt.",
          "Steuerberatung: Klären Sie, ob Ihre Tätigkeit freiberuflich oder teilweise gewerblich ist und welche Leistungen umsatzsteuerfrei sind.",
          "Rentenversicherung: Lassen Sie prüfen, ob Sie als Selbstständige:r pflichtversichert sind.",
        ],
        links: [{ href: "/wissen/umsatzsteuer-podologie-paragraf-4-nr-14-ustg", label: "Umsatzsteuer in der Podologie" }],
      },
      {
        heading: "Früh mitplanen",
        list: [
          "Anschluss an die Telematikinfrastruktur bis 1. Oktober 2027",
          "Abrechnungszentrum oder Direktabrechnung",
          "Behandlungsdokumentation, zehn Jahre aufzubewahren (§ 630f BGB)",
        ],
        links: [
          { href: "/wissen/ti-anbindung-podologie", label: "TI-Anbindung für Podologie-Praxen" },
          { href: "/wissen/gkv-abrechnung-podologie-abrechnungszentrum-oder-direkt", label: "Mit Krankenkassen abrechnen" },
        ],
      },
      {
        heading: "Wobei PodoHero hilft",
        paragraphs: [
          "PodoHero deckt Termine, Behandlungsdoku, Verordnungsprüfung, Rechnungen und das Gerätebuch ab. Bei Zulassung, Anmeldungen und Finanzierung hilft die Software nicht.",
        ],
        links: [
          { href: "/funktionen", label: "Alle Funktionen" },
          { href: "/preise", label: "Tarife und Preise" },
        ],
      },
    ],
    sources: [
      { label: "Podologengesetz (PodG)", url: G("podg/BJNR332010001.html") },
      { label: "BVerwG, Urteil vom 29.08.2024, 3 C 4.23 – Heilpraktikererlaubnis Podologie (Landesanwaltschaft Bayern, PDF)", url: "https://www.anwaltschaft.bayern.de/media/themenbereiche/gewerbe_und_berufe/2025-01-10_heilpraktikererlaubnis.pdf" },
      { label: "§ 124 SGB V – Zulassung", url: G("sgb_5/__124.html") },
      CONTRACT,
      { label: "GKV-Heilmittel – Anlage 5: Zulassungsvoraussetzungen (PDF)", url: PODOLOGY_ADMISSION },
      { label: "§ 138 AO – Anzeigen über die Erwerbstätigkeit", url: G("ao_1977/__138.html") },
      { label: "§ 192 SGB VII – Mitteilungspflichten von Unternehmern", url: G("sgb_7/__192.html") },
      { label: "§ 630f BGB – Dokumentation der Behandlung", url: G("bgb/__630f.html") },
      { label: "DGUV – ARGE·IK, Institutionskennzeichen", url: "https://www.dguv.de/arge-ik/index.jsp" },
    ],
    feature: { href: "/funktionen", label: "Funktionen von PodoHero" },
    legal: true,
  },
];
