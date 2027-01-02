"use client";

import { useActionState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { keepValues } from "@/lib/forms";
import { addAdminAction, removeAdminAction } from "./actions";

export function AddAdminForm() {
  const [state, action, pending] = useActionState(addAdminAction, undefined);
  return (
    <form key={state?.round ?? 0} onSubmit={keepValues(action)} className="mt-4 flex max-w-xl flex-col gap-3">
      <Field label="Name"><Input name="name" required minLength={2} maxLength={120} autoComplete="off" /></Field>
      <Field label="E-Mail-Adresse" hint="Gibt es dazu schon ein Konto, bekommt es die Admin-Rechte dazu. Zur Sicherheit muss die Person dann Passwort und Zwei-Faktor-Anmeldung neu einrichten.">
        <Input name="email" type="email" required maxLength={254} autoComplete="off" />
      </Field>
      <Field label="Dein Passwort zur Bestätigung"><Input name="password" type="password" required autoComplete="current-password" /></Field>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" name="checked" required className="size-5 shrink-0" />
        Die Adresse gehört dieser Person, und sie darf die Daten aller Praxen in der Plattform-Konsole sehen und ändern.
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? "Speichern …" : "Admin hinzufügen"}</Button>
        {state?.ok ? <span role="status" className="text-sm text-success">{state.ok}</span> : null}
        {state?.error ? <span role="alert" className="text-sm text-danger">{state.error}</span> : null}
      </div>
    </form>
  );
}

export function RemoveAdminForm({ userId, name }: { userId: string; name: string }) {
  const [state, action, pending] = useActionState(removeAdminAction, undefined);
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-danger">Admin-Rechte entziehen</summary>
      <form action={action} className="mt-2 flex flex-col gap-2">
        <input type="hidden" name="userId" value={userId} />
        <p className="text-sm text-muted">{name} wird sofort abgemeldet. Das Konto und die eigene Praxis bleiben bestehen.</p>
        <Field label="Dein Passwort zur Bestätigung"><Input name="password" type="password" required autoComplete="current-password" /></Field>
        <div><Button type="submit" variant="secondary" disabled={pending}>{pending ? "Speichern …" : "Rechte entziehen"}</Button></div>
        {state?.error ? <p role="alert" className="text-sm text-danger">{state.error}</p> : null}
      </form>
    </details>
  );
}
