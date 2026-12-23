import Image from "next/image";
import { cx } from "@/components/ui";
import type { Screenshot } from "./screenshots";

/**
 * Lesbarer Ausschnitt eines Bildschirmfotos: Fenster fester Höhe, Bild oben links angelegt und nur unten/rechts beschnitten.
 * `zoom` = Bildbreite im Verhältnis zum Fenster (Klasse), damit Text auch auf dem Smartphone lesbar bleibt.
 */
export function ShotCrop({ shot, sizes, zoom = "w-[135%] sm:w-full", className }: { shot: Screenshot; sizes: string; zoom?: string; className?: string }) {
  return (
    <div className={cx("overflow-hidden rounded-xl border border-border bg-surface-2", className)}>
      <Image src={shot.src} alt={shot.alt} width={shot.width} height={shot.height} sizes={sizes} loading="lazy" className={cx("block h-auto max-w-none", zoom)} />
    </div>
  );
}
