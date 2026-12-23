import { LinkButton } from "@/components/ui";
import { InstallGuide } from "@/components/pwa/install-guide";
import { APP_PHONES } from "../_content/feature-pages";
import { DemoDataNote, ScreenshotFrame } from "../_content/screenshot-frame";
import { pageMeta } from "../_content/site";
import { trademarkNotice } from "@/lib/pwa/app-meta";
import { TrialButton } from "../_content/trial-cta";

export const metadata = pageMeta({
  title: "PodoHero als App installieren – iPad, iPhone, Android",
  absolute: true,
  description: "PodoHero auf iPhone, iPad, Android-Tablet oder Computer als App installieren – ohne App Store, direkt aus dem Browser.",
  path: "/app",
});

const FACTS = [
  ["Ohne App Store", "Sie müssen nichts aus einem App Store laden: PodoHero wird aus dem Browser auf den Home-Bildschirm gelegt."],
  ["Gleicher Stand überall", "iPad in der Behandlung, Computer am Empfang, Smartphone beim Hausbesuch: alle arbeiten mit denselben Daten. Updates kommen automatisch – ein Tipp auf „Neu laden“ genügt."],
  ["Keine Offline-Speicherung von Patientendaten", "Termine, Akten und Fotos werden immer frisch vom Server geladen und nicht für die Offline-Nutzung auf dem Gerät gespeichert. Auf dem Gerät liegen nur die Anmeldung und Programmdateien. Ausnahme: Dateien, die Sie selbst herunterladen (z. B. PDFs, Exporte). Ohne Verbindung zeigt die App einen Hinweis."],
] as const;

/** Kurze, sachliche Infoseite zur installierbaren Web-App (öffentlich, ohne Praxisdaten). */
export default function AppInfoPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
      <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-[1.2fr_1fr]">
      <header>
      <h1 className="font-display text-4xl font-bold tracking-tight sm:text-5xl">PodoHero als App</h1>
      <p className="mt-4 text-lg text-muted">
        PodoHero läuft im Browser und lässt sich auf iPhone, iPad, Android-Geräten und am Computer wie eine App installieren:
        mit eigenem Symbol, im Vollbild und ohne Browserleiste.
      </p>
      <p className="mt-3 text-[15px] text-muted">
        PodoHero ist eine Web-App – es gibt keine Version im App Store oder bei Google Play. Für die Nutzung ist eine
        Internetverbindung nötig.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <TrialButton variant="accent" className="h-12 px-6 text-base" />
        <LinkButton href="/login" variant="secondary" className="h-12 px-6 text-base">Anmelden</LinkButton>
      </div>
      </header>
      <div>
        <div className="grid grid-cols-2 items-start gap-4">
          {APP_PHONES.map((shot) => <ScreenshotFrame key={shot.src} shot={shot} sizes="260px" eager />)}
        </div>
        <DemoDataNote className="mt-3" />
      </div>
      </div>
      <ul className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {FACTS.map(([title, text]) => (
          <li key={title} className="rounded-[var(--radius-card)] border border-border bg-surface p-5">
            <h2 className="font-semibold">{title}</h2>
            <p className="mt-2 text-sm text-muted">{text}</p>
          </li>
        ))}
      </ul>
      <section aria-labelledby="anleitung" className="mt-10">
        <h2 id="anleitung" className="mb-4 font-display text-2xl font-semibold">So installieren Sie PodoHero</h2>
        <InstallGuide headingLevel={3} />
        <p className="mt-4 text-sm text-muted">Nutzen Sie für die Praxis nur Geräte mit Code-Sperre.</p>
        <p className="mt-2 text-[13px] text-muted">{trademarkNotice({ googlePlay: true })}</p>
      </section>
    </div>
  );
}
