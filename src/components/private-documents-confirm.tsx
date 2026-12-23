"use client";

import Link from "next/link";
import { useState } from "react";
import { Checkbox } from "@/components/ui";

export type ConfirmDocument = { id: string; number: string | null; label: string };

/**
 * Rückfrage „privat gegen Kasse“: Es gibt schon private Belege zu diesen Behandlungen. Bestätigt werden genau die
 * angezeigten Belege; kommt ein weiterer dazu, ist der Haken wieder aus. Zuvor bestätigte gehen weiter mit.
 */
export function PrivateDocumentsConfirm({ message, documents }: { message: string; documents: ConfirmDocument[] }) {
  const [acks, setAcks] = useState<string[]>([]);
  const ids = documents.map((d) => d.id);
  const checked = ids.every((id) => acks.includes(id));
  return (
    <div role="alert" className="rounded-xl bg-warn-soft p-3 text-sm text-warn-soft-text">
      <p className="font-semibold">{message}</p>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
        {documents.map((d) => (
          <Link key={d.id} href={`/rechnungen/${d.id}`} target="_blank" className="font-semibold underline">{d.label} {d.number} ansehen</Link>
        ))}
      </p>
      <Checkbox checked={checked} onChange={(e) => setAcks((l) => [...l.filter((x) => !ids.includes(x)), ...(e.target.checked ? ids : [])])} label="Es sind zusätzliche private Leistungen – trotzdem mit der Krankenkasse abrechnen (wird protokolliert)" />
      {acks.map((id) => <input key={id} type="hidden" name="privateAck" value={id} />)}
    </div>
  );
}
