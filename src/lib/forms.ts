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

export const NOTHING_SAVED = "Keine Verbindung – es wurde nichts gespeichert. Deine Eingaben stehen noch hier. Bitte speichere erneut, sobald du wieder Internet hast.";
export const SAVE_UNCLEAR = "Die Verbindung ist abgebrochen. Bitte prüfe, ob gespeichert wurde, bevor du es erneut versuchst. Deine Eingaben stehen noch hier.";

/**
 * Kam die Antwort der Server Action nicht an? Meldungen der Browser für ein gescheitertes `fetch` (Chrome, Firefox, Safari),
 * abgerissene Antwort und Fehlerseite eines Vorschalt-Servers. Weiterleitungen (redirect/notFound) und Fehler aus der
 * Anwendung tragen `digest` und zählen nie dazu.
 */
export function isConnectionError(e: unknown): boolean {
  if (!(e instanceof Error) || "digest" in e) return false;
  if (e instanceof TypeError) return /failed to fetch|networkerror|network error|load failed|connection was lost|internet connection|error in input stream/i.test(e.message);
  return /^connection closed|unexpected response was received from the server/i.test(e.message);
}

/**
 * Server Action, bei der ein Verbindungsabbruch als Meldung im Formular erscheint, statt die Seite samt Eingaben durch die
 * Fehlerseite zu ersetzen. War das Gerät beim Absenden offline, wurde sicher nichts gespeichert; sonst ist der Ausgang
 * offen (vom bisherigen Stand bleiben Zusatzfelder wie Rückfragen stehen, Meldungen an einzelnen Feldern nicht; `unclear`: eigener Text, wenn ein zweiter Versuch gefahrlos ist). Alles andere wird durchgereicht.
 */
export function withConnection<S extends { error?: string } | undefined>(action: (s: S, f: FormData) => Promise<S>, unclear = SAVE_UNCLEAR) {
  return async (s: S, f: FormData): Promise<S> => {
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    try {
      return await action(s, f);
    } catch (e) {
      if (!isConnectionError(e)) throw e;
      return { ...s, ok: undefined, fieldErrors: undefined, field: undefined, error: offline ? NOTHING_SAVED : unclear } as S;
    }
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
