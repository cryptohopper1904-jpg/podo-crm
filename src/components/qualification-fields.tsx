"use client";

import { useState } from "react";
import { Checkbox, Field, Input, Select } from "@/components/ui";
import { LICENCE_NOTES, QUALIFICATION_HINT, QUALIFICATION_KINDS, QUALIFICATION_LABEL, QUALIFICATION_LIMITS, TITLE_FORM_LABEL, TITLE_FORMS, type Qualification, type QualificationKind } from "@/lib/qualification";

type Props = { initial: Qualification | null; today: string };

/** Einrichtung: alle drei Möglichkeiten zur Auswahl */
export function QualificationFields({ initial, today }: Props) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-semibold">Qualifikation</legend>
      <KindFields kinds={QUALIFICATION_KINDS} start={initial?.kind ?? null} initial={initial} today={today} />
    </fieldset>
  );
}

/**
 * Einstellungen → Praxisdaten: Häkchen wie bei § 19 UStG, die Angaben zur Erlaubnis klappen darunter auf.
 * Ohne Häkchen gilt „ohne Erlaubnis“. Der angezeigte Stand geht mit, damit ein altes Fenster keine neuere Angabe überschreibt.
 */
export function LicenceCheckbox({ initial, today, disabled = false }: Props & { disabled?: boolean }) {
  const licensed = !!initial && initial.kind !== "podologist";
  const [on, setOn] = useState(licensed);
  return (
    <fieldset id="qualifikation" className="flex scroll-mt-24 flex-col gap-2" disabled={disabled}>
      <legend className="sr-only">Heilpraktikererlaubnis</legend>
      <Checkbox checked={on} onChange={(e) => setOn(e.target.checked)} label="Heilpraktikerin oder Heilpraktiker nach § 1 Heilpraktikergesetz (Erlaubnis liegt vor)" />
      {on ? (
        <div className="ml-0 flex flex-col gap-2 sm:ml-8">
          <KindFields kinds={["hp_podology", "hp_full"]} start={licensed ? initial.kind : "hp_podology"} initial={initial} today={today} />
        </div>
      ) : <input type="hidden" name="qualificationKind" value="podologist" />}
      <input type="hidden" name="qualificationBefore" value={JSON.stringify(initial)} />
      {disabled ? <p className="text-sm text-muted">Die Heilpraktikererlaubnis kann nur die Inhaber:in ändern.</p> : null}
    </fieldset>
  );
}

function KindFields({ kinds, start, initial, today }: Props & { kinds: readonly QualificationKind[]; start: QualificationKind | null }) {
  const [kind, setKind] = useState<QualificationKind | null>(start);
  const licence = initial && initial.kind !== "podologist" ? initial : null;
  return (
    <>
      {kinds.map((k) => (
        <label key={k} className="flex cursor-pointer items-start gap-3 rounded-xl border border-border-input p-3 hover:bg-surface-2 has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
          <input type="radio" name="qualificationKind" value={k} checked={kind === k} onChange={() => setKind(k)} className="mt-0.5 size-5 shrink-0 accent-[var(--primary)]" />
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold">{QUALIFICATION_LABEL[k]}</span>
            <span className="block text-sm text-muted">{QUALIFICATION_HINT[k]}</span>
          </span>
        </label>
      ))}
      {kind && kind !== "podologist" ? (
        <div className="mt-2 flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Erlaubnis ausgestellt auf"><Input name="licenceHolder" required defaultValue={licence?.holder ?? ""} maxLength={QUALIFICATION_LIMITS.holder} autoComplete="name" /></Field>
            <Field label="Bezeichnung" hint={kind === "hp_podology" ? "mit dem Zusatz „eingeschränkt auf das Gebiet der Podologie“" : undefined}>
              <Select name="licenceTitleForm" required defaultValue={licence?.titleForm ?? ""}>
                <option value="">– bitte wählen –</option>
                {TITLE_FORMS.map((f) => <option key={f} value={f}>{TITLE_FORM_LABEL[f]}</option>)}
              </Select>
            </Field>
            <Field label="Erteilt durch" hint="Behörde laut Urkunde, z. B. Gesundheitsamt oder Landkreis"><Input name="licenceAuthority" required defaultValue={licence?.authority ?? ""} maxLength={QUALIFICATION_LIMITS.authority} /></Field>
            <Field label="Datum der Erlaubnis"><Input name="licenceIssuedOn" type="date" required max={today} defaultValue={licence?.issuedOn ?? ""} /></Field>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            {LICENCE_NOTES.map((n) => <li key={n}>{n}</li>)}
          </ul>
          <p className="text-sm text-muted">Die Bezeichnung erscheint auf deinen Belegen, falls du dort keinen eigenen Text hast. Name, Erlaubnis und Behörde erscheinen im Impressum deiner Praxis-Website. Ist die Erlaubnis auf eine andere Person ausgestellt, informiere sie vorher darüber. Trag unter Einstellungen → Praxis → Impressum auch die Aufsichtsbehörde ein, die heute für dich zuständig ist.</p>
          <Checkbox key={kind} name="licenceConfirmed" required defaultChecked={licence?.kind === kind} label="Die Erlaubnis liegt vor und ist gültig." />
        </div>
      ) : null}
    </>
  );
}
