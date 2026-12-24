"use client";

import { Checkbox, Select } from "@/components/ui";
import { dateDe } from "@/lib/format";
import type { DistributionQuestion } from "@/lib/rules/position-days";

/**
 * Rückfrage vor „abrechnungsreif“: Welche Leistungen wurden an welchem Tag erbracht? Nur, wenn es sich nicht eindeutig
 * ergibt (src/lib/rules/position-days.ts). Nach dem Eintragen wird derselbe Knopf noch einmal gedrückt.
 */
export function DistributionConfirm({ question: q }: { question: DistributionQuestion }) {
  const given = (date: string, code: string) => q.suggested.find((l) => l.date === date && l.position === code)?.units ?? 0;
  return (
    <fieldset className="flex flex-col gap-3 rounded-xl border border-border p-3 text-sm">
      <legend className="px-1 font-semibold">Erbrachte Leistungen je Tag</legend>
      <input type="hidden" name="distributionAsked" value="1" />
      <p className="text-muted">{q.positions.map((p) => `${p.code} ${p.label === p.code ? "" : p.label} (verordnet: ${p.units})`).join(" · ")}</p>
      {q.days.map((d) => (
        <div key={d} role="group" aria-label={`Leistungen am ${dateDe(d)}`} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-2">
          <span className="w-24 font-semibold tabular-nums">{dateDe(d)}</span>
          {q.positions.map((p) =>
            p.maxPerDay > 1 ? (
              <label key={p.code} className="flex items-center gap-2">
                <span title={p.label}>{p.code}</span>
                <Select name={`dist:${d}|${p.code}`} defaultValue={String(given(d, p.code))} className="w-20" aria-label={`${p.code} am ${dateDe(d)}`}>
                  {Array.from({ length: p.maxPerDay + 1 }, (_, i) => <option key={i} value={i}>{i} ×</option>)}
                </Select>
              </label>
            ) : (
              <Checkbox key={p.code} name={`dist:${d}|${p.code}`} value="1" defaultChecked={given(d, p.code) > 0} label={p.code} />
            ),
          )}
        </div>
      ))}
      <Checkbox name="emptyDaysOk" label="An Tagen ohne Eintrag wurde nichts abgegeben" />
      <p className="text-xs text-muted">Danach den Knopf noch einmal drücken. Die Angaben stehen im Leistungsnachweis und werden protokolliert.</p>
    </fieldset>
  );
}
