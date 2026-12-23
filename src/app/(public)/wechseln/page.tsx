import Link from "next/link";
import { ArrowRightLeft, CalendarSync, Check, FileSpreadsheet, ShieldCheck, Upload } from "lucide-react";
import { Badge, LinkButton } from "@/components/ui";
import { Breadcrumbs, FaqList } from "../_content/faq-list";
import { breadcrumbLd, faqLd, JsonLd } from "../_content/json-ld";
import { pageMeta } from "../_content/site";
import { DemoDataNote, ScreenshotFrame } from "../_content/screenshot-frame";
import { SHOTS } from "../_content/screenshots";
import { TrialButton, TrialText, trialOpen } from "../_content/trial-cta";


export const metadata = pageMeta({
  title: "Praxissoftware wechseln: Umstieg auf PodoHero",
  absolute: true,
  description:
    "Praxissoftware in der Podologie wechseln: Daten aus Pododesk, Tinana, Excel oder Doctolib übernehmen – mit Vorschau, Prüfbericht und Checkliste.",
  path: "/wechseln",
});

const PATHS = [
  {
    icon: ArrowRightLeft,
    title: "Übernahme aus Pododesk und Tinana",
    text: "Der Übernahme-Assistent liest den Export Ihrer bisherigen Software und zeigt vor dem Speichern eine Vorschau. Aus dem Pododesk-Gesamtexport kommen Patient:innen, private Leistungen und Termine; aus dem Tinana-Datenexport zusätzlich Verordnungen und Rechnungs-PDFs. Was ein Export nicht enthält, zeigt der Assistent vorher an.",
  },
  {
    icon: FileSpreadsheet,
    title: "Excel-Import mit Prüfbericht",
    text: "Die Excel-Vorlage „Podologie Rechnungsmanager“ wird vollständig übernommen: Patient:innen, Leistungen, Gutscheine, Rechnungen und Fixkosten. Alte Rechnungen behalten ihre Nummer, die Nummernkreise laufen danach lückenlos weiter. Zuerst prüfen, dann importieren – bei einem Fehler wird alles zurückgenommen.",
  },
  {
    icon: Upload,
    title: "Doctolib-Patientenliste (CSV)",
    text: "Den Patientenexport aus Doctolib als CSV hochladen. Bereits importierte Personen (gleiche Doctolib-ID) werden übersprungen. Umgekehrt gibt es einen Export im Doctolib-Importformat.",
  },
  {
    icon: CalendarSync,
    title: "Doctolib-Termine per Kalender-Abo",
    text: "Eine öffentlich dokumentierte Schnittstelle von Doctolib für Drittanbieter ist uns nicht bekannt. Über einen Kalender-Synchronisationsdienst eines Drittanbieters landen Ihre Doctolib-Buchungen in einem Google-Kalender; PodoHero liest ihn über die private iCal-Adresse etwa alle 5 Minuten – nur lesend, Termine werden nie automatisch einer Akte zugeordnet. (Testmodus) Prüfen Sie vorher Auftragsverarbeitungsverträge mit dem Synchronisationsdienst und Google sowie die Übermittlung in Drittländer.",
  },
] as const;

const STEPS = [
  ["Testzugang erhalten", "Testzugang anfragen bzw. – sobald die Registrierung offen ist – die Praxis selbst registrieren. Der Einrichtungsassistent führt durch Praxisdaten, Leistungen und Team."],
  ["Leistungskatalog prüfen", "Die Podologie-Vorlage übernehmen und Preise, Dauer und Steuersatz an Ihre Praxis anpassen."],
  ["Daten importieren", "Excel-Vorlage oder Doctolib-CSV hochladen, den Prüfbericht lesen, dann importieren."],
  ["Parallelbetrieb kurz halten", "Ab einem Stichtag neue Termine und Doku nur noch in PodoHero führen. Alte Software bis zum Ende Ihrer Aufbewahrungspflichten lesend behalten oder vollständig exportieren."],
  ["Team einladen", "Rollen vergeben (Inhaber:in, Podolog:in, Empfang, Azubi, Steuerberatung) und Zwei-Faktor-Anmeldung einrichten."],
  ["Schnittstellen nach Bedarf", "Kartenzahlung, SMS, Buchhaltung oder Kalender-Abo zunächst im Testmodus ausprobieren; Echtbetrieb mit Ihrem eigenen Vertrag beim Anbieter."],
] as const;

