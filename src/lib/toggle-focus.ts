"use client";

import { useEffect, useRef } from "react";

/**
 * Knopf, der sich beim Klick durch ein Formular ersetzt (z. B. „Stornieren“): Ohne Zutun ginge der Fokus verloren und
 * Tastatur bzw. Screenreader stünden wieder am Seitenanfang. Nach dem Öffnen steht er auf der Überschrift des Formulars
 * (`heading`, braucht tabIndex={-1}), nach dem Schließen wieder auf dem Knopf (`opener`).
 */
export function useToggleFocus<H extends HTMLElement = HTMLHeadingElement>(open: boolean) {
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<H>(null);
  const before = useRef(open);
  useEffect(() => {
    if (before.current === open) return;
    before.current = open;
    (open ? heading.current : opener.current)?.focus();
  }, [open]);
  return { opener, heading };
}
