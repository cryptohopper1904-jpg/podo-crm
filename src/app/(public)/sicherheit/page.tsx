import { ScrollArea } from "@/components/scroll-area";
import { Badge, LinkButton } from "@/components/ui";
import { DemoDataNote, ScreenshotFrame } from "../_content/screenshot-frame";
import { SHOTS } from "../_content/screenshots";
import { pageMeta } from "../_content/site";
import { TrialButton } from "../_content/trial-cta";

export const metadata = pageMeta({
  title: "Datenschutz & Sicherheit der Praxissoftware",
  description: "Wie PodoHero Gesundheitsdaten schützt: Hosting bei Hetzner in Deutschland, Verschlüsselung, Mandantentrennung, Zugriffsprotokoll, 2FA, kein KI-Training.",
  path: "/sicherheit",
});

const MEASURES = [
  {
    title: "Hosting in Deutschland",
    text: "Die PodoHero-Cloud läuft bei Hetzner in Deutschland (Docker, PostgreSQL, automatisches HTTPS). Patienten- und Behandlungsdaten speichern wir nicht bei US-Cloud-Anbietern. Zahlungsdaten Ihres Abos verarbeitet Stripe (siehe Datenschutzerklärung). Optionale Schnittstellen (z. B. WhatsApp, Google-Bewertungen, KI-Telefon) übermitteln erst nach Ihrer Aktivierung die jeweils nötigen Daten an den gewählten Anbieter. Tägliche verschlüsselte Datensicherung, am Server 14 Tage aufbewahrt; zusätzlich Server-Sicherungen beim Hoster in Deutschland. An einem zweiten Standort (Deutschland), sobald eingerichtet, höchstens 30 Tage.",
  },
  {
    title: "Verschlüsselung",
    text: "Übertragung immer per TLS mit HSTS. Fotos, Audio und Dokumente werden vor dem Speichern mit AES-256-GCM verschlüsselt – mit eigenem Schlüssel je Praxis. Zugangsdaten zu Schnittstellen und 2FA-Geheimnisse sind ebenfalls verschlüsselt.",
  },
  {
    title: "Doppelte Mandantentrennung",
    text: "Jede Abfrage ist in der Anwendung auf die eigene Praxis beschränkt. Zusätzlich erzwingt PostgreSQL Row-Level-Security; die Anwendung verbindet sich mit einer Rolle ohne Sonderrechte. Automatische Tests prüfen, dass Praxis B keine Daten von Praxis A sieht.",
  },
  {
    title: "Unveränderbare Dokumentation",
    text: "Behandlungseinträge, Nachträge, Anamnesen, Einwilligungen und ausgestellte Rechnungen können über die Anwendung nicht nachträglich geändert werden (Datenbank-Trigger); gelöscht werden sie nur über die vorgesehenen Löschwege (Patientenlöschung nach Fristablauf, Löschung der Praxis). Eine Hash-Kette je Patient macht Manipulationen erkennbar.",
  },
  {
    title: "Zugriffsprotokoll",
    text: "Lesen und Schreiben von Akten und Fotos, Exporte, Anmeldungen und Einstellungsänderungen werden protokolliert. Das Protokoll ist ebenfalls unveränderbar und für Inhaber:innen einsehbar.",
  },
  {
    title: "Anmeldung & Zwei-Faktor",
    text: "Passwörter mit Argon2id, Sperre nach wiederholten Fehlversuchen, Zwei-Faktor-Anmeldung mit jeder Authenticator-App – Pflicht für Inhaber:innen; für alle Konten mit Zugriff auf Gesundheitsdaten nach unseren AGB vorgesehen und in den Einstellungen erzwingbar –, kurze Sitzungen mit sicherem Cookie.",
  },
  {
    title: "Rollen & Rechte",
    text: "Inhaber:in, Podolog:in, Empfang (sieht in der Akte keine Diagnosen, Befunde, Behandlungsdokumentation, Fotos, Anamnesen, Risiken und Allergien; sichtbar bleiben Stammdaten und Termine mit Notizen, Nachrichten, Rechnungen mit Leistungen sowie Fristen und Restmengen von Verordnungen), Azubi (mit Gegenzeichnung) und Steuerberatung (nur Finanzen). Der Betreiber greift in der Anwendung nur mit Ihrer zeitlich begrenzten Support-Freigabe auf Praxisdaten zu; jeder Zugriff steht im Protokoll. Als Betreiber des Servers hat er technisch Administratorzugang und ist vertraglich zur Verschwiegenheit nach § 203 StGB verpflichtet (AVV § 4).",
  },
  {
    title: "Kein KI-Training durch PodoHero",
    text: "Wir nutzen Ihre Daten nicht zum KI-Training (AGB § 7). KI-Funktionen sind standardmäßig aus. Für externe KI-Anbieter bestätigen Sie vor dem Einschalten den AVV mit Verschwiegenheitsverpflichtung nach § 203 StGB, die Verarbeitung in der EU bzw. im EWR (bei einem Drittland nur mit Garantien nach Art. 44 ff. DSGVO), den Ausschluss von Speicherung und Training sowie die Information Ihrer Patient:innen. Bei KI-Antwortvorschlägen und Sprachberichten entfernen wir bekannte Namen vor dem Versand, soweit technisch möglich. Fotos (Verordnung auslesen) und Sprachaufnahmen enthalten personenbezogene Daten und gehen nur nach Ihrer Aktivierung an den gewählten Anbieter mit AVV. Das KI-Telefon läuft über einen eigenen Vertrag der Praxis mit dem Telefonie-Anbieter; Echtbetrieb erst nach Prüfung von AVV und Datenübermittlung.",
  },
] as const;

