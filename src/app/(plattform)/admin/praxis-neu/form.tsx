"use client";

import { useActionState } from "react";
import { Button, Checkbox, Field, Input, LinkButton, Select } from "@/components/ui";
import { PRIVATE_ONLY_LABEL } from "@/lib/features";
import { STATES } from "@/lib/holidays";
import { keepValues } from "@/lib/forms";
import { createPracticeAction } from "./actions";

export function CreatePracticeForm() {
  const [state, action, pending] = useActionState(createPracticeAction, undefined);
  if (state?.practice) {
    const p = state.practice;
    return (
      <div role="status" className="flex flex-col gap-3">
        <h2 className="font-display text-xl font-semibold">{p.name} ist angelegt</h2>
        <p className={p.mailFailed ? "text-sm text-danger" : "text-sm"}>{p.message}</p>
        <div><LinkButton href={`/admin#praxis-${p.id}`}>Zur Praxis in der Übersicht</LinkButton></div>
      </div>
    );
  }
  return (
    <form onSubmit={keepValues(action)} className="flex flex-col gap-4">
      <Field label="Praxisname"><Input name="name" required minLength={2} maxLength={120} autoComplete="off" /></Field>
      <Field label="Bundesland" hint="Bestimmt die Feiertage im Kalender.">
        <Select name="state" defaultValue="" required>
          <option value="" disabled>Bitte wählen</option>
          {Object.entries(STATES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </Select>
      </Field>
      <Checkbox name="privateOnly" label={PRIVATE_ONLY_LABEL} />
      <Field label="Name der Inhaberin bzw. des Inhabers"><Input name="ownerName" required minLength={2} maxLength={120} autoComplete="off" /></Field>
      <Field label="E-Mail-Adresse der Inhaberin bzw. des Inhabers" hint="Gibt es dazu schon ein Konto, kommt die Praxis dort dazu.">
        <Input name="ownerEmail" type="email" required maxLength={254} autoComplete="off" />
      </Field>
      <Checkbox name="checked" required label="Ich habe geprüft, dass die Adresse dieser Person gehört." />
      {state?.error ? <p role="alert" className="text-sm text-danger">{state.error}</p> : null}
      <div><Button type="submit" disabled={pending}>{pending ? "Wird angelegt …" : "Praxis anlegen"}</Button></div>
    </form>
  );
}
