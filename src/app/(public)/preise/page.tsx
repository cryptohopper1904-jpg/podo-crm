import Link from "next/link";
import { Check } from "lucide-react";
import { Badge, LinkButton } from "@/components/ui";
import { FREE_MAX_PATIENTS, TRIAL_DAYS } from "@/lib/plans";
import { faqLd, JsonLd, softwareApplicationLd } from "../_content/json-ld";
import { ADDONS, PRICE_NOTE, PRICE_PRELIMINARY_TEXT, PUBLIC_PLANS, SEATS_FAQ } from "../_content/plans";
import { DemoDataNote, ScreenshotFrame } from "../_content/screenshot-frame";
import { SHOTS } from "../_content/screenshots";
import { FaqList } from "../_content/faq-list";
import { pageMeta } from "../_content/site";
import { TrialButton } from "../_content/trial-cta";

export const metadata = pageMeta({
  title: `Preise: Podologie-Software ab 0 € (bis ${FREE_MAX_PATIENTS} Patienten)`,
  description: `Kostenloser Tarif bis ${FREE_MAX_PATIENTS} Patient:innen, ${TRIAL_DAYS} Tage Testphase (Testzugang auf Anfrage), bezahlte Tarife monatlich kündbar. Preise netto, vorläufig, nur für Praxen.`,
  path: "/preise",
});

const INCLUDED = [
  "Patientenakte, Kalender, Behandlungsdoku mit Fotos",
  "Rechnungen, Quittungen, Gutscheine, Auswertungen",
  "Verordnungen mit Export im neutralen Format für Ihr Abrechnungszentrum (Format vorab mit dem Zentrum klären; keine feste Partneranbindung)",
  "Erinnerungen per E-Mail/SMS (Testmodus; Versand über Ihren eigenen Mail- bzw. SMS-Anbieter, dessen Kosten kommen hinzu)",
  "Hygiene, Gerätebuch, Pflegeheime",
  "Vollständiger Datenexport jederzeit",
  "Hosting bei Hetzner in Deutschland, tägliche verschlüsselte Datensicherung; zusätzlich Server-Sicherungen beim Hoster in Deutschland",
];

const FAQ = [
  ["Gibt es eine kostenlose Version?", "Ja. Der Tarif „Kostenlos“ kostet 0 € und ist unbefristet; beide Seiten können ihn mit drei Monaten Frist zum Monatsende kündigen (AGB § 3a). Er gilt für bis zu 20 Patient:innen (archivierte zählen mit) und eine Person und umfasst Termine, Behandlungsdoku, Rechnungen und Kassenbuch (TSE-Anbindung in Vorbereitung – bis dahin nicht als elektronische Kasse für Bareinnahmen einsetzen). Patientenportal und Praxis-Website gibt es in den bezahlten Tarifen; das KI-Telefon ist als Pilot in Vorbereitung. Änderungen am kostenlosen Tarif kündigen wir mindestens drei Monate vorher an (AGB § 3a). Ihre Daten bleiben bis zur Löschung nach AGB § 9 exportierbar."],
  ["Was passiert nach der Testphase?", "Die Testphase endet nach 30 Tagen automatisch. Es wird nichts berechnet, solange Sie keinen Tarif buchen. Kleine Praxen können danach kostenlos weitermachen: bis zu 20 Patient:innen, 1 Person."],
  ["Kostet der Empfang extra?", SEATS_FAQ],
  ["Gelten die Preise netto oder brutto?", "PodoHero richtet sich ausschließlich an Unternehmer, also Praxen. Maßgeblich sind die Nettopreise zuzüglich der gesetzlichen Umsatzsteuer (derzeit 19 %). Den Bruttobetrag zeigen wir zur Orientierung daneben."],
  ["Kann ich monatlich kündigen?", "Ja, die kostenpflichtigen Tarife; für den kostenlosen Tarif gilt die Frist laut AGB. Vor der Löschung erstellen Sie einen vollständigen Export Ihrer Daten – Ihre Aufbewahrungspflichten bleiben bestehen."],
  ["Sind Drittanbieter enthalten?", "Nein. Kartenzahlung, Buchhaltung, SMS, WhatsApp oder KI-Anbieter rechnen ihre Leistungen selbst mit Ihnen ab."],
] as const;

/** „Für wen“ je Tarif – Einordnung, keine Vertragsbedingung (die stehen in plans.ts) */
const FOR_WHOM: Partial<Record<(typeof PUBLIC_PLANS)[number]["id"], string>> = {
  free: "Für den Start oder sehr kleine Praxen",
  starter: "Für Einzelpraxen",
  praxis: "Für Praxen mit kleinem Team",
  plus: "Für größere Teams",
};

const CHOICES = PUBLIC_PLANS.filter((p) => p.id !== "trial");

