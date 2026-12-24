/**
 * Strukturierte Anamnese (indikationsabhängig, Datensparsamkeit nach Review 14.1):
 * - Basisfragen immer
 * - Diabetes-Block (Typ, HbA1c optional, Insulin) NUR wenn Diabetes angekreuzt
 * - Sensibilitätsbefunde (Monofilament/Stimmgabel) NUR wenn getestet
 * - IWGDF-Risikoklasse (0–3) NUR bei Diabetes – reines Eingabefeld (Einstufung durch die Fachkraft)
 * Abgrenzung Medizinprodukt (MDR Anhang VIII Regel 11, MDCG 2019-11): Dieses Modul speichert und zeigt Angaben,
 * es berechnet oder bewertet nichts patientenbezogen – kein Klassen-Vorschlag, kein Kontrollabstand je Patient:in,
 * kein aus Messwerten abgeleitetes Merkmal. Siehe docs/compliance/MDR-ABGRENZUNG.md.
 * Felder, die nicht zur Indikation passen, werden beim Speichern verworfen (nicht nur ausgeblendet).
 * Gespeichert wird je Erfassung eine neue Zeile in `anamneses` (append-only = Versionen).
 */
import { z } from "zod";
import type { RiskFlags } from "@/db/schema";

export const ANAMNESIS_VERSION = "2026-11";

export type AnamnesisSource = "practice" | "online";
export type SensResult = "normal" | "reduced" | "absent";

export type AnamnesisData = {
  schemaVersion: string;
  source: AnamnesisSource;
  diabetes: boolean;
  diabetesType?: "1" | "2" | "other" | "unknown";
  diabetesSince?: string;
  hba1c?: number;
  insulin?: boolean;
  pavk: boolean;
  neuropathy: boolean;
  sensTested?: boolean;
  monofilamentLeft?: SensResult;
  monofilamentRight?: SensResult;
  tuningForkLeft?: number;
  tuningForkRight?: number;
  anticoagulation: boolean;
  anticoagulant?: string;
  allergies?: string;
  allergyLatex: boolean;
  allergyDisinfectant: boolean;
  medications?: string;
  mrsa: boolean;
  otherInfections?: string;
  ulcerHistory: boolean;
  amputation: boolean;
  dialysis: boolean;
  deformity: boolean;
  footwear?: string;
  insoles: boolean;
  iwgdfRisk?: 0 | 1 | 2 | 3;
  notes?: string;
};

const bool = z.preprocess((v) => v === "on" || v === "1" || v === "true" || v === true, z.boolean());
const text = (max: number) => z.preprocess((v) => (typeof v === "string" ? v.trim() || undefined : v), z.string().max(max, `Text zu lang (max. ${max} Zeichen)`).optional());
const sens = z.preprocess((v) => (v === "" ? undefined : v), z.enum(["normal", "reduced", "absent"]).optional());
const fork = z.preprocess((v) => (v === "" || v === undefined ? undefined : v), z.coerce.number().int().min(0).max(8).optional());

const HBA1C_EXAMPLE = "Bitte den Wert in Prozent eintragen, z. B. 7,2 – oder das Feld leer lassen.";

/**
 * HbA1c in Prozent. „7,2 %“ ist erlaubt. Werte in mmol/mol (Einheit genannt oder Zahl ab 20 ohne „%“) werden erkannt und
 * erklärt, aber bewusst NICHT umgerechnet: Die Person bzw. Fachkraft soll den Wert vom Laborbefund übernehmen.
 */
