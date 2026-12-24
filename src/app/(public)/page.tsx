import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { ArrowRight, Check } from "lucide-react";
import { LinkButton } from "@/components/ui";
import { getAuth } from "@/lib/auth/session";
import { FREE_MAX_PATIENTS, TRIAL_DAYS } from "@/lib/plans";
import { HeroTrial } from "./_content/hero-trial";
import { ShotCrop } from "./_content/crop";
import { EXPLAINER_VIDEO_NOTE } from "./_content/explainer-video";
import { ExplainerVideoPlayer } from "./_content/explainer-video-player";
import { FaqList } from "./_content/faq-list";
import { HeroShot } from "./_content/hero-shot";
import { faqLd, JsonLd, organizationLd, softwareApplicationLd, videoObjectLd, webSiteLd } from "./_content/json-ld";
import { PRICE_NOTE, PUBLIC_PLANS } from "./_content/plans";
import { SHOTS, type Screenshot } from "./_content/screenshots";
import { OG_IMAGE, PILOT_NOTE } from "./_content/site";
import { TrialButton, TrialText } from "./_content/trial-cta";

const HOME_TITLE = "PodoHero – Praxissoftware für Podologie mit Verordnungsprüfung";
const HOME_DESCRIPTION =
  "Praxissoftware für Podologie: Termine mit Online-Buchung, GKV-Verordnungen mit Prüfung und Export fürs Abrechnungszentrum, Doku am iPad. Hosting in Deutschland.";

export const metadata: Metadata = {
  title: { absolute: HOME_TITLE },
  description: HOME_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: { title: HOME_TITLE, description: HOME_DESCRIPTION, url: "/", type: "website", locale: "de_DE", siteName: "PodoHero", images: [OG_IMAGE] },
  twitter: { card: "summary_large_image", title: HOME_TITLE, description: HOME_DESCRIPTION, images: [OG_IMAGE.url] },
};

/** Rechtsprüfung G11: Die Verordnungsprüfung ist eine Hilfe, keine Gewähr gegen Absetzungen. */
const GKV_CHECK_NOTE = "Die Prüfung gibt Hinweise und ersetzt nicht Ihre eigene Kontrolle oder die des Abrechnungszentrums; für Absetzungen übernehmen wir keine Gewähr.";

/** Definition in einem Stück (sichtbarer Abschnitt „Was ist PodoHero?“, für Suchmaschinen und KI-Auszüge) */
const WHAT_IS =
  "PodoHero ist eine Praxissoftware für Podologie-Praxen in Deutschland. Sie läuft im Browser sowie auf iPad und iPhone und umfasst Patientenakte, Terminplanung mit Online-Buchung, Behandlungsdokumentation mit Fußschema und Fotos, GKV-Verordnungen mit Prüfung, Rechnungen und Kassenbuch (Kassen-TSE in Vorbereitung). Gesetzliche Kassen rechnen Sie über ein Abrechnungszentrum ab; die Direktabrechnung nach § 302 SGB V ist in Vorbereitung. Die Daten liegen bei Hetzner in Deutschland.";

/** Antwort „Was kostet PodoHero?“ aus den Tarifen erzeugt (nichts fest eingetragen) */
const paid = PUBLIC_PLANS.filter((p) => p.priceCents > 0);
const PRICE_ANSWER = `Es gibt einen kostenlosen Tarif für eine Person mit bis zu ${FREE_MAX_PATIENTS} Patient:innen und eine Testphase von ${TRIAL_DAYS} Tagen. Die bezahlten Tarife kosten ${paid.map((p) => `${p.price} (${p.name})`).join(", ")} netto pro Monat zuzüglich 19 % Umsatzsteuer und sind monatlich kündbar. Die Preise sind vorläufig und gelten nur für Unternehmer, zum Beispiel Praxen.`;

/** Zeile unter den Hero-Knöpfen – Zahlen aus den Tarifen */
const CHOICES = PUBLIC_PLANS.filter((p) => p.id !== "trial");
const PRICE_LINE = `Pilotphase: ${TRIAL_DAYS} Tage mit erfundenen Daten testen, endet von selbst · kostenloser Tarif bis ${FREE_MAX_PATIENTS} Patient:innen · danach ab ${paid[0].price} netto im Monat`;

