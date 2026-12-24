"use client";

import { startTransition, useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * React 19 setzt Formulare nach einer Server Action automatisch zurück – auch bei Fehlern.
 * Das wäre in der Praxis fatal (z. B. Doku-Felder weg nach einer Validierungsmeldung).
 * `keepValues(dispatch)` sendet das Formular ohne Zurücksetzen. Der auslösende Button
 * (name/value, z. B. „Gegenzeichnen“) wird mitgeschickt.
 */
export function keepValues(dispatch: (fd: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
    const fd = new FormData(e.currentTarget, submitter ?? undefined);
    startTransition(() => dispatch(fd));
  };
}

type SubmitHandler = (e: FormEvent<HTMLFormElement>) => void;

/**
 * Sperre gegen doppeltes Absenden für Formulare, deren Knopf während des Speicherns nur `aria-disabled` ist (ein echtes
 * `disabled` nimmt dem Knopf den Fokus). Das erste Absenden wird angenommen, jedes weitere (Klick, Doppelklick, Enter im
 * Feld) verworfen, bis die Aktion gelaufen und beendet ist (`sync` mit dem pending-Stand nach jedem Wechsel).
 */
export function submitLock() {
  let busy = false;
  let started = false;
  return {
    wrap:
      (handler: SubmitHandler): SubmitHandler =>
      (e) => {
        if (busy) return e.preventDefault();
        busy = true;
        handler(e);
      },
    sync(pending: boolean) {
      if (pending) started = true;
      else if (started) busy = started = false;
    },
  };
}

/** `submitLock` für useActionState: frei, sobald die Aktion fertig ist */
export function useSubmitLock(pending: boolean) {
  const [lock] = useState(submitLock);
  useEffect(() => lock.sync(pending), [lock, pending]);
  return useCallback((handler: SubmitHandler) => lock.wrap(handler), [lock]);
}
