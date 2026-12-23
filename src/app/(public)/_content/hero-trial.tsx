"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/** Höhe der klebenden Kopfzeile: dahinter gilt der Knopf schon als aus dem Bild */
const HEADER = 64;

/**
 * Testknopf im Kopfbereich der Startseite. Solange er nicht nach oben aus dem Bild gescrollt ist, blendet globals.css die
 * feste Handy-Leiste (mobile-trial-bar.tsx) aus – sonst stünde derselbe Knopf zweimal da. Ohne JavaScript bleibt die
 * Leiste sichtbar (die Regel gilt nur bei `scripting: enabled`).
 */
export function HeroTrial({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setGone(!e.isIntersecting && e.boundingClientRect.bottom <= HEADER), { rootMargin: `-${HEADER}px 0px 0px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} data-hero-trial={gone ? "gone" : "visible"}>{children}</div>;
}