/** Kurze FAQ (sichtbar + FAQPage-JSON-LD) – Antworten müssen mit /funktionen, /sicherheit und docs/ übereinstimmen. */
const HOME_FAQ = [
  ["Was kostet PodoHero?", PRICE_ANSWER],
  [
    "Läuft PodoHero auf dem iPad?",
    "Ja. PodoHero läuft im Browser und lässt sich auf iPad, iPhone, Android-Geräten und am Computer wie eine App installieren – ohne App Store. Für die Nutzung ist eine Internetverbindung nötig; Patientendaten werden nicht für die Offline-Nutzung auf dem Gerät gespeichert.",
  ],
  [
    "Kann ich mit PodoHero gesetzliche Krankenkassen abrechnen?",
    "Über ein Abrechnungszentrum: PodoHero prüft die Verordnungen, sammelt Unterschriften und Leistungsnachweise und stellt abrechnungsreife Verordnungen als Export im neutralen Format zur Weitergabe an Ihr Abrechnungszentrum bereit. Ob Ihr Zentrum das Format übernimmt, klären Sie bitte vorab; eine feste Partneranbindung besteht noch nicht. Die Übermittlung nach § 302 SGB V übernimmt das Zentrum.",
  ],
  [
    "Gibt es eine Direktabrechnung nach § 302 SGB V?",
    "Sie ist in Vorbereitung. Heute erzeugt PodoHero einen Prüflauf und eine Testdatei; der Versand an die Datenannahmestellen der Kassen ist noch nicht möglich, weil Verschlüsselung und Zertifikat fehlen. Bis dahin rechnen Sie über ein Abrechnungszentrum ab.",
  ],
  [
    "Hat die Kasse eine TSE?",
    "Noch nicht für den Echtbetrieb. Eingebaut sind Kassenbuch, Z-Bon und DSFinV-K-Export. Die TSE-Anbindung (fiskaly) ist in Vorbereitung – setzen Sie PodoHero vor dem Echtbetrieb der TSE noch nicht als elektronische Kasse ein.",
  ],
  [
    "Wo liegen die Gesundheitsdaten meiner Patient:innen?",
    "Die PodoHero-Cloud läuft bei Hetzner in Deutschland. Fotos, Dokumente und Unterschriften werden mit einem eigenen Schlüssel je Praxis verschlüsselt, die Praxen sind in Anwendung und Datenbank voneinander getrennt. Wir nutzen Ihre Daten nicht zum KI-Training; KI-Funktionen sind standardmäßig aus.",
  ],
  [
    "Kann ich meine Daten aus Pododesk übernehmen?",
    "Ja, für die Inhalte des Pododesk-Gesamtexports: Patient:innen, private Leistungen und Termine übernimmt der Übernahme-Assistent mit Vorschau. Behandlungsdokumentation, Verordnungen und Rechnungen sind nicht in diesem Export enthalten.",
  ],
] as const;

/** Ein Tag mit PodoHero: jeder Schritt mit echtem Bildschirm (erfundene Demodaten) */
const DAY: { time: string; title: string; text: string; shot: Screenshot; href: string; more: string }[] = [
  { time: "7:45", title: "Praxis öffnen", text: "Hygiene-Checkliste abhaken, Sterilgut-Charge freigeben, Aufgaben des Tages sehen.", shot: SHOTS.hygiene, href: "/funktionen/hygiene", more: "Hygiene" },
  { time: "9:00", title: "Am Behandlungsstuhl", text: "Risiken stehen oben in der Akte. Leistungen antippen, Stelle am Fuß markieren, Foto aufnehmen.", shot: SHOTS.fussschema, href: "/funktionen/dokumentation", more: "Dokumentation" },
  { time: "11:30", title: "Der nächste Termin", text: "Nach der Doku schlägt PodoHero den Folgetermin vor. Den Terminzettel geben Sie gleich mit.", shot: SHOTS.terminzettel, href: "/funktionen/terminplaner", more: "Terminplaner" },
  { time: "14:00", title: "Im Pflegeheim", text: "Bewohnerliste öffnen, je Person Leistung antippen und Kurzbefund speichern.", shot: SHOTS.besuchstag, href: "/funktionen/mobile-podologie", more: "Hausbesuch und Pflegeheim" },
  { time: "17:30", title: "Verordnungen übergeben", text: "Abrechnungsreife Verordnungen als Export für Ihr Abrechnungszentrum zusammenstellen.", shot: SHOTS.abrechnungslauf, href: "/funktionen/verordnungen", more: "Verordnungen" },
  { time: "18:30", title: "Feierabend", text: "Bargeld zählen, Tagesabschluss mit Z-Bon (ohne TSE; Anbindung in Vorbereitung).", shot: SHOTS.kasse, href: "/funktionen#rechnungen", more: "Rechnungen und Kassenbuch" },
];