const INTEGRATIONS: { name: string; state: "real" | "test" | "planned"; note: string }[] = [
  { name: "lexoffice (Belege)", state: "real", note: "Anbindung implementiert; aktiv erst mit Ihrem API-Schlüssel, bis dahin Testmodus" },
  { name: "SumUp (Kartenterminal, Zahlungslink)", state: "real", note: "Anbindung implementiert; aktiv erst mit Ihrem SumUp-Zugang, bis dahin Testmodus" },
  { name: "Doctolib", state: "test", note: "CSV-Import und Auswertung von Bestätigungsmails; keine Live-Schnittstelle" },
  { name: "E-Mail-Versand", state: "real", note: "Anbindung implementiert; aktiv erst mit Ihrem eigenen Praxis-Postfach (SMTP), bis dahin kein Versand" },
  { name: "SMS, WhatsApp", state: "test", note: "Testmodus; nur Organisatorisches, nur mit Einwilligung" },
  { name: "Google-Bewertungen", state: "test", note: "Testmodus bis zur API-Freigabe" },
  { name: "Sprachbericht (Transkription, KI)", state: "test", note: "standardmäßig aus; Sie wählen den Anbieter selbst und bestätigen AVV und Geheimhaltung" },
  { name: "Verordnung per Foto auslesen (KI)", state: "test", note: "standardmäßig aus; Sie wählen den Anbieter selbst und bestätigen AVV und Verarbeitung" },
  { name: "Kalender-Abo", state: "real", note: "Anbindung implementiert; aktiv erst, wenn Sie eine private Kalenderadresse eintragen. PodoHero liest nur" },
  { name: "KIM (Telematikinfrastruktur)", state: "test", note: "vorbereitet, noch nicht mit einer echten TI-Umgebung getestet; Anbieter wählen Sie selbst" },
  { name: "Kassen-TSE (fiskaly)", state: "planned", note: "in Vorbereitung – bis dahin nicht als elektronische Kasse für Bareinnahmen einsetzen" },
  { name: "KI-Telefon (Vapi, Retell AI)", state: "planned", note: "Pilot in Vorbereitung; Echtbetrieb erst mit Ihrem eigenen Anbietervertrag inkl. AVV, bis dahin Testmodus; nach dem Start voraussichtlich im Tarif Plus enthalten, im Tarif Praxis als Zusatzmodul (Preis wird vor Buchung genannt)" },
];

const STATE_BADGE = {
  real: { tone: "primary", label: "echte Anbindung" },
  test: { tone: "info", label: "Testmodus" },
  planned: { tone: "neutral", label: "in Vorbereitung" },
} as const;

