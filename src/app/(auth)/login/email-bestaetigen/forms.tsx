"use client";

import { useActionState } from "react";
import { Button, FormError } from "@/components/ui";
import { confirmEmailAction, sendEmailVerificationAction } from "../../email-actions";

/** Link an die eigene Adresse schicken */
export function SendLinkForm() {
  const [state, action, pending] = useActionState(sendEmailVerificationAction, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <FormError message={state?.error} revealKey={state} />
      {state?.ok ? <p role="status" className="rounded-xl bg-primary-soft p-3 text-sm">{state.ok}</p> : null}
      <Button type="submit" disabled={pending}>{pending ? "Sende …" : state?.ok ? "Link erneut senden" : "Bestätigungslink senden"}</Button>
    </form>
  );
}

/** Erst der Klick löst den Link ein – das Vorab-Öffnen durch Mail-Scanner verbraucht ihn nicht */
export function ConfirmForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(confirmEmailAction, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <FormError message={state?.error} revealKey={state} />
      <input type="hidden" name="token" value={token} />
      <Button type="submit" disabled={pending}>{pending ? "Prüfe …" : "E-Mail-Adresse bestätigen"}</Button>
    </form>
  );
}
