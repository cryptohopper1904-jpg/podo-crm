"use client";

import { useActionState } from "react";
import { Button, Field, FormError, Input } from "@/components/ui";
import { keepValues } from "@/lib/forms";
import { setOwnPasswordAction } from "../../actions";

export function OwnPasswordForm({ email }: { email: string }) {
  const [state, action, pending] = useActionState(setOwnPasswordAction, undefined);
  return (
    <form onSubmit={keepValues(action)} className="mt-6 flex flex-col gap-4">
      <FormError message={state?.error} revealKey={state} />
      {/* für Passwort-Manager: gehört das neue Passwort zu diesem Konto */}
      <input type="hidden" name="username" autoComplete="username" value={email} readOnly />
      <Field label="Neues Passwort" hint="mindestens 12 Zeichen, nicht das Startpasswort">
        <Input name="password" type="password" autoComplete="new-password" minLength={12} required autoFocus />
      </Field>
      <Field label="Neues Passwort wiederholen">
        <Input name="confirm" type="password" autoComplete="new-password" minLength={12} required />
      </Field>
      <Button type="submit" disabled={pending}>{pending ? "Speichern …" : "Passwort festlegen"}</Button>
    </form>
  );
}