const hba1cPercent = z.preprocess(
  (v) => (typeof v === "string" ? v.trim() || undefined : v),
  z
    .union([z.string(), z.number()])
    .transform((v, ctx) => {
      const fail = (message: string) => {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      };
      const m = /^(\d{1,3}(?:[.,]\d{1,2})?)\s*(%|prozent|mmol\s*\/?\s*mol|mmol)?$/i.exec(String(v));
      if (!m) return fail(`HbA1c: Diesen Wert können wir nicht lesen. ${HBA1C_EXAMPLE}`);
      const n = Number(m[1].replace(",", "."));
      const unit = (m[2] ?? "").toLowerCase();
      if (unit.startsWith("mmol") || (!unit && n >= 20 && n <= 200))
        return fail(`HbA1c: „${m[1]}“ ist ein Wert in mmol/mol. ${HBA1C_EXAMPLE} Auf dem Laborbefund stehen meist beide Werte.`);
      if (n < 3 || n > 20) return fail(`HbA1c: Der Wert passt nicht. ${HBA1C_EXAMPLE}`);
      return n;
    })
    .optional(),
);

const raw = z.object({
  diabetes: bool,
  diabetesType: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["1", "2", "other", "unknown"]).optional()),
  diabetesSince: z.preprocess((v) => (typeof v === "string" ? v.trim() || undefined : v), z.string().regex(/^(19|20)\d{2}$/, "Diabetes seit wann? Bitte nur das Jahr eintragen, z. B. 2015 – oder das Feld leer lassen.").optional()),
  hba1c: hba1cPercent,
  insulin: bool,
  pavk: bool,
  neuropathy: bool,
  sensTested: bool,
  monofilamentLeft: sens,
  monofilamentRight: sens,
  tuningForkLeft: fork,
  tuningForkRight: fork,
  anticoagulation: bool,
  anticoagulant: text(200),
  allergies: text(500),
  allergyLatex: bool,
  allergyDisinfectant: bool,
  medications: text(2000),
  mrsa: bool,
  otherInfections: text(300),
  ulcerHistory: bool,
  amputation: bool,
  dialysis: bool,
  deformity: bool,
  footwear: text(300),
  insoles: bool,
  iwgdfRisk: z.preprocess((v) => (v === "" || v === undefined ? undefined : v), z.coerce.number().int().min(0).max(3).optional()),
  notes: text(2000),
});

/** Felder, die nur die Praxis erfasst (nicht im Online-Bogen) */
const PRACTICE_ONLY = ["sensTested", "monofilamentLeft", "monofilamentRight", "tuningForkLeft", "tuningForkRight", "iwgdfRisk"] as const;

/** Felder, an denen die Formulare eine Meldung direkt anzeigen (src/components/anamnesis-fields.tsx) */
export type AnamnesisFieldError = { field?: string; message: string };

/** Liest Formularwerte, entfernt Felder außerhalb der Indikation. `field`: Feld, zu dem die Meldung gehört. */
export function parseAnamnesis(input: Record<string, unknown>, source: AnamnesisSource): { ok: true; data: AnamnesisData } | { ok: false; error: string; field?: string } {
  // ohne Diabetes werden die Diabetes-Felder ohnehin verworfen – sie dürfen das Speichern nicht blockieren
  const relevant = bool.safeParse(input.diabetes).data ? input : { ...input, diabetesSince: undefined, hba1c: undefined };
  const parsed = raw.safeParse(relevant);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Eingaben prüfen.", field: issue?.path[0] === undefined ? undefined : String(issue.path[0]) };
  }
  const d = parsed.data;
  const data: AnamnesisData = {
    schemaVersion: ANAMNESIS_VERSION,
    source,
    diabetes: d.diabetes,
    pavk: d.pavk,
    neuropathy: d.neuropathy,
    anticoagulation: d.anticoagulation,
    allergyLatex: d.allergyLatex,
    allergyDisinfectant: d.allergyDisinfectant,
    mrsa: d.mrsa,
    ulcerHistory: d.ulcerHistory,
    amputation: d.amputation,
    dialysis: d.dialysis,
    deformity: d.deformity,
    insoles: d.insoles,
  };
  const set = <K extends keyof AnamnesisData>(k: K, v: AnamnesisData[K] | undefined) => {
    if (v !== undefined) data[k] = v;
  };
  if (d.diabetes) {
    set("diabetesType", d.diabetesType ?? "unknown");
    set("diabetesSince", d.diabetesSince);
    set("hba1c", d.hba1c);
    set("insulin", d.insulin);
  }
  if (d.anticoagulation) set("anticoagulant", d.anticoagulant);
  set("allergies", d.allergies);
  set("medications", d.medications);
  set("otherInfections", d.otherInfections);
  set("footwear", d.footwear);
  set("notes", d.notes);
  if (source === "practice") {
    if (d.sensTested) {
      data.sensTested = true;
      set("monofilamentLeft", d.monofilamentLeft);
      set("monofilamentRight", d.monofilamentRight);
      set("tuningForkLeft", d.tuningForkLeft);
      set("tuningForkRight", d.tuningForkRight);
    }
    if (d.diabetes && d.iwgdfRisk !== undefined) data.iwgdfRisk = d.iwgdfRisk as 0 | 1 | 2 | 3;
  } else {
    for (const k of PRACTICE_ONLY) delete (data as Record<string, unknown>)[k];
  }
  return { ok: true, data };
}