export default function PricingPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <JsonLd data={[softwareApplicationLd(), faqLd(FAQ)]} />
      <header className="max-w-3xl">
        <h1 className="font-display text-4xl font-bold tracking-tight sm:text-5xl">Preise für die Podologie-Software PodoHero</h1>
        <p className="mt-4 text-lg text-muted">
          Jede Praxis startet mit {TRIAL_DAYS} Tagen Test und allen verfügbaren Funktionen. Danach kostenlos bis {FREE_MAX_PATIENTS} Patient:innen oder ein Tarif nach Praxisgröße.
        </p>
      </header>

      <section aria-label="So starten Sie" className="mt-8 flex flex-col items-start gap-4 rounded-[var(--radius-card)] bg-primary-soft p-5 text-primary-soft-text md:flex-row md:items-center md:justify-between">
        <div>
          <ol className="flex flex-wrap gap-x-6 gap-y-1 font-semibold">
            {["Testzugang anfragen", `${TRIAL_DAYS} Tage testen`, "Tarif wählen oder kostenlos bleiben"].map((t, i) => (
              <li key={t}>{i + 1}. {t}</li>
            ))}
          </ol>
          <p className="mt-1 text-sm">Der Test endet von selbst, Zahlungsdaten sind nicht nötig.</p>
        </div>
        <TrialButton variant="accent" />
      </section>

      <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {CHOICES.map((p) => (
          <section
            key={p.id}
            aria-labelledby={`plan-${p.id}`}
            className={`flex flex-col rounded-[var(--radius-card)] border bg-surface p-6 ${p.highlight ? "border-2 border-primary" : "border-border"}`}
          >
            <h2 id={`plan-${p.id}`} className="font-display text-xl font-semibold">{p.name}</h2>
            <p className="mt-1 text-sm text-muted">{FOR_WHOM[p.id]}</p>
            <p className="mt-4 font-display text-4xl font-bold">{p.price}</p>
            <p className="text-sm text-muted">{p.gross ? `netto ${p.period}` : p.period}</p>
            {p.gross ? <p className="text-sm text-muted">{p.gross}</p> : null}
            <p className="mt-4 font-medium">{p.therapists}</p>
            {p.note ? <p className="mt-1 text-sm text-muted">{p.note}</p> : null}
            <div className="mt-auto pt-6">
              <TrialButton variant={p.highlight ? "accent" : "secondary"} className="w-full" label="Mit Test starten" />
            </div>
          </section>
        ))}
      </div>
      <p className="mt-4 text-sm text-muted">
        {PRICE_NOTE.replace(" (siehe unten).", ".")}{" "}
        <a href="#vorlaeufig" className="font-semibold text-primary underline-offset-2 hover:underline">Was „vorläufig“ heißt</a>. Kostenpflichtige Tarife sind monatlich kündbar.
      </p>

      <section aria-labelledby="zusatzmodule" className="mt-12">
        <h2 id="zusatzmodule" className="font-display text-2xl font-semibold">Zusatzmodule</h2>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {ADDONS.map((a) => (
            <section key={a.id} aria-labelledby={`addon-${a.id}`} className="rounded-[var(--radius-card)] border border-border bg-surface p-6">
              <div className="flex flex-wrap items-center gap-2">
                <h3 id={`addon-${a.id}`} className="font-display text-xl font-semibold">{a.name}</h3>
                <Badge tone="warn">vorläufig</Badge>
              </div>
              <p className="mt-2 text-[15px] text-muted">{a.description}</p>
              <p className="mt-3 font-semibold">{a.pricing}</p>
            </section>
          ))}
        </div>
      </section>

      <section aria-labelledby="inklusive" className="mt-12 rounded-[var(--radius-card)] border border-border bg-surface p-6">
        <h2 id="inklusive" className="font-display text-2xl font-semibold">In allen Tarifen enthalten</h2>
        <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {INCLUDED.map((t) => (
            <li key={t} className="flex gap-2.5 text-[15px]">
              <Check size={18} aria-hidden className="mt-0.5 shrink-0 text-primary" /> {t}
            </li>
          ))}
        </ul>
        <p id="vorlaeufig" className="mt-4 scroll-mt-24 text-sm text-muted">{PRICE_PRELIMINARY_TEXT}</p>
      </section>

      <section aria-labelledby="ab-praxis" className="mt-12">
        <h2 id="ab-praxis" className="font-display text-2xl font-semibold">Im Tarif Praxis und Plus dabei</h2>
        <div className="mt-4 grid grid-cols-1 items-start gap-6 md:grid-cols-2">
          <ScreenshotFrame shot={SHOTS.website} sizes="(min-width: 768px) 540px, 100vw" />
          <ScreenshotFrame shot={SHOTS.portal} sizes="(min-width: 768px) 540px, 100vw" />
        </div>
        <DemoDataNote className="mt-3" />
      </section>

      <div className="mt-12">
        <FaqList items={FAQ} />
      </div>

      <section aria-labelledby="preise-weiter" className="mt-12 rounded-[var(--radius-card)] border border-border bg-surface-2 p-6">
        <h2 id="preise-weiter" className="font-display text-2xl font-semibold">Passt PodoHero zu Ihrer Praxis?</h2>
        <p className="mt-2 max-w-3xl text-[15px] text-muted">
          Was in den Tarifen steckt, zeigt die Seite <Link href="/funktionen" className="font-semibold text-primary hover:underline">Funktionen</Link> mit
          Status je Funktion. Wie PodoHero neben anderer Software steht, lesen Sie im{" "}
          <Link href="/vergleich" className="font-semibold text-primary hover:underline">Vergleich</Link>; den Vertrag zur Auftragsverarbeitung finden Sie
          unter <Link href="/avv" className="font-semibold text-primary hover:underline">AVV</Link>.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <TrialButton variant="accent" label="Kostenlos testen" />
          <LinkButton href="/funktionen" variant="secondary">Funktionen ansehen</LinkButton>
        </div>
      </section>
    </div>
  );
}