export default function SecurityPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <header className="max-w-3xl">
        <h1 className="font-display text-4xl font-bold tracking-tight sm:text-5xl">Sicherheit & Datenschutz</h1>
        <p className="mt-4 text-lg text-muted">
          Podologie-Praxen arbeiten mit Gesundheitsdaten und unterliegen der Schweigepflicht. Hier beschreiben wir, was technisch umgesetzt ist –
          und ebenso offen, was noch aussteht.
        </p>
      </header>

      <section aria-labelledby="offen" className="mt-10 rounded-[var(--radius-card)] border border-border bg-surface p-6">
        <h2 id="offen" className="font-display text-2xl font-semibold">Noch offen</h2>
        <ul className="mt-4 flex list-disc flex-col gap-2 pl-5 text-[15px]">
          <li>Externer Penetrationstest vor dem Start mit fremden Praxen</li>
          <li>Externe Signatur der Hash-Kette (manipulationssicherer Zeitstempel)</li>
          <li>Zweiter Standort für Datensicherungen, Schlüsselverwaltung in einem externen Tresor</li>
          <li>
            C5-Testat nach § 393 SGB V (Cloud-Nutzung im Gesundheitswesen): liegt nicht vor. Ob und wie die Vorschrift auf PodoHero und Ihre Praxis
            anzuwenden ist, ist noch nicht geklärt
          </li>
          <li>Anwaltliche Prüfung von AGB, AVV und Datenschutzerklärung</li>
        </ul>
      </section>

      <section aria-labelledby="schnittstellen" className="mt-12">
        <h2 id="schnittstellen" className="font-display text-2xl font-semibold">Schnittstellen: echt oder Testmodus?</h2>
        <p className="mt-2 max-w-3xl text-muted">
          Im Testmodus werden keine Daten an den Anbieter übertragen; Ergebnisse sind klar als Test markiert. Für den Echtbetrieb schließt die Praxis
          einen eigenen Vertrag mit dem jeweiligen Anbieter.
        </p>
        <ScrollArea label="Schnittstellen" className="mt-6 rounded-[var(--radius-card)] border border-border bg-surface">
          <table className="w-full min-w-[560px] border-collapse text-left text-[15px]">
            <thead>
              <tr className="bg-surface-2 text-sm">
                <th scope="col" className="px-4 py-3 font-semibold">Dienst</th>
                <th scope="col" className="px-4 py-3 font-semibold">Stand</th>
                <th scope="col" className="px-4 py-3 font-semibold">Hinweis</th>
              </tr>
            </thead>
            <tbody>
              {INTEGRATIONS.map((i) => (
                <tr key={i.name} className="border-t border-border">
                  <th scope="row" className="px-4 py-3 font-medium">{i.name}</th>
                  <td className="px-4 py-3"><Badge tone={STATE_BADGE[i.state].tone}>{STATE_BADGE[i.state].label}</Badge></td>
                  <td className="px-4 py-3 text-muted">{i.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      </section>

      <section aria-labelledby="massnahmen" className="mt-14">
        <h2 id="massnahmen" className="font-display text-2xl font-semibold">Was umgesetzt ist</h2>
        <div className="mt-6 grid grid-cols-1 gap-x-12 gap-y-8 md:grid-cols-2">
          {MEASURES.map(({ title, text }) => (
            <section key={title} className="border-t border-border pt-4">
              <h3 className="text-lg font-semibold">{title}</h3>
              <p className="mt-2 text-[15px] text-muted">{text}</p>
            </section>
          ))}
        </div>
      </section>

      <div className="mt-14 grid grid-cols-1 items-start gap-8 lg:grid-cols-2 lg:gap-12">
        <section aria-labelledby="ihre-daten">
          <h2 id="ihre-daten" className="font-display text-2xl font-semibold">Ihre Daten bleiben Ihre Daten</h2>
          <p className="mt-3 text-[15px] text-muted">
            Inhaber:innen können jederzeit einen vollständigen Export erstellen: alle Tabellen als JSON und alle Fotos entschlüsselt, als ZIP-Datei.
            Nach dem Ende Ihres Abos bleibt Ihre Praxis bis zu 12 Monate im Nur-Lesen-Modus: Alle Daten sind lesbar und exportierbar. Danach löschen wir
            sie automatisch und kündigen das mindestens 30 Tage vorher an. Möchten Sie früher löschen, beantragen Sie die Löschung in der Software; sie
            erfolgt nach 30 Tagen Karenzzeit. Datensicherungen laufen spätestens 30 Tage nach der Löschung aus. Ihre gesetzlichen Aufbewahrungspflichten
            (z. B. 10 Jahre Behandlungsdokumentation) bleiben bei Ihnen. Der Export ist die Grundlage dafür; klären Sie Form und Aufbewahrung bitte mit
            Ihrer Steuerberatung.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <LinkButton href="/avv" variant="secondary">Auftragsverarbeitung (AVV)</LinkButton>
            <LinkButton href="/tom" variant="secondary">Schutzmaßnahmen (TOM)</LinkButton>
            <LinkButton href="/unterauftragnehmer" variant="secondary">Unterauftragnehmer</LinkButton>
            <LinkButton href="/datenschutz" variant="secondary">Datenschutzerklärung</LinkButton>
          </div>
        </section>
        <div>
          <ScreenshotFrame shot={SHOTS.protokoll} sizes="(min-width: 1024px) 540px, 100vw" />
          <DemoDataNote className="mt-2" />
        </div>
      </div>

      <section aria-labelledby="sicherheit-weiter" className="mt-14 flex flex-col items-start gap-5 rounded-[24px] bg-primary px-6 py-8 text-on-primary sm:px-10 md:flex-row md:items-center">
        <div className="flex-1">
          <h2 id="sicherheit-weiter" className="font-display text-2xl font-semibold">Fragen zu Datenschutz und Sicherheit?</h2>
          <p className="mt-2">Schreiben Sie uns – wir beantworten sie, bevor Sie echte Daten eingeben.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <TrialButton variant="accent" />
          <LinkButton href="/funktionen" variant="secondary">Funktionen ansehen</LinkButton>
        </div>
      </section>
    </div>
  );
}