/** Bezeichnung der von der Fachkraft eingetragenen Klasse – bewusst ohne Kontrollabstand (keine Empfehlung je Patient:in). */
export const IWGDF_LABEL: Record<number, string> = {
  0: "0 – sehr geringes Risiko",
  1: "1 – geringes Risiko",
  2: "2 – mittleres Risiko",
  3: "3 – hohes Risiko",
};

/**
 * Statische Nachschlagetabelle: Kriterien und Kontrollabstände, wie die Leitlinie sie allgemein nennt.
 * Reiner Text – wird NICHT mit den Angaben einer Patient:in verknüpft oder ausgewertet.
 */
export const IWGDF_REFERENCE = {
  title: "IWGDF-Risikoklassen laut Leitlinie (zum Nachschlagen)",
  disclaimer: "Die Software bewertet nicht; die Einstufung nimmst du vor.",
  source: "IWGDF-Leitlinie 2023 zur Prävention von Fußulzera bei Menschen mit Diabetes (Bus SA et al.), Tabelle 1 – iwgdfguidelines.org",
  asOf: "IWGDF-Update 2023 (nächste Aktualisierung laut IWGDF 2027)",
  footnote: "Die Abstände beruhen laut Leitlinie auf Expertenmeinung; Evidenz für die Intervalle liegt nicht vor.",
  legend: "LOPS = Verlust der Schutzsensibilität (loss of protective sensation) · pAVK = periphere arterielle Verschlusskrankheit",
  rows: [
    { klasse: "0", risiko: "sehr gering", kriterien: "kein LOPS und keine pAVK", kontrolle: "1× jährlich" },
    { klasse: "1", risiko: "gering", kriterien: "LOPS oder pAVK", kontrolle: "alle 6–12 Monate" },
    { klasse: "2", risiko: "mittel", kriterien: "LOPS und pAVK, oder LOPS und Fußdeformität, oder pAVK und Fußdeformität", kontrolle: "alle 3–6 Monate" },
    { klasse: "3", risiko: "hoch", kriterien: "LOPS oder pAVK und zusätzlich mindestens eines von: Fußulkus in der Vorgeschichte, Amputation an der unteren Extremität (Minor oder Major), terminale Niereninsuffizienz", kontrolle: "alle 1–3 Monate" },
  ],
} as const;

const DIABETES_TYPE_LABEL: Record<string, string> = { "1": "Typ 1", "2": "Typ 2", other: "andere Form", unknown: "Typ unbekannt" };

/**
 * Risiko-Flags am Patienten aus der Anamnese übernehmen (andere Angaben bleiben erhalten).
 * Reine 1:1-Übernahme angekreuzter Angaben: „Neuropathie“ nur, wenn das Merkmal selbst angekreuzt ist –
 * Monofilament-/Stimmgabelwerte setzen es NICHT (keine Ableitung aus Messwerten, MDR).
 */
