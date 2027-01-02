"use client";

import { useActionState, useState } from "react";
import { Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { keepValues } from "@/lib/forms";
import { requestPracticeDeletionAction, withdrawPracticeDeletionAction } from "./deletion-actions";

type Kind = "request" | "test";

/** Nur Hauptadmin: Praxisname, Bestätigung und eigenes Passwort. „test“ nur in der Testphase ohne Abo. */
export function DeletePracticeForm({ organizationId, name, canDeleteTest, patients, invoices }: { organizationId: string; name: string; canDeleteTest: boolean; patients: number; invoices: number }) {
  const [state, run, pending] = useActionState(requestPracticeDeletionAction, undefined);
  const [kind, setKind] = useState<Kind>("request");
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-danger">Praxis löschen</summary>
      <form onSubmit={keepValues(run)} className="mt-2 flex max-w-md flex-col gap-3">
        <input type="hidden" name="organizationId" value={organizationId} />
        <p className="text-sm">Gespeichert: {patients} Patient:innen und {invoices} Rechnungen.</p>
        {canDeleteTest ? (
          <Field label="Was für eine Praxis ist das?">
            <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              <option value="request">Praxis mit echten Daten</option>
              <option value="test">Testpraxis ohne echte Daten</option>
            </Select>
          </Field>
        ) : (
          <input type="hidden" name="kind" value="request" />
        )}
        <p className="text-sm text-muted">
          {kind === "test"
            ? "Wird im nächsten nächtlichen Lauf, frühestens in 6 Stunden, mit allen Daten und Zugängen endgültig gelöscht. Bis dahin kannst du es zurücknehmen."
            : "Wird nach 30 Tagen endgültig gelöscht. Die Inhaber:in bekommt eine E-Mail und kann bis dahin Daten exportieren oder die Löschung zurücknehmen. Ein Abo endet zum Ende des Abrechnungszeitraums."}
        </p>
        <Checkbox
          key={kind}
          name="confirm"
          required
          label={kind === "test" ? "Hier sind keine echten Patient:innen, Rechnungen oder Kasseneinnahmen gespeichert." : "Die Praxis hat die Löschung verlangt oder ihr zugestimmt."}
        />
        <Field label={`Zur Bestätigung den Praxisnamen eingeben: „${name}“`}><Input name="confirmName" required autoComplete="off" spellCheck={false} /></Field>
        <Field label="Dein Passwort zur Bestätigung"><Input name="password" type="password" required autoComplete="current-password" /></Field>
        <div><Button type="submit" variant="danger" disabled={pending}>{pending ? "Speichern …" : "Praxis löschen"}</Button></div>
        {state?.error ? <p role="alert" className="text-sm text-danger">{state.error}</p> : null}
      </form>
    </details>
  );
}

export function WithdrawDeletionForm({ organizationId }: { organizationId: string }) {
  const [state, run, pending] = useActionState(withdrawPracticeDeletionAction, undefined);
  return (
    <form action={run}>
      <input type="hidden" name="organizationId" value={organizationId} />
      <button disabled={pending} className="min-h-11 text-sm font-semibold text-primary">{pending ? "Speichern …" : "Löschung zurücknehmen"}</button>
      {state?.error ? <p role="alert" className="text-sm text-danger">{state.error}</p> : null}
    </form>
  );
}
