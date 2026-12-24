/**
 * Abrechnungsangaben nach der ersten Behandlung berichtigen (reine Funktionen). Anlage 3 Podologie (16.06.2025), Ziff. 4 und
 * 5: Korrekturen sind bis zur Abrechnung möglich; einige Angaben darf nur die Ärztin/der Arzt ändern (mit Unterschrift und
 * Datum). Für diese verlangt PodoHero „ärztlich geändert am …“ oder die Angabe, dass es auf der Verordnung richtig steht und
 * nur in PodoHero falsch eingegeben wurde.
 */
import type { PrescriptionPosition } from "./prescription";
import type { ChangedValue } from "./prescription-history";

export type CorrectableValues = {
  issuedAt: string;
  doctorName?: string | null;
  doctorLanr?: string | null;
  doctorBsnr?: string | null;
  diagnosisGroup: string;
  icd10?: string | null;
  icd10Second?: string | null;
  diagnosisText?: string | null;
  leitsymptomatik?: string | null;
  leitsymptomatikText?: string | null;
  remedy?: string | null;
  units: number;
  frequencyPerWeek?: string | null;
  homeVisit: boolean;
  urgent: boolean;
  copaymentExempt: boolean;
  therapyReportRequested: boolean;
  positions: PrescriptionPosition[];
  insurerIk?: string | null;
  insuranceNumber?: string | null;
  insuredStatus?: string | null;
  accident: boolean;
  bvg: boolean;
  doctorSigned?: boolean | null;
  scanMediaId?: string | null;
};

const LABEL: Record<keyof CorrectableValues, string> = {
  issuedAt: "Ausstellungsdatum",
  doctorName: "Arztname",
  doctorLanr: "LANR",
  doctorBsnr: "BSNR",
  diagnosisGroup: "Diagnosegruppe",
  icd10: "ICD-10",
  icd10Second: "zweiter ICD-10",
  diagnosisText: "Diagnose (Klartext)",
  leitsymptomatik: "Leitsymptomatik",
  leitsymptomatikText: "Leitsymptomatik (Text)",
  remedy: "Heilmittel",
  units: "Einheiten",
  frequencyPerWeek: "Frequenz",
  homeVisit: "Hausbesuch",
  urgent: "Dringlichkeit",
  copaymentExempt: "Zuzahlungsfrei",
  therapyReportRequested: "Therapiebericht",
  positions: "Heilmittelpositionen",
  insurerIk: "IK der Krankenkasse",
  insuranceNumber: "Versichertennummer",
  insuredStatus: "Versichertenstatus",
  accident: "Unfallfolgen",
  bvg: "BVG",
  doctorSigned: "Stempel und Unterschrift",
  scanMediaId: "Foto der Verordnung",
};

/** Ziff. 5 Buchst. a, c, e, f, g1, j, k, n: Änderung nur durch die Ärztin/den Arzt */
const DOCTOR: readonly (keyof CorrectableValues)[] = ["issuedAt", "doctorLanr", "diagnosisGroup", "icd10", "icd10Second", "diagnosisText", "remedy", "units", "insurerIk", "insuranceNumber", "doctorSigned"];
/** Angaben, von denen Preise oder Zuzahlung abhängen */
const PRICE: readonly (keyof CorrectableValues)[] = ["positions", "units", "insurerIk"];

const text = (v: unknown) => (typeof v === "string" ? v.trim() : v === false || v === undefined ? null : v) || null;
const posText = (p: PrescriptionPosition) => `${p.position?.replace(/\s+/g, "") ?? ""}|${p.label.trim()}|${p.units}`;
const samePositions = (a: PrescriptionPosition[], b: PrescriptionPosition[]) => a.map(posText).sort().join("\n") === b.map(posText).sort().join("\n");
/** nur fehlende Positionsnummern ergänzt (die Nummer steht nicht auf der Verordnung) */
const onlyNumbersAdded = (a: PrescriptionPosition[], b: PrescriptionPosition[]) =>
  a.length === b.length && a.every((p, i) => p.units === b[i].units && p.label.trim() === b[i].label.trim() && (!p.position?.trim() || p.position === b[i].position));

export type CorrectionDiff = { /** alter und neuer Wert je geänderter Angabe (prescription_changes, nie ins Protokoll) */ values: ChangedValue[]; labels: string[]; keys: (keyof CorrectableValues)[]; /** nur ärztlich änderbar */ doctor: string[]; price: boolean };

export function correctionDiff(old: CorrectableValues, next: CorrectableValues): CorrectionDiff {
  const keys = (Object.keys(LABEL) as (keyof CorrectableValues)[]).filter((k) => (k === "positions" ? !samePositions(old.positions, next.positions) : text(old[k]) !== text(next[k])));
  const doctor = keys.filter(
    (k) =>
      DOCTOR.includes(k) ||
      (k === "homeVisit" && next.homeVisit) ||
      (k === "urgent" && !next.urgent) ||
      (k === "positions" && !onlyNumbersAdded(old.positions, next.positions)),
  );
  const values = keys.map((k) => ({ key: k, label: LABEL[k], old: k === "positions" ? old.positions : text(old[k]), new: k === "positions" ? next.positions : text(next[k]) }));
  return { values, keys, labels: keys.map((k) => LABEL[k]), doctor: doctor.map((k) => LABEL[k]), price: keys.some((k) => PRICE.includes(k)) };
}

export type CorrectionReason = { note?: string | null; basis?: "doctor" | "typo" | null; doctorChangedOn?: string | null };

/** Prüft Begründung und Herkunft der Korrektur; null = in Ordnung */
export function correctionProblem(diff: CorrectionDiff, r: CorrectionReason, vo: { issuedAt: string; today: string }): string | null {
  if (!diff.keys.length) return "Es wurde nichts geändert.";
  if ((r.note ?? "").trim().length < 5) return "Bitte begründen, warum die Angaben geändert werden (mind. 5 Zeichen).";
  if (!diff.doctor.length) return null;
  const list = diff.doctor.join(", ");
  if (!r.basis) return `${list}: Das darf auf der Verordnung nur die Ärztin/der Arzt ändern. Bitte angeben, ob es ärztlich geändert wurde oder nur in PodoHero falsch eingegeben war.`;
  if (r.basis === "typo") return null;
  const on = r.doctorChangedOn ?? "";
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(on) && !Number.isNaN(Date.parse(on)) && new Date(`${on}T00:00:00Z`).toISOString().slice(0, 10) === on;
  if (!valid) return "Bitte das Datum der ärztlichen Änderung eintragen (steht neben der Unterschrift).";
  if (on < vo.issuedAt || on > vo.today) return "Das Datum der ärztlichen Änderung muss zwischen Ausstellung und heute liegen.";
  return null;
}