export function riskFlagsFromAnamnesis(d: AnamnesisData, existing: RiskFlags = {}): RiskFlags {
  const allergies = [d.allergyLatex ? "Latex" : null, d.allergyDisinfectant ? "Desinfektionsmittel" : null, d.allergies ?? null].filter(Boolean).join(", ");
  return {
    ...existing,
    diabetes: d.diabetes,
    diabetesType: d.diabetes ? DIABETES_TYPE_LABEL[d.diabetesType ?? "unknown"] : undefined,
    anticoagulation: d.anticoagulation,
    pavk: d.pavk,
    neuropathy: d.neuropathy,
    mrsa: d.mrsa,
    allergies: allergies || undefined,
  };
}

/**
 * Nur ergänzend zusammenführen (für ungeprüfte Online-Angaben): ein Merkmal wird gesetzt, wenn eine
 * Quelle es meldet; bestehende Merkmale/Texte werden nie entfernt oder überschrieben.
 */
export function mergeRiskFlagsAdditive(existing: RiskFlags, reported: RiskFlags): RiskFlags {
  const allergies = [existing.allergies, reported.allergies && reported.allergies !== existing.allergies ? reported.allergies : undefined].filter(Boolean).join("; ");
  return {
    ...existing,
    diabetes: !!(existing.diabetes || reported.diabetes),
    diabetesType: existing.diabetesType ?? (reported.diabetes ? reported.diabetesType : undefined),
    anticoagulation: !!(existing.anticoagulation || reported.anticoagulation),
    pavk: !!(existing.pavk || reported.pavk),
    neuropathy: !!(existing.neuropathy || reported.neuropathy),
    mrsa: !!(existing.mrsa || reported.mrsa),
    allergies: allergies || undefined,
  };
}

/** Lesbare Zusammenfassung (Akte, Verlauf) */
export function anamnesisSummary(d: AnamnesisData): [string, string][] {
  const yes = (b: boolean | undefined) => (b ? "ja" : "nein");
  const sensLabel: Record<SensResult, string> = { normal: "normal", reduced: "vermindert", absent: "aufgehoben" };
  const rows: [string, string | undefined][] = [
    ["Diabetes", d.diabetes ? [DIABETES_TYPE_LABEL[d.diabetesType ?? "unknown"], d.diabetesSince ? `seit ${d.diabetesSince}` : null, d.hba1c !== undefined ? `HbA1c ${String(d.hba1c).replace(".", ",")} %` : null, d.insulin ? "Insulin" : null].filter(Boolean).join(" · ") : "nein"],
    ["pAVK / Durchblutungsstörung", yes(d.pavk)],
    ["Neuropathie (bekannt)", yes(d.neuropathy)],
    ["Sensibilität", d.sensTested ? [
      d.monofilamentLeft || d.monofilamentRight ? `Monofilament li ${d.monofilamentLeft ? sensLabel[d.monofilamentLeft] : "–"} / re ${d.monofilamentRight ? sensLabel[d.monofilamentRight] : "–"}` : null,
      d.tuningForkLeft !== undefined || d.tuningForkRight !== undefined ? `Stimmgabel li ${d.tuningForkLeft ?? "–"}/8 · re ${d.tuningForkRight ?? "–"}/8` : null,
    ].filter(Boolean).join(" · ") || "getestet" : undefined],
    ["Blutverdünner", d.anticoagulation ? (d.anticoagulant ? `ja (${d.anticoagulant})` : "ja") : "nein"],
    ["Allergien", [d.allergyLatex ? "Latex" : null, d.allergyDisinfectant ? "Desinfektionsmittel" : null, d.allergies].filter(Boolean).join(", ") || "keine bekannt"],
    ["Medikamente", d.medications],
    ["MRSA", yes(d.mrsa)],
    ["Weitere Infektionen", d.otherInfections],
    ["Ulkus/Wunde früher", yes(d.ulcerHistory)],
    ["Amputation", yes(d.amputation)],
    ["Dialyse", yes(d.dialysis)],
    ["Fußfehlstellung", yes(d.deformity)],
    ["Schuhe", d.footwear],
    ["Einlagen", yes(d.insoles)],
    ["IWGDF-Risikoklasse", d.iwgdfRisk !== undefined ? IWGDF_LABEL[d.iwgdfRisk] : undefined],
    ["Notizen", d.notes],
  ];
  return rows.filter((r): r is [string, string] => !!r[1]);
}

