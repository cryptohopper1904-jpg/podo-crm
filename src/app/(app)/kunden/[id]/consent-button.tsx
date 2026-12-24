"use client";

import { useActionState, useRef, useTransition, type FormEvent } from "react";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui";
import { recordConsentAction } from "../actions";

/**
 * Einwilligung erfassen bzw. widerrufen: eigener Knopf neben dem Status, gespeichert wird erst nach einer Rückfrage.
 * Der Knopf bleibt beim Speichern fokussierbar (aria-disabled), ein zweites Absenden ist gesperrt.
 */
export function ConsentButton({ patientId, type, label, person, granted }: { patientId: string; type: string; label: string; person: string; granted: boolean }) {
  // nur für ein Absenden, bevor die Seite fertig geladen ist – sonst übernimmt `submit`
  const [early, fallback] = useActionState(recordConsentAction, undefined);
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy.current) return;
    const question = granted
      ? `„${label}“ für ${person} widerrufen? Ab sofort gilt die Einwilligung nicht mehr. Der Widerruf wird mit Datum gespeichert.`
      : `Hat ${person} zugestimmt: „${label}“? Nur bestätigen, wenn die Zustimmung wirklich vorliegt. Sie wird mit Datum gespeichert.`;
    if (!window.confirm(question)) return;
    const fd = new FormData(e.currentTarget);
    busy.current = true;
    start(async () => {
      try {
        const res = await recordConsentAction(undefined, fd);
        if (res?.error) toast(res.error, { tone: "error" });
        else toast(`„${label}“ ${granted ? "widerrufen" : "erfasst"}.`);
      } catch {
        toast("Das hat nicht geklappt. Bitte Seite neu laden und noch einmal versuchen.", { tone: "error" });
      } finally {
        busy.current = false;
      }
    });
  };
  return (
    <form action={fallback} onSubmit={submit}>
      <input type="hidden" name="patientId" value={patientId} />
      <input type="hidden" name="type" value={type} />
      <input type="hidden" name="granted" value={granted ? "0" : "1"} />
      <Button type="submit" variant="secondary" className="min-w-28 px-3 text-sm" aria-disabled={pending || undefined} aria-label={`${label}: ${granted ? "Widerrufen" : "Erfassen"}`}>
        {pending ? "Speichert …" : granted ? "Widerrufen" : "Erfassen"}
      </Button>
      {early?.error ? <p role="alert" className="mt-1 text-sm text-accent-soft-text">{early.error}</p> : null}
    </form>
  );
}
