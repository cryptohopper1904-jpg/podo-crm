import Image, { getImageProps } from "next/image";
import { cx } from "@/components/ui";
import type { Screenshot } from "./screenshots";

/**
 * Screenshot im Geräterahmen (Browserfenster / iPad / Smartphone). Hell- und Dunkel-Variante werden
 * per CSS umgeschaltet (data-theme); das ausgeblendete Bild lädt dank loading="lazy" nicht mit. `eager` = hohe Priorität.
 */
export function ScreenshotFrame({
  shot,
  sizes,
  eager = false,
  className,
  showCaption = true,
}: {
  shot: Screenshot;
  sizes: string;
  eager?: boolean;
  className?: string;
  showCaption?: boolean;
}) {
  const frame =
    shot.device === "desktop"
      ? "rounded-xl border border-border-strong/60 bg-surface shadow-[0_18px_48px_-24px_rgb(15_42_46/0.45)]"
      : shot.device === "ipad"
        ? "rounded-[22px] border-[7px] border-[#10272b] bg-[#10272b] shadow-[0_18px_48px_-24px_rgb(15_42_46/0.5)] dark:border-[#2a4549]"
        : "mx-auto max-w-[260px] rounded-[30px] border-[7px] border-[#10272b] bg-[#10272b] shadow-[0_18px_48px_-24px_rgb(15_42_46/0.5)] dark:border-[#2a4549]";
  return (
    <figure className={cx("min-w-0", className)}>
      <div className={cx("overflow-hidden", frame)}>
        {shot.device === "desktop" ? (
          <div aria-hidden className="flex h-6 items-center gap-1.5 border-b border-border bg-surface-2 px-3">
            <span className="size-2.5 rounded-full bg-border-strong" />
            <span className="size-2.5 rounded-full bg-border-strong" />
            <span className="size-2.5 rounded-full bg-border-strong" />
          </div>
        ) : null}
        <div className={shot.device === "desktop" ? "" : "overflow-hidden rounded-[15px]"}>
          <ShotImage shot={shot} sizes={sizes} high={eager} />
        </div>
      </div>
      {showCaption ? <figcaption className="mt-3 text-sm text-muted">{shot.caption}</figcaption> : null}
    </figure>
  );
}

/**
 * Hauptbild einer Seite vorab laden – nur die Fassung zur Systemeinstellung. Lazy-Bilder startet der Browser sonst erst nach
 * dem Layout (auf dem Handy über eine Sekunde später). Weicht das gewählte Theme vom System ab, lädt ein Bild zusätzlich.
 */
export function PreloadShot({ shot, sizes, media }: { shot: Screenshot; sizes: string; media?: string }) {
  return (["src", "darkSrc"] as const).map((theme) => {
    const { props } = getImageProps({ src: shot[theme], alt: "", width: shot.width, height: shot.height, sizes });
    const scheme = `(prefers-color-scheme: ${theme === "darkSrc" ? "dark" : "light"})`;
    return <link key={theme} rel="preload" as="image" href={props.src} imageSrcSet={props.srcSet} imageSizes={sizes} fetchPriority="high" media={media ? `${scheme} and ${media}` : scheme} />;
  });
}

/**
 * Nur das Bild (ohne Rahmen), hell/dunkel umschaltend – z. B. für Karten. decorative: leeres alt (Text steht daneben,
 * z. B. im Link). Beide Fassungen sind immer lazy, auch bei `high`: Mit loading="eager" lüde der Browser auch die
 * ausgeblendete Fassung (das Theme steht erst per Skript in data-theme fest, <picture media> kann es nicht wissen).
 */
export function ShotImage({ shot, sizes, className = "w-full", decorative = false, high = false }: { shot: Screenshot; sizes: string; className?: string; decorative?: boolean; high?: boolean }) {
  const img = (src: string, theme: string) => (
    <Image src={src} alt={decorative ? "" : shot.alt} width={shot.width} height={shot.height} sizes={sizes} loading="lazy" fetchPriority={high ? "high" : undefined} className={cx("h-auto", className, theme)} />
  );
  return (
    <>
      {high ? <PreloadShot shot={shot} sizes={sizes} /> : null}
      {img(shot.src, "block dark:hidden")}
      {img(shot.darkSrc, "hidden dark:block")}
    </>
  );
}

/** Einheitlicher Hinweis unter Galerien */
export function DemoDataNote({ className }: { className?: string }) {
  return (
    <p className={cx("text-xs text-muted", className)}>
      Echte Bildschirmfotos aus PodoHero mit erfundenen Demodaten (Namen, Adressen und Befunde sind ausgedacht).
    </p>
  );
}