const GKV_POINTS = ["Unterschrift je Behandlung am Tablet", "Leistungsnachweis als PDF", "Zuzahlung je Verordnung ab 2027: 15 € statt 10 €, automatisch berechnet"] as const;

/** Nur, was laut docs/STATUS.md eingebaut ist; Einschränkungen gebündelt an einer Stelle */
const STATUS: { title: string; items: string[] }[] = [
  {
    title: "Eingebaut und im Test nutzbar",
    items: [
      "Kalender, Online-Buchung, Warteliste",
      "Doku mit Fotos, Fußschema in 2D und 3D, eigene Textbausteine",
      "Verordnungsprüfung und Export fürs Abrechnungszentrum",
      "Rechnungen, Sammelrechnungen, Gutscheine",
      "Hygiene, Gerätebuch, Pflegeheim und Touren",
      "E-Mails über das eigene Praxis-Postfach",
      "Übernahme aus Pododesk, Tinana, Excel und Doctolib",
    ],
  },
  { title: "Mit eigenem Anbietervertrag (Testmodus)", items: ["Kartenzahlung über SumUp", "SMS und WhatsApp", "Belege an lexoffice", "Sprachbericht und KI-Antwortvorschläge"] },
  { title: "In Vorbereitung", items: ["Direktabrechnung nach § 302 SGB V", "TSE für die Kasse", "KI-Telefonassistent"] },
];

const H2 = "font-display text-2xl font-semibold tracking-tight sm:text-3xl";
const MORE = "inline-flex min-h-11 items-center gap-1 rounded-lg font-semibold text-primary hover:underline";

