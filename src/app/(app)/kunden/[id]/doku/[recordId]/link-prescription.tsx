"use client";

import { useActionState } from "react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { PrivateDocumentsConfirm } from "@/components/private-documents-confirm";
import { keepValues, withConnection } from "@/lib/forms";
import { linkPrescriptionAction, type LinkState } from "../actions";

/** Ein zweites Zuordnen zählt nichts doppelt: Der Server meldet dann, dass der Eintrag schon zugeordnet ist */
const link = withConnection<LinkState>(linkPrescriptionAction, "Die Verbindung ist abgebrochen – unklar, ob schon zugeordnet wurde. Versuche es bitte noch einmal: Eine Einheit wird dabei nicht doppelt gezählt.");

/** Behandlung ohne Verordnung nachträglich zuordnen; nicht mögliche Verordnungen stehen mit Grund darunter */
export function LinkPrescription({ recordId, patientId, options }: { recordId: string; patientId: string; options: { id: string; label: string; reason: string | null }[] }) {
  const [state, action, pending] = useActionState<LinkState, FormData>(link, undefined);
  const open = options.filter((o) => !o.reason);
  const closed = options.filter((o) => o.reason);
  return (
    <details className="mt-6 rounded-2xl border border-border p-4">
      <summary className="cursor-pointer font-semibold">Vergessen? Behandlung nachträglich einer Verordnung zuordnen</summary>
      <p className="mt-2 text-sm text-muted">Der Eintrag bleibt unverändert. Die Zuordnung wird mit Begründung, Name und Datum vermerkt, zählt eine Einheit der Verordnung und lässt sich nicht zurücknehmen.</p>
      {open.length ? (
        <form onSubmit={keepValues(action)} className="mt-3 flex flex-col gap-3">
          <input type="hidden" name="recordId" value={recordId} />
          <input type="hidden" name="patientId" value={patientId} />
          <Field label="Verordnung">
            <Select name="prescriptionId" required defaultValue={open.length === 1 ? open[0].id : ""}>
              <option value="">– bitte wählen –</option>
              {open.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label="Begründung"><Input name="note" required minLength={5} maxLength={500} placeholder="z. B. Verordnung beim Speichern nicht ausgewählt" /></Field>
          {state?.deviationText ? (
            <Field label="Begründung der Frequenzabweichung (Pflicht)" hint={state.deviationText}>
              <Textarea name="frequencyDeviationNote" rows={2} required minLength={5} maxLength={500} />
            </Field>
          ) : null}
          {state?.confirm && state.error ? <PrivateDocumentsConfirm message={state.error} documents={state.confirm} /> : <FormError message={state?.error} />}
          <div><Button type="submit" variant="secondary" disabled={pending}>Verordnung zuordnen</Button></div>
        </form>
      ) : null}
      {closed.length ? (
        <ul className="mt-3 flex flex-col gap-1 text-sm text-muted" aria-label="Nicht möglich">
          {closed.map((o) => <li key={o.id}>{o.label}: {o.reason}</li>)}
        </ul>
      ) : null}
    </details>
  );
}
