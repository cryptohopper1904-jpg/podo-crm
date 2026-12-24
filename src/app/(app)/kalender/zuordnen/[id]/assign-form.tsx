"use client";

import { useActionState } from "react";
import { PatientSelect } from "@/components/patient-select";
import { Button, FormError, FormSuccess } from "@/components/ui";
import { keepValues } from "@/lib/forms";
import { assignPatientAction } from "../../actions";

/** Manuelle Zuordnung – bewusst ohne automatische Vorauswahl (auch nicht bei gleichem Namen im Titel). */
export function AssignForm({ appointmentId, currentPatientId, past }: { appointmentId: string; /** bisher zugeordnet */ currentPatientId: string | null; past: boolean }) {
  const [state, action, pending] = useActionState(assignPatientAction, undefined);
  return (
    <form onSubmit={keepValues(action)} className="flex flex-col gap-4">
      <FormError message={state?.error} revealKey={state} />
      <FormSuccess message={state?.ok} />
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <input type="hidden" name="expectedPatientId" value={currentPatientId ?? ""} />
      <PatientSelect name="patientId" blockDeceased={!past} />
      <div>
        <Button type="submit" disabled={pending}>{pending ? "…" : "Zuordnen"}</Button>
      </div>
    </form>
  );
}
