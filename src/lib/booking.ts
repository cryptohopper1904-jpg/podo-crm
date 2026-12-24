"use client";

import { useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { keepValues, NOTHING_SAVED, useSubmitLock, withConnection } from "./forms";
import { newRequestId } from "./request-id";

export const BOOKING_UNCLEAR =
  "Die Verbindung ist abgebrochen. Ob schon gebucht wurde, ist noch unklar. Deine Eingaben stehen noch hier: Bitte lade die Seite nicht neu und sende sie unverändert noch einmal ab, sobald du wieder Internet hast. Es wird nichts doppelt gebucht. Falls du doch neu geladen hast: Sieh erst im Kassenbuch oder bei den Belegen nach, bevor du neu buchst.";

type State = { error?: string } | undefined;

/**
 * Formular, das Geld bucht oder einen Beleg ausstellt: schickt je Vorgang eine feste Kennung mit (Gegenstück auf dem Server:
 * src/server/form-request.ts). Sie bleibt nach einem Abbruch oder einer Fehlermeldung dieselbe, damit ein zweiter Versuch das
 * erste Ergebnis findet, und wechselt erst nach einer Bestätigung – die nächste Buchung im selben Formular ist eine neue.
 */
export function bookingRequest() {
  let id: string | null = null;
  /** ein Versuch blieb ohne Antwort: „es wurde nichts gespeichert“ stimmt bis zur Bestätigung nicht mehr */
  let unclear = false;
  const done = () => {
    id = null;
    unclear = false;
  };
  return <S extends State>(action: (s: S, f: FormData) => Promise<S>) => {
    const send = withConnection(action, BOOKING_UNCLEAR);
    return async (prev: S, form: FormData): Promise<S> => {
      form.set("requestId", (id ??= newRequestId()));
      let state: S;
      try {
        state = await send(prev, form);
      } catch (e) {
        // Weiterleitung nach dem Buchen (redirect) = bestätigt
        if (String((e as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT")) done();
        throw e;
      }
      if (!state?.error) done();
      const lost = state?.error === BOOKING_UNCLEAR;
      if (lost) unclear = true;
      if (!lost && state?.error !== NOTHING_SAVED) return state;
      // Link und Soll-Bestand gehören zur vorigen Meldung; die Rückfrage „Trotzdem erstellen“ bleibt samt Häkchen stehen
      return { ...state, link: undefined, expected: undefined, error: unclear ? BOOKING_UNCLEAR : NOTHING_SAVED } as S;
    };
  };
}

/**
 * useActionState für Buchungen: `submit` gehört an `<form onSubmit>` (sendet ohne Zurücksetzen, nie doppelt).
 * `reset`: Eingaben nach einer Bestätigung leeren, wenn das Formular offen bleibt – sonst bucht der nächste Klick dasselbe noch einmal.
 */
export function useBooking<S extends State>(action: (s: Awaited<S>, f: FormData) => Promise<S>, { reset = false } = {}) {
  const [request] = useState(bookingRequest);
  const [state, run, pending] = useActionState<S, FormData>(request(action as (s: S, f: FormData) => Promise<S>) as (s: Awaited<S>, f: FormData) => Promise<S>, undefined as Awaited<S>);
  const locked = useSubmitLock(pending);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (reset && state && !state.error) form.current?.reset();
  }, [reset, state]);
  const send = locked(keepValues(run));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    form.current = e.currentTarget;
    send(e);
  };
  return [state, submit, pending] as const;
}
