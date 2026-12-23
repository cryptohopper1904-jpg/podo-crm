"use client";

import Link from "next/link";
import { useState } from "react";
import { Checkbox } from "@/components/ui";

export type ConfirmDocument = { /** „Verordnung:Beleg“ (src/lib/private-ack.ts) */ key: string; id: string; number: string | null; label: string; /** Verordnung, zu der bestätigt wird */ prescription: string };

/**
 * Rückfrage „privat gegen Kasse“: Es gibt schon private Belege zu diesen Behandlungen. Bestätigt wird je Verordnung für
 * genau die angezeigten Belege; kommt ein weiterer dazu, ist der Haken wieder aus. Zuvor bestätigte gehen weiter mit.
 */
export function PrivateDocumentsConfirm({ message, documents }: { message: string; documents: ConfirmDocument[] }) {
  const [acks, setAcks] = useState<string[]>([]);
  const groups = new Map<string, ConfirmDocument[]>();
  for (const d of documents) {
    const id = d.key.split(":")[0];
    groups.set(id, [...(groups.get(id) ?? []), d]);
  }
  return (
    <div role="alert" className="rounded-xl bg-warn-soft p-3 text-sm text-warn-soft-text">
      <p className="font-semibold">{message}</p>
      {[...groups].map(([id, docs]) => {
        const keys = docs.map((d) => d.key);
        return (
          <div key={id} className="mt-2">
            {groups.size > 1 ? <p className="font-semibold">{docs[0].prescription}</p> : null}
            <p className="flex flex-wrap gap-x-3 gap-y-1">
              {docs.map((d) => (
                <Link key={d.id} href={`/rechnungen/${d.id}`} target="_blank" className="font-semibold underline">{d.label} {d.number} ansehen</Link>
              ))}
            </p>
            <Checkbox checked={keys.every((k) => acks.includes(k))} onChange={(e) => setAcks((l) => [...l.filter((x) => !keys.includes(x)), ...(e.target.checked ? keys : [])])} label="Es sind zusätzliche private Leistungen – trotzdem mit der Krankenkasse abrechnen (wird protokolliert)" />
          </div>
        );
      })}
      {acks.map((k) => <input key={k} type="hidden" name="privateAck" value={k} />)}
    </div>
  );
}
