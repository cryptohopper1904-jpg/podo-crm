import { getImageProps } from "next/image";
import { KALENDER_PHONE, SHOTS } from "./screenshots";

/** Beschriftungen zum Kalenderbild: Punkt im Bild (Lage in %), Text darunter */
const MARKS = [
  { text: "Risiken stehen am Termin", x: 53, y: 70.5 },
  { text: "Ein Tipp zur Doku", x: 21, y: 45 },
  { text: "Hausbesuch mit Route", x: 68, y: 70.5 },
] as const;

/**
 * Hero der Startseite: ein lesbarer Kalendertag (echter Bildschirm, erfundene Demodaten). Auf dem Smartphone der obere Teil
 * der Handy-Ansicht, ab 640 px der Ausschnitt vom iPad. <picture> lädt je Breite nur ein Bild (Next: getImageProps, Art Direction).
 */
export function HeroShot() {
  const wide = SHOTS.kalender;
  const { props: { srcSet: wideSet } } = getImageProps({ src: wide.src, alt: "", width: wide.width, height: wide.height, sizes: "(min-width: 1024px) 600px, 640px" });
  const { props: phone } = getImageProps({ src: KALENDER_PHONE.src, alt: "Kalendertag in PodoHero mit Terminen, Risiko-Hinweisen wie Diabetes und Schaltflächen für Doku und Losfahren (erfundene Personen)", width: KALENDER_PHONE.width, height: KALENDER_PHONE.height, sizes: "100vw", loading: "eager", fetchPriority: "high" });
  return (
    <figure className="mx-auto w-full max-w-xl lg:max-w-none">
      <div className="relative overflow-hidden rounded-2xl border border-border-strong/60 bg-surface shadow-[0_18px_48px_-24px_rgb(15_42_46/0.45)]">
        <picture>
          <source media="(min-width: 640px)" srcSet={wideSet} sizes="(min-width: 1024px) 600px, 640px" width={wide.width} height={wide.height} />
          {/* eslint-disable-next-line jsx-a11y/alt-text -- alt und Größen kommen aus getImageProps */}
          <img {...phone} className="block h-72 w-full object-cover object-[50%_12%] sm:h-auto" />
        </picture>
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
