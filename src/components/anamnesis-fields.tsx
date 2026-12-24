"use client";

import { useState, type ChangeEvent } from "react";
import type { AnamnesisData, AnamnesisFieldError } from "@/lib/anamnesis";
import { IWGDF_LABEL, IWGDF_REFERENCE } from "@/lib/anamnesis";
import { Card, Checkbox, Field, Input, Select, Textarea } from "./ui";

type Mode = "practice" | "online";

/** Texte: Praxis (Fachsprache) vs. Online-Bogen (patientenfreundlich) */
const T = {
  practice: {
    base: "Basisangaben",
    diabetes: "Diabetes mellitus",
    pavk: "pAVK / arterielle Durchblutungsstörung",
    neuropathy: "Neuropathie bekannt",
    anticoagulation: "Antikoagulation / Thrombozytenaggregationshemmer",
    anticoagulant: "Präparat",
    allergyLatex: "Latexallergie",
    allergyDisinfectant: "Allergie gegen Desinfektionsmittel",
    allergies: "Weitere Allergien / Unverträglichkeiten",
    medications: "Medikation",
    mrsa: "MRSA / multiresistente Erreger",
    otherInfections: "Weitere Infektionen (z. B. Hepatitis)",
    history: "Vorgeschichte",
    ulcerHistory: "Ulkus in der Vorgeschichte",
    amputation: "Amputation (Minor/Major)",
    dialysis: "Terminale Niereninsuffizienz / Dialyse",
    deformity: "Fußdeformität (z. B. Hallux valgus, Hammerzehen, Charcot)",
    shoes: "Schuhversorgung",
    footwear: "Schuhe (Art, orthopädisch, diabetesadaptiert)",
    insoles: "Einlagen",
    diabetesBlock: "Diabetes",
    diabetesType: "Typ",
    diabetesSince: "Seit (Jahr)",
    hba1c: "HbA1c in % (optional)",
    insulin: "Insulintherapie",
    notes: "Notizen",
  },
  online: {
    base: "Ihre Gesundheit",
    diabetes: "Ich habe Diabetes (Zucker)",
    pavk: "Ich habe Durchblutungsstörungen in den Beinen (z. B. Schaufensterkrankheit)",
    neuropathy: "Ich habe Taubheitsgefühle oder Kribbeln in den Füßen (Nervenschädigung)",
    anticoagulation: "Ich nehme blutverdünnende Medikamente",
    anticoagulant: "Welches Medikament? (z. B. ASS, Marcumar, Eliquis)",
    allergyLatex: "Ich bin allergisch gegen Latex",
    allergyDisinfectant: "Ich vertrage Desinfektionsmittel nicht",
    allergies: "Weitere Allergien oder Unverträglichkeiten",
    medications: "Welche Medikamente nehmen Sie regelmäßig?",
    mrsa: "Bei mir wurde MRSA oder ein anderer resistenter Keim festgestellt",
    otherInfections: "Andere ansteckende Erkrankungen (z. B. Hepatitis)",
    history: "Frühere Fußprobleme",
    ulcerHistory: "Ich hatte schon einmal eine offene Wunde am Fuß",
    amputation: "Mir wurde schon einmal ein Zeh oder ein Teil des Fußes amputiert",
    dialysis: "Ich bin Dialysepatient:in",
    deformity: "Ich habe eine Fehlstellung am Fuß (z. B. Ballenzeh, Hammerzehen)",
    shoes: "Schuhe und Einlagen",
    footwear: "Was für Schuhe tragen Sie meistens?",
    insoles: "Ich trage Einlagen",
    diabetesBlock: "Ihr Diabetes",
    diabetesType: "Diabetes-Typ",
    diabetesSince: "Seit wann? (Jahr, falls bekannt)",
    hba1c: "Letzter HbA1c-Wert in % (falls bekannt)",
    insulin: "Ich spritze Insulin",
    notes: "Möchten Sie uns noch etwas mitteilen?",
  },
} as const;

const SENS: [string, string][] = [["", "–"], ["normal", "normal"], ["reduced", "vermindert"], ["absent", "aufgehoben"]];

