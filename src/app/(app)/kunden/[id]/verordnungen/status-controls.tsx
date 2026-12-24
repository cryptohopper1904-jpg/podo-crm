"use client";

import { keepValues } from "@/lib/forms";
import { useActionState, useState } from "react";
import { Button, Checkbox, FormError, Input } from "@/components/ui";
import { PrivateDocumentsConfirm } from "@/components/private-documents-confirm";
import type { PrescriptionStatus } from "@/lib/rules/prescription";
import { DistributionConfirm } from "./distribution-confirm";
import { prescriptionStatusAction, type PrescriptionFormState } from "./actions";

/** Statuswechsel einer Verordnung (Regeln in src/lib/rules/prescription.ts → canTransition). */
export function StatusControls({ id, patientId, status, unitsUsed, units, openCorrection = false }: { id: string; patientId: string; status: PrescriptionStatus; unitsUsed: number; units: number; openCorrection?: boolean }) {
  const [state, action, pending] = useActionState<PrescriptionFormState, FormData>(prescriptionStatusAction, undefined);
  const [early, setEarly] = useState(false);
  const [reopen, setReopen] = useState(false);
  const [cancel, setCancel] = useState(false);
  const options: [PrescriptionStatus, string, "primary" | "secondary" | "danger"][] = [];
  // nach „Korrektur nötig“ (GKV Paket C) erneut abrechnen: neuer Preis-Snapshot, nächster Abrechnungslauf
  if (status === "completed" || status === "correction_needed") options.push(["billing_ready", status === "correction_needed" ? "Korrigiert – erneut abrechnungsreif" : "Abrechnungsreif", "primary"]);
  // nach Korrektur abrechnungsreif, Vermerk noch offen: zurück nach „Korrektur nötig“ (z. B. doch ohne Neuabrechnung)
  if (status === "billing_ready") options.push(openCorrection ? ["correction_needed", "Zurück zu „Korrektur nötig“", "secondary"] : ["completed", "Abrechnungsreif zurücknehmen", "secondary"]);
  if (status === "open") options.push(["expired", "Als verfallen markieren", "secondary"]);
  // Fristablauf: nur das Erbrachte abrechnen (die Verordnung läuft nicht weiter)
  if (status === "expired" && unitsUsed > 0) options.push(["billing_ready", "Erbrachtes abrechnen", "primary"]);
  const canCancel = status === "open" || status === "active";
  const canRestore = status === "cancelled";
  const canEnd = status === "active" && unitsUsed > 0 && unitsUsed < units;
  // Rückweg aus „Frist überschritten“ nur mit Begründung (wird protokolliert) – src/lib/rules/prescription.ts canTransition
  const canReopen = status === "expired" && unitsUsed < units;
  if (!options.length && !canEnd && !canReopen && !canCancel && !canRestore) return null;
  return (
    <form onSubmit={keepValues(action)} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="patientId" value={patientId} />
      {state?.confirm && state.error ? <PrivateDocumentsConfirm message={state.error} documents={state.confirm} /> : <FormError message={state?.error} />}
      {state?.distribution ? <DistributionConfirm question={state.distribution} /> : null}
      {state?.unitsMax ? <Checkbox name="confirmUnitsMax" label={`Alle ${state.unitsMax.units} Einheiten abrechnen, obwohl die Höchstmenge ${state.unitsMax.max} ist (wird protokolliert)`} /> : null}
      {status === "billing_ready" && openCorrection ? (
        <p className="text-xs text-muted">Korrekturvermerk offen: geht mit dem nächsten Abrechnungslauf als Neuabrechnung. „Zurück zu „Korrektur nötig““ öffnet die Korrektur wieder – z. B. um sie ohne Neuabrechnung abzuschließen (nur, wenn die Verordnung unverändert ist).</p>
      ) : null}
      {state?.warning ? <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-xs font-medium text-warn-soft-text">{state.warning}</p> : null}
      {cancel && canCancel ? (
        <div className="flex flex-col gap-2 rounded-xl border border-border p-3 text-sm">
          <p className="font-semibold">Verordnung wirklich stornieren?</p>
          {unitsUsed > 0 ? (
            <>
              <p>{unitsUsed === 1 ? "Es ist schon 1 Behandlung" : `Es sind schon ${unitsUsed} Behandlungen`} dokumentiert. Nach dem Storno {unitsUsed === 1 ? "wird sie" : "werden sie"} nicht mit der Krankenkasse abgerechnet, und eine schon bezahlte Zuzahlung ist vollständig zu erstatten. Soll das Erbrachte abgerechnet werden, wähle „Behandlung abgebrochen …“.</p>
              <Input name="interruptionNote" placeholder="Begründung (z. B. doppelt erfasst)" required minLength={5} maxLength={500} aria-label="Begründung des Stornos" />
              <Checkbox name="confirmDelivered" required label="Die erbrachten Behandlungen werden nicht über diese Verordnung abgerechnet." />
            </>
          ) : <p>Es wurde noch nicht behandelt. Ein Storno lässt sich mit Begründung zurücknehmen.</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="to" value="cancelled" variant="danger" disabled={pending}>Ja, stornieren</Button>
            <Button type="button" variant="ghost" onClick={() => setCancel(false)}>Abbrechen</Button>
          </div>
        </div>
      ) : reopen && canRestore ? (
        <div className="flex flex-wrap items-end gap-2">
          <Input name="interruptionNote" placeholder="Begründung (z. B. versehentlich storniert)" className="min-w-64 flex-1" required minLength={5} maxLength={500} aria-label="Begründung für die Rücknahme des Stornos" />
          <Button type="submit" name="to" value={unitsUsed > 0 ? "active" : "open"} disabled={pending}>Storno zurücknehmen</Button>
          <Button type="button" variant="ghost" onClick={() => setReopen(false)}>Abbrechen</Button>
        </div>
      ) : reopen && canReopen ? (
        <div className="flex flex-wrap items-end gap-2">
          <Input name="interruptionNote" placeholder="Begründung (z. B. Behandlung hat am … begonnen, Doku nachgetragen)" className="min-w-64 flex-1" required minLength={5} maxLength={500} aria-label="Begründung der Wiederaufnahme" />
          <Button type="submit" name="to" value={unitsUsed > 0 ? "active" : "open"} disabled={pending}>Wieder aufnehmen</Button>
          <Button type="button" variant="ghost" onClick={() => setReopen(false)}>Abbrechen</Button>
        </div>
      ) : early && canEnd ? (
        <div className="flex flex-wrap items-end gap-2">
          <Input name="interruptionNote" placeholder="Grund des Abbruchs (z. B. Behandlungsziel erreicht, Umzug)" className="min-w-64 flex-1" required minLength={5} />
          <Button type="submit" name="to" value="billing_ready" disabled={pending}>Vorzeitig abrechnen</Button>
          <Button type="button" variant="ghost" onClick={() => setEarly(false)}>Abbrechen</Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map(([to, label, variant]) => (
            <Button key={to} type="submit" name="to" value={to} variant={variant} disabled={pending} className="h-10 text-sm">{label}</Button>
          ))}
          {canCancel ? <Button type="button" variant="danger" className="h-10 text-sm" onClick={() => setCancel(true)}>Stornieren …</Button> : null}
          {canRestore ? <Button type="button" variant="secondary" className="h-auto! min-h-11 max-w-full whitespace-normal! py-2 text-sm" onClick={() => setReopen(true)}>Versehentlich storniert – zurücknehmen …</Button> : null}
          {canEnd ? <Button type="button" variant="secondary" className="h-10 text-sm" onClick={() => setEarly(true)}>Behandlung abgebrochen …</Button> : null}
          {canReopen ? <Button type="button" variant="secondary" className="h-auto! min-h-11 max-w-full whitespace-normal! py-2 text-sm" onClick={() => setReopen(true)}>Irrtümlich abgelaufen – wieder aufnehmen …</Button> : null}
        </div>
      )}
    </form>
  );
}