const CHECKLIST = [
  "Patientenliste aus der bisherigen Software oder Excel exportiert",
  "Leistungen und Preise (inkl. Steuersatz) zur Hand",
  "Offene Rechnungen und Gutscheine notiert",
  "Laufende GKV-Verordnungen mit verbrauchten Einheiten notiert",
  "Stichtag für den Umstieg festgelegt und dem Team mitgeteilt",
  "Aufbewahrung der Altdaten geklärt (Behandlungsdoku 10 Jahre nach § 630f BGB, Buchungsbelege nach § 147 AO)",
  "Auftragsverarbeitungsvertrag (AVV) bei der Registrierung abgeschlossen",
  "Patient:innen über neue Online-Buchung bzw. Patientenportal informiert",
] as const;

const faq = (open: boolean) => [
  ["Was kostet der Wechsel?", `Der Import ist in allen Tarifen enthalten (im kostenlosen Tarif bis 20 Patient:innen). ${open ? "Sie können 30 Tage kostenlos testen" : "Testzugänge schalten wir derzeit auf Anfrage frei; die Testphase dauert 30 Tage"}; danach wählen Sie einen Tarif oder nutzen den kostenlosen Tarif (1 Behandler:in, bis 20 Patient:innen, unbefristet, mit drei Monaten Frist kündbar laut AGB § 3a, eingeschränkter Funktionsumfang – siehe Preise).`],
  ["Kann ich Daten aus jeder Praxissoftware importieren?", "Direkt eingelesen werden der Gesamtexport aus Pododesk, der Datenexport aus Tinana, die Excel-Vorlage „Podologie Rechnungsmanager“ und die Doctolib-Patientenliste (CSV). Aus anderen Programmen exportieren Sie die Patientenliste und übertragen sie in die Excel-Vorlage. Welche Exporte Ihr bisheriges Programm anbietet, erfahren Sie beim jeweiligen Anbieter."],
  ["Werden Behandlungsdokumentationen und Fotos übernommen?", "Ein automatischer Import alter Behandlungsdokumentation ist nicht vorgesehen. Bewahren Sie die alte Dokumentation für die gesetzliche Frist auf – lesend im alten System oder als vollständiger Export."],
  ["Was passiert mit Doctolib?", "Sie können Doctolib parallel weiter nutzen: Patientenlisten per CSV; Termine über ein Kalender-Abo mit einem Synchronisationsdienst eines Drittanbieters (Testmodus). Prüfen Sie vorher Ihre Doctolib-Vertragsbedingungen und die Auftragsverarbeitung mit dem Dienst und Google. Zusätzlich bietet PodoHero eine eigene Online-Buchung und ein Patientenportal."],
  ["Kann ich PodoHero wieder verlassen?", "Ja. Kostenpflichtige Tarife sind monatlich kündbar; für den kostenlosen Tarif gilt die Frist laut AGB. Ihre Daten können Sie jederzeit vollständig exportieren."],
  ["Wo liegen meine Daten?", "Die PodoHero-Cloud läuft bei Hetzner in Deutschland. Fotos und Dokumente werden mit einem eigenen Schlüssel je Praxis verschlüsselt."],
] as const;