export function AnamnesisFields({ mode, initial, error }: { mode: Mode; initial?: Partial<AnamnesisData> | null; /** Meldung direkt am Feld */ error?: AnamnesisFieldError | null }) {
  const t = T[mode];
  const at = (field: string) => (error?.field === field ? error.message : null);
  // Online-Bogen: eigene Seite mit h1 „Anamnesebogen“ → Abschnitte sind h2; in der Akte stehen sie unter einer h2
  const H = mode === "online" ? "h2" : "h3";
  const i = initial ?? {};
  // Zustand nur für das Ein-/Ausblenden von Feldern. Aus den Angaben wird nichts errechnet (kein Klassen-Vorschlag,
  // kein abgeleitetes Merkmal) – siehe docs/compliance/MDR-ABGRENZUNG.md.
  const [v, setV] = useState({
    diabetes: !!i.diabetes,
    anticoagulation: !!i.anticoagulation,
    sensTested: !!i.sensTested,
  });
  const toggle = (k: keyof typeof v) => (e: ChangeEvent<HTMLInputElement>) => setV((s) => ({ ...s, [k]: e.target.checked }));

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <H className="mb-2 font-display text-lg font-semibold">{t.base}</H>
        <div className="grid gap-x-6 sm:grid-cols-2">
          <Checkbox name="diabetes" checked={v.diabetes} onChange={toggle("diabetes")} label={t.diabetes} />
          <Checkbox name="pavk" defaultChecked={i.pavk} label={t.pavk} />
          <Checkbox name="neuropathy" defaultChecked={i.neuropathy} label={t.neuropathy} />
          <Checkbox name="anticoagulation" checked={v.anticoagulation} onChange={toggle("anticoagulation")} label={t.anticoagulation} />
          <Checkbox name="mrsa" defaultChecked={i.mrsa} label={t.mrsa} />
          <Checkbox name="allergyLatex" defaultChecked={i.allergyLatex} label={t.allergyLatex} />
          <Checkbox name="allergyDisinfectant" defaultChecked={i.allergyDisinfectant} label={t.allergyDisinfectant} />
        </div>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {v.anticoagulation ? <Field label={t.anticoagulant}><Input name="anticoagulant" defaultValue={i.anticoagulant} maxLength={200} /></Field> : null}
          <Field label={t.allergies}><Input name="allergies" defaultValue={i.allergies} maxLength={500} /></Field>
          <Field label={t.otherInfections}><Input name="otherInfections" defaultValue={i.otherInfections} maxLength={300} /></Field>
          <Field label={t.medications} className="sm:col-span-2" hint={mode === "online" ? "Gerne eine Zeile pro Medikament." : undefined}>
            <Textarea name="medications" defaultValue={i.medications} rows={3} maxLength={2000} />
          </Field>
        </div>
      </Card>

      {v.diabetes ? (
        <Card>
          <H className="mb-3 font-display text-lg font-semibold">{t.diabetesBlock}</H>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t.diabetesType}>
              <Select name="diabetesType" defaultValue={i.diabetesType ?? "unknown"}>
                <option value="1">Typ 1</option>
                <option value="2">Typ 2</option>
                <option value="other">andere Form</option>
                <option value="unknown">{mode === "online" ? "weiß ich nicht" : "unbekannt"}</option>
              </Select>
            </Field>
            <Field label={t.diabetesSince} error={at("diabetesSince")}><Input name="diabetesSince" inputMode="numeric" maxLength={4} defaultValue={i.diabetesSince} placeholder="JJJJ" /></Field>
            <Field label={t.hba1c} error={at("hba1c")}><Input name="hba1c" inputMode="decimal" defaultValue={i.hba1c !== undefined ? String(i.hba1c).replace(".", ",") : ""} placeholder="z. B. 7,2" /></Field>
          </div>
          <Checkbox name="insulin" defaultChecked={i.insulin} label={t.insulin} />
        </Card>
      ) : null}

      <Card>
        <H className="mb-2 font-display text-lg font-semibold">{t.history}</H>
        <div className="grid gap-x-6 sm:grid-cols-2">
          <Checkbox name="ulcerHistory" defaultChecked={i.ulcerHistory} label={t.ulcerHistory} />
          <Checkbox name="amputation" defaultChecked={i.amputation} label={t.amputation} />
          <Checkbox name="dialysis" defaultChecked={i.dialysis} label={t.dialysis} />
          <Checkbox name="deformity" defaultChecked={i.deformity} label={t.deformity} />
        </div>
      </Card>

      <Card>
        <H className="mb-2 font-display text-lg font-semibold">{t.shoes}</H>
        <div className="grid items-end gap-4 sm:grid-cols-2">
          <Field label={t.footwear}><Input name="footwear" defaultValue={i.footwear} maxLength={300} /></Field>
          <Checkbox name="insoles" defaultChecked={i.insoles} label={t.insoles} />
        </div>
      </Card>

      {mode === "practice" ? (
        <Card>
          <h3 className="mb-2 font-display text-lg font-semibold">Sensibilität</h3>
          <Checkbox name="sensTested" checked={v.sensTested} onChange={toggle("sensTested")} label="Heute getestet (Monofilament 10 g / Stimmgabel 128 Hz)" />
          {v.sensTested ? (
            <div className="mt-3 grid gap-4 sm:grid-cols-4">
              <Field label="Monofilament links">
                <Select name="monofilamentLeft" defaultValue={i.monofilamentLeft ?? ""}>{SENS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
              </Field>
              <Field label="Monofilament rechts">
                <Select name="monofilamentRight" defaultValue={i.monofilamentRight ?? ""}>{SENS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
              </Field>
              <Field label="Stimmgabel links (0–8)"><Input name="tuningForkLeft" type="number" min={0} max={8} defaultValue={i.tuningForkLeft !== undefined ? String(i.tuningForkLeft) : ""} /></Field>
              <Field label="Stimmgabel rechts (0–8)"><Input name="tuningForkRight" type="number" min={0} max={8} defaultValue={i.tuningForkRight !== undefined ? String(i.tuningForkRight) : ""} /></Field>
            </div>
          ) : (
            <p className="text-xs text-muted">Testergebnisse werden nur gespeichert, wenn heute getestet wurde.</p>
          )}
        </Card>
      ) : null}

      {mode === "practice" && v.diabetes ? (
        <Card>
          <h3 className="mb-2 font-display text-lg font-semibold">IWGDF-Risikoklasse</h3>
          <Field label="Einstufung durch die Fachkraft" hint={IWGDF_REFERENCE.disclaimer}>
            <Select name="iwgdfRisk" defaultValue={i.iwgdfRisk !== undefined ? String(i.iwgdfRisk) : ""}>
              <option value="">– nicht eingestuft –</option>
              {[0, 1, 2, 3].map((k) => <option key={k} value={k}>{IWGDF_LABEL[k]}</option>)}
            </Select>
          </Field>
          <details className="mt-3 rounded-xl border border-border bg-surface px-4">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">{IWGDF_REFERENCE.title}</summary>
            <div className="pb-4 text-sm">
              <p className="mb-3">{IWGDF_REFERENCE.disclaimer} Die Tabelle gibt die Leitlinie allgemein wieder und bezieht sich nicht auf diese Patient:in.</p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[32rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border text-[13px] text-muted">
                      <th scope="col" className="py-2 pr-3 font-semibold">Klasse</th>
                      <th scope="col" className="py-2 pr-3 font-semibold">Risiko</th>
                      <th scope="col" className="py-2 pr-3 font-semibold">Kriterien</th>
                      <th scope="col" className="py-2 font-semibold">Fußuntersuchung (Screening) laut Leitlinie</th>
                    </tr>
                  </thead>
                  <tbody>
                    {IWGDF_REFERENCE.rows.map((r) => (
                      <tr key={r.klasse} className="border-b border-border align-top last:border-b-0">
                        <th scope="row" className="py-2 pr-3 font-semibold">{r.klasse}</th>
                        <td className="py-2 pr-3">{r.risiko}</td>
                        <td className="py-2 pr-3">{r.kriterien}</td>
                        <td className="py-2">{r.kontrolle}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-[13px] leading-5 text-muted">{IWGDF_REFERENCE.legend}</p>
              <p className="text-[13px] leading-5 text-muted">{IWGDF_REFERENCE.footnote}</p>
              <p className="text-[13px] leading-5 text-muted">Quelle: {IWGDF_REFERENCE.source}. Stand: {IWGDF_REFERENCE.asOf}.</p>
            </div>
          </details>
        </Card>
      ) : null}

      <Card>
        <Field label={t.notes}><Textarea name="notes" defaultValue={i.notes} rows={3} maxLength={2000} /></Field>
      </Card>
    </div>
  );
}
