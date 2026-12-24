"use client";

import { keepValues, useSubmitLock, withConnection } from "@/lib/forms";
import { useActionState, type ComponentProps, type ReactNode } from "react";
import { Button, FormActions, FormError, FormSuccess } from "./ui";

type State = { error?: string; ok?: string } | undefined;

/**
 * Kleines Formular-Gerüst für Server Actions mit Erfolg/Fehler-Anzeige.
 * Fehler: oben im Formular (wird beim Absenden angesprungen, auch bei gleicher Meldung) und kurz neben dem Knopf.
 * Beim Speichern bleibt der Knopf fokussierbar (aria-disabled), sonst fiele der Tastatur-Fokus auf die Seite zurück;
 * ein zweites Absenden sperrt useSubmitLock.
 * Bricht die Verbindung ab, bleiben Formular und Eingaben stehen (withConnection).
 * `stickyActions`: Knopfleiste bei langen Formularen am unteren Rand halten (FormActions).
 */
export function ActionForm({
  action,
  children,
  submit = "Speichern",
  className = "flex flex-col gap-4",
  stickyActions = false,
  variant = "primary",
  id,
  before,
  extra,
  hideSubmit = false,
}: {
  action: (s: State, f: FormData) => Promise<State>;
  children: ReactNode;
  submit?: string;
  className?: string;
  stickyActions?: boolean;
  /** Gewicht des Knopfs: je Karte/Seite nur eine Hauptaktion (primary), alles andere secondary/ghost */
  variant?: ComponentProps<typeof Button>["variant"];
  /** id des Formulars – ein Knopf an anderer Stelle kann es mit `form={id}` absenden */
  id?: string;
  /** Hauptaktion vor dem Absenden in derselben Zeile (z. B. „Anrufen“ vor „Erledigt“) */
  before?: ReactNode;
  /** weitere Knöpfe in derselben Zeile neben dem Absenden (z. B. ein Knopf eines anderen Formulars) */
  extra?: ReactNode;
  /** ohne eigenen Knopf (wird über `form={id}` von außen abgeschickt); Meldungen erscheinen trotzdem hier */
  hideSubmit?: boolean;
}) {
  const [state, run, pending] = useActionState(withConnection(action), undefined);
  const locked = useSubmitLock(pending);
  return (
    <form id={id} onSubmit={locked(keepValues(run))} className={className} aria-busy={pending || undefined}>
      <FormError message={state?.error} revealKey={state} />
      <FormSuccess message={state?.ok} />
      {children}
      {hideSubmit ? null : (
        <FormActions sticky={stickyActions} error={pending ? null : state?.error}>
          {before}
          <Button type="submit" variant={variant} aria-disabled={pending || undefined}>{pending ? "Wird gespeichert …" : submit}</Button>
          {extra}
        </FormActions>
      )}
    </form>
  );
}