export default async function SwitchPage() {
  const FAQ = faq(await trialOpen());
  const trail = [{ name: "Wechseln zu PodoHero", path: "/wechseln" }];
  return (
    <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <JsonLd data={[breadcrumbLd(trail), faqLd(FAQ)]} />
      <Breadcrumbs trail={trail} />
      <div className="mt-6 grid grid-cols-1 items-center gap-10 lg:grid-cols-[1fr_1.1fr]">
        <header>
          <Badge tone="primary">Gebaut nur für Podologie</Badge>
          <h1 className="mt-4 font-display text-4xl font-bold tracking-tight sm:text-5xl">Wechseln zu PodoHero</h1>
          <p className="mt-4 text-lg text-muted">
            Von Pododesk, Tinana, Excel-Listen oder Doctolib: Übernehmen Sie Ihre Patient:innen mit Vorschau und Prüfbericht, holen Sie
            Doctolib-Termine per Kalender-Abo über einen Synchronisationsdienst (Testmodus) dazu und starten Sie unverbindlich.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <TrialButton variant="accent" className="h-12 px-6 text-base" label="30 Tage kostenlos testen" />
            <LinkButton href="/preise" variant="secondary" className="h-12 px-6 text-base">Kostenloser Tarif</LinkButton>
          </div>
          <p className="mt-3 text-sm text-muted"><TrialText open="Keine Zahlungsdaten nötig · endet automatisch · kostenpflichtige Tarife monatlich kündbar" /></p>
        </header>
        <div>
          <ScreenshotFrame shot={SHOTS.akte} sizes="(min-width: 1024px) 560px, 100vw" eager />
          <DemoDataNote className="mt-2" />
        </div>
      </div>

      <section aria-labelledby="wege" className="mt-14">
        <h2 id="wege" className="font-display text-2xl font-semibold">So kommen Ihre Daten zu PodoHero</h2>
        <ul className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          {PATHS.map(({ icon: Icon, title, text }) => (
            <li key={title} className="rounded-[var(--radius-card)] border border-border bg-surface p-6">
              <span className="inline-flex size-10 items-center justify-center rounded-xl bg-primary-soft text-primary-soft-text"><Icon size={20} aria-hidden /></span>
              <h3 className="mt-3 font-semibold">{title}</h3>
              <p className="mt-1 text-[15px] text-muted">{text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="ablauf" className="mt-14">
        <h2 id="ablauf" className="font-display text-2xl font-semibold">Der Ablauf in sechs Schritten</h2>
        <ol className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {STEPS.map(([t, d], i) => (
            <li key={t} className="flex gap-4">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-primary font-display font-bold text-on-primary">{i + 1}</span>
              <div>
                <h3 className="font-semibold leading-9">{t}</h3>
                <p className="text-[15px] text-muted">{d}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="checkliste" className="mt-14 rounded-[var(--radius-card)] border border-border bg-surface p-6">
        <h2 id="checkliste" className="font-display text-2xl font-semibold">Checkliste für den Umstieg</h2>
        <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {CHECKLIST.map((t) => (
            <li key={t} className="flex gap-2.5 text-[15px]"><Check size={18} aria-hidden className="mt-0.5 shrink-0 text-primary" /> {t}</li>
          ))}
        </ul>
        <p className="mt-4 flex gap-2 text-sm text-muted">
          <ShieldCheck size={18} aria-hidden className="shrink-0 text-primary" />
          Hochgeladene Importdateien werden nur im Arbeitsspeicher verarbeitet und nicht gespeichert.
        </p>
      </section>

      <div className="mt-14">
        <FaqList items={FAQ} />
      </div>

      <section className="mt-12 flex flex-col items-start gap-4 rounded-[24px] bg-primary px-6 py-8 text-on-primary sm:px-10 md:flex-row md:items-center">
        <div className="flex-1">
          <h2 className="font-display text-2xl font-semibold">Jetzt unverbindlich wechseln</h2>
          <p className="mt-1">
            <TrialText open="30 Tage alle verfügbaren Funktionen zum Ausprobieren (Schnittstellen im Testmodus)." closed="Testzugang auf Anfrage – wir schalten Praxen schrittweise frei." /> Danach kostenlos weiter mit bis zu 20 Patient:innen (eingeschränkter Funktionsumfang,{" "}
            <Link href="/preise" className="underline">siehe Preise</Link>) oder Tarif wählen.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <TrialButton variant="accent" className="h-12 px-6 text-base" label="Kostenlos testen" />
          <LinkButton href="/vergleich" variant="secondary" className="h-12 px-6 text-base">Vergleich ansehen</LinkButton>
        </div>
      </section>
    </div>
  );
}
