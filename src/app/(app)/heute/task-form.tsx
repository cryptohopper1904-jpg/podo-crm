"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { keepValues } from "@/lib/forms";
import { Button, Field, FormError, FormSuccess, Input } from "@/components/ui";
import { TASK_PRIVACY_HINT, TASK_TITLE_MAX } from "@/lib/tasks";
import { createTaskAction, type TaskFormState } from "./actions";

/**
 * Neue Aufgabe: Titel, optional Fälligkeit und Link zur Akte (`patient`, vorbelegt über „Aufgabe“ in der Akte).
 * Bei Fehlern bleiben die Eingaben stehen (keepValues), nach dem Anlegen wird das Formular geleert.
 */
export function TaskForm({ patient, todayIso }: { patient: { id: string; name: string } | null; todayIso: string }) {
  const [state, run, pending] = useActionState<TaskFormState, FormData>(createTaskAction, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} noValidate onSubmit={keepValues(run)} className="flex flex-col gap-3" aria-busy={pending || undefined}>
      <FormError message={state?.error} revealKey={state} />
      <FormSuccess message={pending ? undefined : state?.ok} />
      <div className="grid grid-cols-1 gap-3">
        <Field label="Titel" hint={TASK_PRIVACY_HINT}>
          <Input name="title" required maxLength={TASK_TITLE_MAX} placeholder="z. B. Rückruf wegen Terminwunsch" autoComplete="off" />
        </Field>
        <Field label="Fällig am (optional)">
          <Input type="date" name="dueAt" min={todayIso} />
        </Field>
      </div>
      {patient ? (
        <p className="text-sm">
          <input type="hidden" name="patientId" value={patient.id} />
          Link zur Akte: <span className="font-semibold wrap-break-word">{patient.name}</span>{" "}
          <Link href="/heute?aufgabe=neu#aufgaben" className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline">Link entfernen</Link>
        </p>
      ) : (
        <p className="text-[13px] leading-5 text-muted">Mit Link zur Akte: in der Patientenakte auf „Aufgabe“ tippen.</p>
      )}
      <Button type="submit" disabled={pending} className="w-full sm:w-auto sm:self-start">{pending ? "Wird angelegt …" : "Aufgabe anlegen"}</Button>
    </form>
  );
}
