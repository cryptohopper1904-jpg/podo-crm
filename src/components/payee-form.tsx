"use client";

import type { ComponentProps } from "react";
import { SUPPORT_PAYEE_MESSAGE } from "@/integrations/support-guard";
import { ActionForm } from "./action-form";

/**
 * Formular mit Angaben, die den Zahlungsempfänger bestimmen: im Support-Modus nur zum Ansehen (ohne Speichern). Die
 * eigentliche Sperre liegt in den Server Actions (src/app/(app)/einstellungen/actions.ts).
 */
export function PayeeForm({ support, children, ...form }: ComponentProps<typeof ActionForm> & { support: boolean }) {
  if (!support) return <ActionForm {...form}>{children}</ActionForm>;
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm">{SUPPORT_PAYEE_MESSAGE}</p>
      <fieldset disabled className="flex min-w-0 flex-col gap-4">{children}</fieldset>
    </div>
  );
}