export default async function Landing() {
  let loggedIn = false;
  try {
    loggedIn = !!(await getAuth());
  } catch {
    // Datenbank nicht erreichbar: Website trotzdem anzeigen
  }
  if (loggedIn) redirect("/heute");

  return (
    <>
      <JsonLd data={[softwareApplicationLd(), organizationLd(), webSiteLd(), faqLd(HOME_FAQ)]} />

      {/* 1 Hero */}
      <section aria-labelledby="hero-title" className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-6 px-4 pb-10 pt-6 sm:px-6 sm:pt-10 lg:grid-cols-[1fr_1.15fr] lg:gap-12 lg:pb-12">
        <div>
          <h1 id="hero-title" className="font-display text-[2rem] font-bold leading-[1.1] tracking-tight sm:text-5xl">Praxissoftware für Podologie</h1>
          <p className="mt-3 font-display text-lg font-semibold leading-snug sm:mt-5 sm:text-2xl">Termine, Doku am iPad, Kassenverordnungen und Rechnungen in einem Programm.</p>
          <p className="mt-3 text-[15px] text-muted sm:mt-4 sm:text-lg">Für Praxen mit einer bis fünf Behandler:innen – in der Praxis, beim Hausbesuch und im Pflegeheim.</p>
          <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 sm:mt-7">
            <HeroTrial><TrialButton variant="accent" className="h-12 px-6 text-base" /></HeroTrial>
            <a href="#tag" className={`${MORE} px-2`}>Ein Tag mit PodoHero ansehen</a>
          </div>
          <p className="mt-2 text-sm text-muted sm:mt-4">{PRICE_LINE}</p>
        </div>
        <HeroShot />
      </section>

      {/* 2 Ein Tag mit PodoHero */}
      <section aria-labelledby="tag" className="border-y border-border bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
          <h2 id="tag" className={H2}>Ein Tag mit PodoHero</h2>
          <ol className="mt-6 grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-2">
            {DAY.map((d) => (
              <li key={d.time} className="flex flex-col">
                <h3 className="text-lg font-semibold"><span className="mr-2 font-display text-primary">{d.time}</span>{d.title}</h3>
                <p className="mt-1 flex-1 text-[15px] text-muted">
                  {d.text}{" "}
                  <Link href={d.href} className="font-semibold text-primary underline-offset-2 hover:underline">{d.more}</Link>
                </p>
                <ShotCrop shot={d.shot} sizes="(min-width: 768px) 540px, 135vw" className="mt-3 h-36 sm:h-[10.5rem]" />
              </li>
            ))}
          </ol>
          <p className="mt-6 flex flex-wrap items-center justify-between gap-x-6 text-sm">
            <Link href="/funktionen" className={MORE}>Alle Funktionen mit Status <ArrowRight size={16} aria-hidden /></Link>
            <span className="text-xs text-muted">Echte Bildschirmfotos mit erfundenen Demodaten.</span>
          </p>
        </div>
      </section>

      {/* 3 Kassenverordnungen */}
      <section aria-labelledby="gkv" className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-8 px-4 py-10 sm:px-6 lg:grid-cols-[1fr_1.25fr] lg:gap-12">
        <div>
          <h2 id="gkv" className={H2}>Kassenverordnungen: geprüft, unterschrieben, abrechnungsreif</h2>
          <p className="mt-3 text-muted">
            PodoHero prüft jede Verordnung auf Pflichtangaben, Fristen und Höchstmengen und zeigt, was fehlt. Abgerechnet wird über Ihr
            Abrechnungszentrum: PodoHero stellt die Verordnungen als Export im neutralen Format bereit – ob Ihr Zentrum das Format übernimmt, bitte vorab klären; eine feste Partneranbindung besteht noch nicht.
          </p>
          <ul className="mt-4 grid gap-2 text-[15px]">
            {GKV_POINTS.map((t) => (
              <li key={t} className="flex gap-2.5"><Check size={18} aria-hidden className="mt-0.5 shrink-0 text-primary" /> {t}</li>
            ))}
          </ul>
          <p className="mt-4 rounded-xl bg-surface-2 px-4 py-3 text-sm text-muted">
            <span className="font-semibold text-text">In Vorbereitung:</span> Direktabrechnung nach § 302 SGB V. Prüflauf und
            Testdatei-Export sind eingebaut; ein Versand an die Kassen ist noch nicht möglich.
          </p>
          <p className="mt-3 text-xs text-muted">{GKV_CHECK_NOTE}</p>
        </div>
        <ShotCrop shot={SHOTS.verordnungen} sizes="(min-width: 1024px) 620px, 160vw" zoom="w-[160%] sm:w-full" className="h-72 sm:h-auto" />
      </section>

      {/* 4 Preise */}
      <section aria-labelledby="preise-kurz" className="border-y border-border bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
          <h2 id="preise-kurz" className={H2}>{TRIAL_DAYS} Tage testen – danach wählen Sie</h2>
          <ul className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            {CHOICES.map((p) => (
              <li key={p.id} className={`rounded-[var(--radius-card)] border bg-bg p-4 sm:p-5 ${p.highlight ? "border-primary" : "border-border"}`}>
                <h3 className="font-semibold">{p.name}</h3>
                <p className="mt-1 font-display text-3xl font-bold">{p.price}</p>
                <p className="text-sm text-muted">{p.gross ? `netto ${p.period}` : "unbefristet"}</p>
                {p.gross ? <p className="text-xs text-muted">{p.gross}</p> : null}
                <p className="mt-2 text-sm">{p.therapists}</p>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted">
            {PRICE_NOTE.replace(" (siehe unten).", ".")}{" "}
            <Link href="/preise" className="font-semibold text-primary underline-offset-2 hover:underline">Alle Tarife im Detail</Link>
          </p>
        </div>
      </section>

      {/* 5 Stand: Einschränkungen gebündelt */}
      <section aria-labelledby="stand" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <h2 id="stand" className={H2}>Was heute geht – und was noch nicht</h2>
        <p className="mt-2 max-w-3xl font-medium">{PILOT_NOTE}</p>
        <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-[1.5fr_1fr_1fr] md:gap-10">
          {STATUS.map((g) => (
            <div key={g.title} className="border-t-2 border-border-strong pt-3">
              <h3 className="font-semibold">{g.title}</h3>
              <ul className="mt-2 grid gap-1.5 text-[15px] text-muted">
                {g.items.map((t) => <li key={t}>{t}</li>)}
              </ul>
            </div>
          ))}
        </div>
        <p className="mt-6 text-sm text-muted">
          <span className="font-semibold text-text">Testmodus</span> heißt: fertig eingebaut, im Echtbetrieb mit Ihrem eigenen Vertrag beim
          jeweiligen Anbieter (z. B. Telefonie, SMS, Kartenzahlung, KI mit Auftragsverarbeitungsvertrag). KI-Ergebnisse sind Hilfen, keine Diagnose.
        </p>
      </section>

      {/* 6 Was ist PodoHero? und Erklärvideo (Click-to-load vom eigenen Server, siehe ExplainerVideoPlayer) */}
      <section aria-label="PodoHero kurz erklärt" className="border-t border-border bg-surface">
        <JsonLd data={videoObjectLd()} />
        <div className="mx-auto grid max-w-6xl grid-cols-1 items-start gap-10 px-4 py-10 sm:px-6 lg:grid-cols-[1fr_1.35fr] lg:gap-12">
          <div>
            <h2 id="was-ist" className={H2}>Was ist PodoHero?</h2>
            <p className="mt-3 text-[15px] text-muted">{WHAT_IS}</p>
          </div>
          <div>
            <h2 id="erklaervideo" className="font-display text-xl font-semibold tracking-tight">Lieber zuschauen? Der Rundgang in 2:36 Minuten</h2>
            <div className="mx-auto mt-3 max-w-[250px] sm:max-w-none">
              <ExplainerVideoPlayer />
            </div>
            <p className="mt-3 text-xs text-muted" data-testid="erklaervideo-hinweis">{EXPLAINER_VIDEO_NOTE}</p>
          </div>
        </div>
      </section>

      {/* 7 Sicherheit */}
      <section aria-labelledby="sicherheit-kurz" className="bg-primary-soft text-primary-soft-text">
        <div className="mx-auto flex max-w-6xl flex-col items-start gap-5 px-4 py-8 sm:px-6 lg:flex-row lg:items-center lg:gap-12">
          <div className="flex-1">
            <h2 id="sicherheit-kurz" className={H2}>Gesundheitsdaten verdienen mehr als ein Passwort</h2>
            <p className="mt-2 max-w-3xl">
              Die Cloud läuft bei Hetzner in Deutschland. Fotos und Dokumente sind je Praxis verschlüsselt, Inhaber:innen melden sich mit zweitem
              Faktor an, Zugriffe auf Akten werden protokolliert.
            </p>
          </div>
          <LinkButton href="/sicherheit" variant="primary">Sicherheit im Detail</LinkButton>
        </div>
      </section>

      {/* 8 FAQ und Abschluss */}
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <FaqList items={HOME_FAQ} title="Häufige Fragen" columns />
        <section aria-labelledby="abschluss" className="mt-12 flex flex-col items-start gap-5 rounded-[24px] bg-primary px-6 py-8 text-on-primary sm:px-10 md:flex-row md:items-center">
          <div className="flex-1">
            <h2 id="abschluss" className={H2}>Ihre Praxis läuft. Sie behandeln.</h2>
            <p className="mt-2">
              <TrialText
                open={`Legen Sie Ihre Praxis an und testen Sie ${TRIAL_DAYS} Tage alle verfügbaren Funktionen.`}
                closed={`Fragen Sie Ihren Testzugang an. Wir richten ihn ein, Sie testen ${TRIAL_DAYS} Tage alle verfügbaren Funktionen.`}
              />
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <TrialButton variant="accent" className="h-12 px-6 text-base" />
            <LinkButton href="/preise" variant="secondary" className="h-12 px-6 text-base">Preise ansehen</LinkButton>
          </div>
        </section>
      </div>
    </>
  );
}
