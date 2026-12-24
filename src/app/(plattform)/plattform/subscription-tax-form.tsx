"use client";

import { useActionState } from "react";
import { Button, Checkbox } from "@/components/ui";
import { FormError, FormSuccess } from "@/components/form-error";
import { addSubscriptionTaxAction } from "./actions";

export function SubscriptionTaxForm({ organizationId }: { organizationId: string }) {
  const [state, run, pending] = useActionState(addSubscriptionTaxAction, undefined);
  return (
    <form action={run} className="mt-2 flex flex-col items-start gap-2">
      <input type="hidden" name="organizationId" value={organizationId} />
      <FormError message={state?.error} />
      <FormSuccess message={state?.ok} />
      <Checkbox name="confirm" required label="Die Praxis weiß, dass ab der nächsten Rechnung 19 % USt dazukommen." />
      <Button type="submit" variant="secondary" disabled={pending}>{pending ? "…" : "Umsatzsteuer ab nächster Rechnung"}</Button>
    </form>
  );
}
