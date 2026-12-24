import { getImageProps } from "next/image";
import { PreloadShot } from "./screenshot-frame";
import { KALENDER_PHONE, SHOTS } from "./screenshots";

/** Beschriftungen zum Kalenderbild: Punkt im Bild (Lage in %), Text darunter */
const MARKS = [
  { text: "Risiken stehen am Termin", x: 52, y: 87.3 },
  { text: "Ein Tipp zur Doku", x: 39, y: 36.3 },
  { text: "Hausbesuch mit Route", x: 74.5, y: 87.3 },
] as const;

const PHONE_ALT = "Kalendertag in PodoHero mit Terminen, Risiko-Hinweisen wie Diabetes und Schaltflächen zum Dokumentieren (erfundene Personen)";

const WIDE_SIZES = "(min-width: 1024px) 600px, 640px";

/** <picture> je Theme: Handy-Ansicht, ab 640 px der Kalenderausschnitt (Next: getImageProps, Art Direction). */
function HeroPicture({ theme, className }: { theme: "src" | "darkSrc"; className: string }) {
  const wide = SHOTS.kalender;
  const { props: { srcSet: wideSet } } = getImageProps({ src: wide[theme], alt: "", width: wide.width, height: wide.height, sizes: WIDE_SIZES });
  const { props: phone } = getImageProps({ src: KALENDER_PHONE[theme], alt: PHONE_ALT, width: KALENDER_PHONE.width, height: KALENDER_PHONE.height, sizes: "100vw", loading: "lazy", fetchPriority: "high" });
  return (
    <picture className={className}>
      <source media="(min-width: 640px)" srcSet={wideSet} sizes={WIDE_SIZES} width={wide.width} height={wide.height} />
      {/* eslint-disable-next-line jsx-a11y/alt-text -- alt und Größen kommen aus getImageProps */}
      <img {...phone} className="block h-72 w-full object-cover object-[50%_12%] sm:h-auto" />
    </picture>
  );
}

/**
 * Hero der Startseite: ein lesbarer Kalendertag (echter Bildschirm, erfundene Demodaten), hell oder dunkel wie die Seite.
 * Geladen wird nur ein Bild: <picture> wählt die Breite, die ausgeblendete Theme-Fassung bleibt dank loading="lazy" ungeladen.
 */
export function HeroShot() {
  return (
    <figure className="mx-auto w-full max-w-xl lg:max-w-none">
      <PreloadShot shot={SHOTS.kalender} sizes={WIDE_SIZES} media="(min-width: 640px)" />
      <PreloadShot shot={KALENDER_PHONE} sizes="100vw" media="(max-width: 639.98px)" />
      <div className="relative overflow-hidden rounded-2xl border border-border-strong/60 bg-surface shadow-[0_18px_48px_-24px_rgb(15_42_46/0.45)]">
        <HeroPicture theme="src" className="block dark:hidden" />
        <HeroPicture theme="darkSrc" className="hidden dark:block" />
        {MARKS.map((m, i) => (
          <span key={m.text} aria-hidden style={{ left: `${m.x}%`, top: `${m.y}%` }} className="absolute hidden size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-[#0f2a2e] text-sm font-bold text-white ring-2 ring-white sm:inline-flex">
            {i + 1}
          </span>
        ))}
      </div>
      <figcaption className="mt-3 text-sm">
        <ol className="hidden flex-wrap gap-x-5 gap-y-1 font-medium sm:flex">
          {MARKS.map((m, i) => (
            <li key={m.text}><span className="font-bold text-primary">{i + 1}</span> {m.text}</li>
          ))}
        </ol>
        <span className="mt-1 block text-xs text-muted">Echter Bildschirm aus PodoHero mit erfundenen Demodaten.</span>
      </figcaption>
    </figure>
  );
}
