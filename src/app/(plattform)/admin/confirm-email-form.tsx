"use client";

import { useActionState } from "react";
import { platformConfirmEmailAction } from "@/app/(auth)/email-actions";
import { Button, Field, Input } from "@/components/ui";

/** Adresse eines Kontos von Hand bestätigen – für Server ohne Mailversand oder wenn der Link nicht ankommt */
export function ConfirmEmailForm() {
  const [state, action, pending] = useActionState(platformConfirmEmailAction, undefined);
  return (
    <form action={action} className="mt-3 flex max-w-xl flex-col gap-3">
      <Field label="E-Mail-Adresse des Kontos"><Input name="email" type="email" required autoComplete="off" /></Field>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" name="checked" required className="size-5" />
        Ich habe auf anderem Weg geprüft (z. B. Rückruf), dass die Adresse dieser Person gehört.
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? "Speichern …" : "Adresse bestätigen"}</Button>
        {state?.ok ? <span role="status" className="text-sm text-success">{state.ok}</span> : null}
        {state?.error ? <span role="alert" className="text-sm text-danger">{state.error}</span> : null}
      </div>
    </form>
  );
}
