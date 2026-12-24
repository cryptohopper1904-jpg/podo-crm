"use client";

import { createContext, useActionState, useContext, useState, type FormEvent, type ReactNode } from "react";
import { Button, FormError, FormSuccess } from "@/components/ui";
import { keepValues } from "@/lib/forms";
import { cancelPortalAppointmentAction, type PortalCancelState } from "@/server/portal";

type Cancel = { state: PortalCancelState; pending: boolean; /** zuletzt abgesendeter Termin */ current: string | null; submit: (appointmentId: string, e: FormEvent<HTMLFormElement>) => void };
const CancelContext = createContext<Cancel | null>(null);

/**
 * Klammer um die Terminliste mit der Bestätigung einer Absage: Nach der Absage lädt die Seite neu, und der Listeneintrag
 * samt Knopf verschwindet. Zustand und Meldung liegen deshalb hier außerhalb der Liste – die Meldung bleibt stehen und
 * bekommt den Fokus (sonst fiele er auf <body>, und nichts würde vorgelesen).
 */
export function CancelArea({ children }: { children: ReactNode }) {
  const [state, action, pending] = useActionState(cancelPortalAppointmentAction, undefined);
  const [current, setCurrent] = useState<string | null>(null);
  const submit: Cancel["submit"] = (appointmentId, e) => {
    setCurrent(appointmentId);
    keepValues(action)(e);
  };
  return (
    <CancelContext value={{ state, pending, current, submit }}>
      <FormSuccess message={state?.ok} focus />
      {children}
    </CancelContext>
  );
}

export function CancelAppointmentButton({ appointmentId, label }: { appointmentId: string; label: string }) {
  const c = useContext(CancelContext);
  if (!c) throw new Error("CancelAppointmentButton braucht CancelArea");
  const mine = c.current === appointmentId;
  const error = mine && c.state?.error ? `${c.state.error}${c.state.phone ? ` Telefon: ${c.state.phone}` : ""}` : null;
  return (
    <form
      onSubmit={(e) => {
        if (!window.confirm(`Termin am ${label} wirklich absagen?`)) return e.preventDefault();
        c.submit(appointmentId, e);
      }}
      className="flex flex-col items-end gap-2"
    >
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <Button type="submit" variant="danger" disabled={c.pending}>{mine && c.pending ? "Sage ab …" : "Termin absagen"}</Button>
      <FormError message={error} revealKey={mine ? c.state : undefined} />
    </form>
  );
}
