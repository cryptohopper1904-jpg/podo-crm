"use client";

import { useActionState } from "react";
import { keepValues } from "@/lib/forms";
import { Button, Field, FormError, FormSuccess, Input } from "@/components/ui";
import { treatmentStartAction, type TreatmentStartState } from "./actions";

/** Übernommene Verordnung: Wann war die erste Behandlung? Bestimmt die Zuzahlung je Verordnung (10 € bzw. 15 €). */
export function TreatmentStartForm({ id, patientId, min, max, unclear, defaultValue }: { id: string; patientId: string; min: string; max: string; unclear: boolean; defaultValue: string }) {
  const [state, action, pending] = useActionState<TreatmentStartState, FormData>(treatmentStartAction, undefined);
  return (
    <form onSubmit={keepValues(action)} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="patientId" value={patientId} />
      <FormError message={state?.error} />
      {state?.ok ? <FormSuccess message={state.ok} /> : null}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Erste Behandlung im bisherigen Programm">
          <Input type="date" name="startedOn" min={min} max={max} defaultValue={defaultValue} />
        </Field>
        <Button type="submit" name="mode" value="date" variant={unclear ? "primary" : "secondary"} disabled={pending}>Datum speichern</Button>
        <Button type="submit" name="mode" value="here" variant="secondary" disabled={pending}>Dort wurde noch nicht behandelt</Button>
      </div>
    </form>
  );
}