/**
 * Vorbelegung der Erstanamnese aus den Risikomerkmalen der Patientenakte.
 * Verhindert, dass beim ersten Speichern (mit „Risikomerkmale übernehmen“) bekannte Risiken
 * wie Diabetes oder Blutverdünner versehentlich aus der Akte gelöscht werden.
 */
export function initialFromRiskFlags(flags: {
  diabetes?: boolean;
  diabetesType?: string;
  anticoagulation?: boolean;
  pavk?: boolean;
  neuropathy?: boolean;
  mrsa?: boolean;
  allergies?: string;
}): Partial<AnamnesisData> {
  const t = flags.diabetesType ?? "";
  const diabetesType: AnamnesisData["diabetesType"] = /1/.test(t) ? "1" : /2/.test(t) ? "2" : t ? "other" : undefined;
  return {
    diabetes: !!flags.diabetes,
    diabetesType: flags.diabetes ? diabetesType ?? "unknown" : undefined,
    anticoagulation: !!flags.anticoagulation,
    pavk: !!flags.pavk,
    neuropathy: !!flags.neuropathy,
    mrsa: !!flags.mrsa,
    allergies: flags.allergies || undefined,
  };
}

/** Papierfassung (leerer Bogen zum Ausdrucken): Ja/Nein-Fragen und Freitextfelder in der Reihenfolge des Formulars. */
export const ANAMNESIS_PAPER: { section: string; yesNo: string[]; text: string[] }[] = [
  {
    section: "Allgemeine Gesundheit",
    yesNo: [
      "Diabetes mellitus (Typ: ____  seit: ______  Insulin: ja / nein)",
      "pAVK / Durchblutungsstörung der Beine",
      "Neuropathie (Taubheit, Kribbeln) bekannt",
      "Blutverdünnende Medikamente (Präparat: ______________)",
      "MRSA / multiresistente Erreger",
      "Latexallergie",
      "Allergie gegen Desinfektionsmittel",
      "Dialyse / terminale Niereninsuffizienz",
    ],
    text: ["Weitere Allergien / Unverträglichkeiten", "Regelmäßige Medikamente", "Weitere Infektionen (z. B. Hepatitis)"],
  },
  {
    section: "Fußbezogene Vorgeschichte",
    yesNo: ["Offene Wunde / Ulkus am Fuß in der Vorgeschichte", "Amputation (Zeh/Fußteil)", "Fußfehlstellung (z. B. Hallux valgus, Hammerzehen, Charcot)", "Einlagen"],
    text: ["Schuhe (Art, orthopädisch, diabetesadaptiert)"],
  },
  {
    section: "Befund Praxis (Sensibilität, nur wenn getestet)",
    yesNo: [],
    text: ["Monofilament 10 g – links / rechts", "Stimmgabel 128 Hz (0–8) – links / rechts", "IWGDF-Risikoklasse (nur bei Diabetes)", "Notizen"],
  },
];

/**
 * Vorbelegung des Praxisformulars aus der letzten Version.
 * „Neuropathie bekannt“ wird nie aus der Symptomangabe des Online-Bogens („Taubheitsgefühle oder Kribbeln“) vorangekreuzt,
 * aber 1:1 aus dem Merkmal der Akte – sonst entfiele ein vorhandenes Merkmal beim Speichern, ohne dass es jemand abwählt.
 * Keine Ableitung aus Messwerten.
 */
export function prefillFromLatest<T extends { neuropathy: boolean }>(
  latest: { data: T | null; source: string } | null | undefined,
  riskFlags: { neuropathy?: boolean } | null | undefined,
): T | null {
  if (!latest?.data) return null;
  const fromVersion = latest.source === "online" ? false : latest.data.neuropathy;
  return { ...latest.data, neuropathy: fromVersion || !!riskFlags?.neuropathy };
}
