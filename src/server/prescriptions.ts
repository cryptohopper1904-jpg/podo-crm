import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { billingBatches, media, organizations, patients, prescriptionCorrections, prescriptions, services, treatmentRecords } from "@/db/schema";
import { recordOnPrescription, recordPrescriptionId } from "@/server/record-prescription-sql";
import { audit } from "@/lib/audit";
import { assertCan } from "./authz";
import { gkvGuard } from "@/lib/features";
import { neutralizeCsvRows } from "@/lib/csv-safe";
import { parseImportData } from "@/integrations/ocr/schema";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso, dateDe, money } from "@/lib/format";
import {
  DIAGNOSIS_GROUP_CODES,
  DIAGNOSIS_GROUPS,
  NOTE_MIN,
  RULES_VERSION,
  addDaysIso,
  anlage3Findings,
  autoExpiryApplies,
  blocksBilling,
  canTransition,
  evaluatePrescription,
  exemptOn,
  exemptionSummary,
  frequencyDeviation,
  frequencyDeviationText,
  frequencyUnclear,
  unitsAboveMax,
  hasAnlage3Fields,
  preparePositions,
  priceSnapshot,
  remedyCostCents,
  startDeadline,
  validatePrescription,
  type DiagnosisGroup,
  type Finding,
  type FrequencyDeviation,
  type PrescriptionStatus,
  type PriceSnapshot,
} from "@/lib/rules/prescription";
import { prescriptionLabel, type BackdatablePrescription } from "@/lib/rules/prescription-bookable";
import { correctionDiff, correctionProblem } from "@/lib/rules/prescription-correction";
import { isImportedPrescription, startedElsewhereOn, treatmentStart, treatmentStartAllowed, treatmentStartEditable, treatmentStartProblem, treatmentStartUnclear, withImportOrigin, withTreatmentStart, TREATMENT_START_UNCLEAR, type TreatmentStart } from "@/lib/rules/treatment-start";
import { DISTRIBUTION_QUESTION, distributionProblem, distributionQuestion, type DistributionLine, type DistributionQuestion } from "@/lib/rules/position-days";
import { INSURED_STATUS, normalizeId } from "@/lib/rules/gkv-ids";
import { copaymentStateLabel } from "@/lib/rules/copayment";
import { copaymentFlatChangeNote } from "@/lib/rules/copayment-flat";
import { collectedCents, copaymentDue, copaymentReceiptsFor, distributionOpen, legacyCopayment, overpaidText, receiptStarts, runningAgainAmounts, type CopaymentReceiptRow } from "./copayments";
import { lockInvoiceRecords } from "./invoices";
import { privateDocumentsFor, privateDocumentsQuestion, type PrivateDocument, PRIVATE_DOCUMENTS_NEUTRAL } from "./private-insurance-overlap";
import { privateAckKey } from "@/lib/private-ack";
import { missingSignatureCounts, signatureRequired } from "./signatures";
import { reportOrdered, reportsFor, therapyReportDate } from "./therapy-reports";
import { followUpForPatient } from "./follow-ups";
import { addPrescriptionChange, prescriptionChangesFor } from "./prescription-changes";
import { changedPrescriptionFields, correctedFromBatch, correctionsFor, deductionsFor, prescriptionJson, resolveCorrectionsRebilled } from "./gkv-billing";
import { KIND_MISSING, PRESCRIPTION_SPECIALS, rebillCopaymentHint, suggestPrescriptionKind, type PrescriptionSpecial } from "@/lib/rules/gkv-billing";
import { priceFor } from "@/lib/rules/podologie-verguetung";
import { isoDateField } from "@/lib/form-fields";

export type PrescriptionRow = typeof prescriptions.$inferSelect;

const emptyToUndef = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optText = (max = 200) => z.preprocess(emptyToUndef, z.string().trim().max(max).optional());
const checkbox = z.preprocess((v) => v === "on" || v === "1" || v === true, z.boolean());

export const prescriptionInput = z.object({
  id: z.preprocess(emptyToUndef, z.string().uuid().optional()),
  patientId: z.string().uuid(),
  issuedAt: isoDateField("Ausstellungsdatum fehlt oder ist ungültig."),
  doctorName: optText(),
  doctorLanr: z.preprocess(emptyToUndef, z.string().trim().regex(/^\d{9}$/, "LANR hat 9 Ziffern.").optional()),
  doctorBsnr: z.preprocess(emptyToUndef, z.string().trim().regex(/^\d{9}$/, "BSNR hat 9 Ziffern.").optional()),
  /** zweiter ICD-10-Schlüssel, Klartext-Diagnose, Leitsymptomatik (Anlage 3 Buchst. k, l) */
  icd10Second: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() || undefined : v), z.string().max(20).optional()),
  diagnosisText: optText(300),
  leitsymptomatik: z.preprocess(emptyToUndef, z.enum(["a", "b", "c", "x"], { message: "Leitsymptomatik ungültig." }).optional()),
  leitsymptomatikText: optText(300),
  /** Personalienfeld der Verordnung (Anlage 3 Buchst. a) */
  insurerIk: z.preprocess((v) => (typeof v === "string" ? v.replace(/\s+/g, "") || undefined : v), z.string().regex(/^\d{9}$/, "IK der Krankenkasse hat 9 Ziffern.").optional()),
  insuranceNumber: z.preprocess((v) => (typeof v === "string" ? v.replace(/\s+/g, "").toUpperCase() || undefined : v), z.string().max(12, "Versichertennummer zu lang.").optional()),
  insuredStatus: z.preprocess(emptyToUndef, z.enum(Object.keys(INSURED_STATUS) as [string, ...string[]], { message: "Versichertenstatus: 1, 3 oder 5." }).optional()),
  accident: checkbox,
  bvg: checkbox,
  /** Arztstempel + Unterschrift (Anlage 3 Buchst. n): angehakt = ja; mit doctorSignedAsked und ohne Haken = nein */
  doctorSigned: checkbox,
  doctorSignedAsked: checkbox,
  diagnosisGroup: z.enum(DIAGNOSIS_GROUP_CODES as [string, ...string[]], { message: "Bitte eine Diagnosegruppe wählen." }),
  icd10: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() || undefined : v), z.string().max(20).optional()),
  remedy: optText(300),
  units: z.coerce.number().int().min(1, "Bitte die verordneten Einheiten angeben.").max(99),
  frequencyPerWeek: optText(80),
  homeVisit: checkbox,
  urgent: checkbox,
  copaymentExempt: checkbox,
  /** erste Behandlung vor PodoHero (anderes Programm); leer = keine Angabe (löscht nie eine gespeicherte) */
  startedOn: z.preprocess(emptyToUndef, isoDateField("Datum der ersten Behandlung ist ungültig.").optional()),
  startedOnAsked: checkbox,
  /** Vorbelegung beim Öffnen des Formulars: unverändert → gespeicherte Angabe bleibt (z. B. inzwischen anders eingetragen) */
  startedOnWas: z.preprocess(emptyToUndef, z.string().max(10).optional()),
  therapyReportRequested: checkbox,
  /** nur bei Korrektur nach der ersten Behandlung (correctionInput) */
  correctionNote: optText(500),
  correctionBasis: optText(10),
  doctorChangedOn: optText(10),
  scanMediaId: z.preprocess(emptyToUndef, z.string().uuid().optional()),
  /** „ocr“ nur zusammen mit gültiger importData (Vorschlag + Sicherheit, nie Bilddaten) */
  source: z.preprocess(emptyToUndef, z.enum(["paper", "ocr"]).default("paper")),
  importData: z.preprocess(emptyToUndef, z.string().max(20_000).optional()),
  positions: z.preprocess(
    (v) => {
      try {
        return JSON.parse(String(v ?? "[]"));
      } catch {
        return null;
      }
    },
    z.array(z.object({ position: z.string().trim().max(20).optional(), label: z.string().trim().max(200), units: z.coerce.number().int() })).max(10, "Höchstens 10 Positionen."),
  ),
});
/** Felder für eine Korrektur nach der ersten Behandlung (prescription-correction.ts) */
const correctionInput = z.object({
  correctionNote: optText(500),
  correctionBasis: z.preprocess(emptyToUndef, z.enum(["doctor", "typo"]).optional()),
  doctorChangedOn: optText(10),
});
export type PrescriptionInput = z.infer<typeof prescriptionInput>;

/** Nach der ersten Behandlung lassen sich Angaben mit Begründung berichtigen, solange nicht abrechnungsreif/abgerechnet */
const CORRECTABLE: readonly string[] = ["active", "completed", "expired"];
export const prescriptionCorrectable = (vo: { status: string; billedAt: Date | null }, unitsUsed: number) => unitsUsed > 0 && !vo.billedAt && CORRECTABLE.includes(vo.status);

/** Behandlungstage je Verordnung (Berliner Datum), aufsteigend */
async function usageFor(tx: Tx, org: string, ids: string[]) {
  const map = new Map<string, string[]>();
  if (!ids.length) return map;
  const rows = await tx
    .select({ prescriptionId: recordPrescriptionId, treatedAt: treatmentRecords.treatedAt })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), recordOnPrescription(ids)))
    .orderBy(asc(treatmentRecords.treatedAt));
  for (const r of rows) {
    if (!r.prescriptionId) continue;
    const list = map.get(r.prescriptionId) ?? [];
    list.push(berlinDateIso(r.treatedAt));
    map.set(r.prescriptionId, list);
  }
  return map;
}

export function evaluate(vo: Pick<PrescriptionRow, "issuedAt" | "urgent" | "units" | "status" | "frequencyPerWeek" | "startBy" | "reopenedAt" | "rulesVersion" | "createdAt"> & { importData?: unknown }, dates: string[], today = berlinDateIso()) {
  return evaluatePrescription({
    rulesVersion: vo.rulesVersion,
    importedOn: vo.createdAt ? berlinDateIso(vo.createdAt) : null,
    issuedAt: vo.issuedAt,
    urgent: vo.urgent,
    units: vo.units,
    status: vo.status,
    frequency: vo.frequencyPerWeek,
    treatmentDates: dates,
    today,
    startBy: vo.startBy,
    reopenedOn: vo.reopenedAt,
    startedOn: startedElsewhereOn(vo.importData),
  });
}

/**
 * Preis-Snapshot steht, aber für einen als zuzahlungspflichtig berechneten Tag gibt es inzwischen eine Befreiung →
 * Hinweis (die Beträge werden nie still umgerechnet). Nur „abrechnungsreif“: dort lässt sich der Status zurücknehmen.
 */
export function exemptionHint(vo: Pick<PrescriptionRow, "status" | "priceSnapshot">, exemptions: Parameters<typeof exemptOn>[0]): string | null {
  const snap = vo.priceSnapshot as PriceSnapshot | null;
  if (vo.status !== "billing_ready" || !snap?.lines?.length) return null;
  const first = snap.firstTreatmentOn ?? snap.lines[0].date;
  const paid = snap.lines.filter((l) => (l.copayCents ?? 0) > 0).map((l) => l.date).concat(snap.flatFeeCents > 0 ? [first] : []);
  if (!paid.some((d) => exemptOn(exemptions, d))) return null;
  return "Befreiung nach Abrechnungsreife hinterlegt – bitte prüfen, ggf. zurücksetzen/erstatten. Die Zuzahlung ist noch ohne diese Befreiung berechnet: „Abrechnungsreif“ zurücknehmen und erneut setzen, danach zu viel gezahlte Beträge erstatten.";
}

/** IK der Praxis (für die Pflichtangaben-Prüfung, Anlage 3 Buchst. p) */
async function practiceIk(tx: Tx, org: string): Promise<string | null> {
  const [o] = await tx.select({ ik: organizations.ik }).from(organizations).where(eq(organizations.id, org));
  return o?.ik ?? null;
}

/** Pflichtangaben nach Anlage 3 – nur für Verordnungen ab dem Regelwerk mit den Anlage-3-Feldern (hasAnlage3Fields, PR #111 C3). */
export function findingsFor(vo: PrescriptionRow, practiceIkValue: string | null): Finding[] {
  if (!hasAnlage3Fields(vo.rulesVersion)) return [];
  return anlage3Findings({
    diagnosisGroup: vo.diagnosisGroup,
    issuedAt: vo.issuedAt,
    units: vo.units,
    icd10: vo.icd10,
    icd10Second: vo.icd10Second,
    diagnosisText: vo.diagnosisText,
    leitsymptomatik: vo.leitsymptomatik,
    leitsymptomatikText: vo.leitsymptomatikText,
    frequency: vo.frequencyPerWeek,
    remedy: vo.remedy,
    positions: vo.positions,
    homeVisit: vo.homeVisit,
    insurerIk: vo.insurerIk,
    insuranceNumber: vo.insuranceNumber,
    insuredStatus: vo.insuredStatus,
    doctorLanr: vo.doctorLanr,
    doctorBsnr: vo.doctorBsnr,
    doctorSigned: vo.doctorSigned,
    prescriptionKind: vo.prescriptionKind,
    practiceIk: practiceIkValue,
  });
}

/**
 * Abgelaufene Verordnungen als „Frist überschritten“ kennzeichnen (status expired + Grund) – nie löschen.
 * Beginnfrist verpasst (HeilM-RL § 15, Vertrag § 6 Abs. 4) oder 12 Wochen Unterbrechung (Vertrag § 7 Abs. 7).
 * Nur in protokollierten Pfaden mit Schreibrecht (canAutoExpire: Akte, Übersicht; danach auditExpired) – lesende
 * Pfade (Doku-Auswahl, Terminplanung, Besuchstag) filtern nur (PR #111 H1/C2). Nur Verordnungen ab dem aktuellen
 * Regelwerk (autoExpiryApplies) – Übernahmen und Altbestand nicht (PR #111 C1). Gibt die geänderten IDs zurück.
 */
export async function expireOverdue(tx: Tx, org: string, rows: PrescriptionRow[], usage: Map<string, string[]>, today = berlinDateIso()): Promise<string[]> {
  const changed: string[] = [];
  for (const r of rows) {
    if (r.status !== "open" && r.status !== "active") continue;
    if (!autoExpiryApplies(r.rulesVersion)) continue;
    const ev = evaluate(r, usage.get(r.id) ?? [], today);
    if (!ev.expiry) continue;
    const done = await tx
      .update(prescriptions)
      .set({ status: "expired", expiredReason: ev.expiry })
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, r.id), inArray(prescriptions.status, ["open", "active"])))
      .returning({ id: prescriptions.id });
    if (done.length) {
      r.status = "expired";
      r.expiredReason = ev.expiry;
      changed.push(r.id);
    }
  }
  return changed;
}

/** Darf dieser Aufruf Verordnungen automatisch ablaufen lassen? Schreibrecht, kein Support-/Nur-Lesen-Modus (H1). */
export function canAutoExpire(auth: AuthContext): boolean {
  return auth.can("medical.write") && !auth.support && !auth.readOnly;
}

async function auditExpired(auth: AuthContext, ids: string[]) {
  for (const id of ids) await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "prescription.expired", entity: "prescription", entityId: id, meta: { automatic: true } });
}

/** Entfernt medizinische Details (für Rollen ohne medical.read). */
export function redact(vo: PrescriptionRow): PrescriptionRow {
  return {
    ...vo,
    diagnosisGroup: "",
    icd10: null,
    icd10Second: null,
    diagnosisText: null,
    leitsymptomatik: null,
    leitsymptomatikText: null,
    accident: false,
    bvg: false,
    remedy: null,
    positions: [],
    doctorName: null,
    doctorLanr: null,
    doctorBsnr: null,
    interruptionNote: null,
    reopenNote: null,
    scanMediaId: null,
    priceSnapshot: null,
    // Kennzeichen „04“/Genehmigung lassen auf den Heilmittelbedarf schließen (GKV Paket C)
    prescriptionKind: null,
    prescriptionKindConfirmedAt: null,
    prescriptionKindConfirmedBy: null,
    prescriptionSpecial: null,
    approvalRef: null,
    approvalDate: null,
    // Herkunftsdaten (Diagnosen aus Foto/eVerordnung) und Vermerke mit Begründungen
    importData: null,
  };
}

export async function listPatientPrescriptions(auth: AuthContext, patientId: string) {
  assertCan(auth, "medical.read");
  const org = auth.organization.id;
  const result = await withOrg(org, async (tx) => {
    const [p] = await tx.select().from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
    if (!p) return null;
    const rows = await tx.select().from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.patientId, patientId))).orderBy(desc(prescriptions.issuedAt), desc(prescriptions.createdAt));
    const usage = await usageFor(tx, org, rows.map((r) => r.id));
    const expired = canAutoExpire(auth) ? await expireOverdue(tx, org, rows, usage) : [];
    const ik = await practiceIk(tx, org);
    const ids = rows.map((r) => r.id);
    const signatures = await missingSignatureCounts(tx, org, ids);
    const receipts = await copaymentReceiptsFor(tx, org, ids);
    const dueOf = (r: (typeof rows)[number], start?: string) => copaymentDue(r, p, usage.get(r.id) ?? [], receipts.get(r.id), undefined, start);
    const starts = await receiptStarts(tx, org, receipts, rows.filter((r) => dueOf(r).startAtReceipt).map((r) => r.id));
    const reports = await reportsFor(tx, org, ids);
    const followUps = await followUpForPatient(tx, org, patientId);
    const deductions = await deductionsFor(tx, org, ids);
    const corrections = await correctionsFor(tx, org, ids);
    const changes = await prescriptionChangesFor(tx, org, ids);
    return {
      patient: p,
      expired,
      practiceIk: ik,
      prescriptions: rows.map((r) => ({
        ...r,
        dates: usage.get(r.id) ?? [],
        evaluation: evaluate(r, usage.get(r.id) ?? []),
        findings: findingsFor(r, ik),
        /** Behandlungen ohne Unterschrift/Papier-Vermerk (Leistungsnachweis) */
        signatures: signatures.get(r.id) ?? { total: 0, missing: 0 },
        signatureRequired: signatureRequired(r.rulesVersion),
        /** Zuzahlungsquittungen (Paket B) und quittierte Summe */
        copaymentReceipts: receipts.get(r.id) ?? [],
        /** Summe der gültigen Zuzahlungsquittungen (ZZ-Belege) – ohne Altvermerk (Paket-B-Nachzug) */
        copaymentCollectedCents: collectedCents(receipts.get(r.id)),
        /** Altvermerk (vor Paket B, ohne Beleg) – zählt als erhalten (Review R2-5), wird aber getrennt ausgewiesen */
        copaymentLegacyCents: legacyCopayment(r)?.cents ?? 0,
        /** erwartete und offene Zuzahlung – dieselbe Berechnung wie beim Quittieren (Review R3-2) */
        copaymentDue: dueOf(r, starts.get(r.id)),
        /** Befreiung erst nach „abrechnungsreif“ hinterlegt (Beträge bleiben stehen) */
        exemptionHint: exemptionHint(r, p.copaymentExemptions),
        /** Behandlungsbeginn vor PodoHero: Angabe (null = noch keine) */
        treatmentStart: treatmentStart(r.importData),
        /** Berichtigungen, Storno und Rücknahme mit altem und neuem Wert */
        history: changes.get(r.id) ?? [],
        /** aus einer anderen Praxissoftware übernommen (auch nach dem Bearbeiten) */
        imported: isImportedPrescription(r),
        /** Therapiebericht (Paket B Teil 2): vorhanden bzw. per 78530 verordnet/angefordert */
        therapyReport: reports.get(r.id) ? { id: reports.get(r.id)!.id, reportDate: reports.get(r.id)!.reportDate } : null,
        therapyReportOrdered: reportOrdered(r.positions),
        /** Hinweis „Folgeverordnung anfordern“ (nur neueste Verordnung) */
        followUp: followUps.get(r.id) ?? null,
        /** GKV Paket C: Vorschlag Kennzeichen Verordnungsart (nur Hinweis, nie gesetzt), Absetzungen, Korrekturvermerke */
        kindSuggestion: r.prescriptionKind ? null : suggestPrescriptionKind(r),
        deductions: deductions.get(r.id) ?? [],
        corrections: corrections.get(r.id) ?? [],
      })),
    };
  });
  if (result) {
    await auditExpired(auth, result.expired);
    await audit({ organizationId: org, userId: auth.user.id, action: "prescriptions.read", entity: "patient", entityId: patientId });
  }
  return result;
}

/** Verordnung zur Auswahl in Doku und Terminplanung */
export type BookablePrescription = {
  id: string;
  label: string;
  remaining: number;
  units: number;
  warning: string | null;
  /** Abweichung von der Frequenz, wenn heute behandelt würde → Begründung Pflicht */
  deviation: FrequencyDeviation | null;
  deviationText: string | null;
  lastDate: string | null;
  diagnosisGroup: string;
  frequency: string | null;
  issuedAt: string;
  urgent: boolean;
  startBy: string | null;
  reopenedAt: string | null;
  /** Beginn erfasst, außerhalb erfolgt (Übernahme) oder per Wiederaufnahme bestätigt → keine Beginnfrist-Warnung */
  started: boolean;
  dates: string[];
};

/**
 * Für die Doku, die Terminplanung und den Besuchstag: Verordnungen der Personen, auf die noch Einheiten gebucht werden
 * können – je Person, mit EINER Abfrage für alle (Besuchstag ohne N+1). Rein lesend: abgelaufene Verordnungen werden
 * nur ausgefiltert, nicht gekennzeichnet (PR #111 H1/C2 – das passiert nur in protokollierten Pfaden, expireOverdue).
 * `medical` = false: Bezeichnung ohne Diagnosegruppe.
 */
export async function bookablePrescriptionsFor(tx: Tx, org: string, patientIds: string[], opts: { medical?: boolean; today?: string } = {}): Promise<Map<string, BookablePrescription[]>> {
  const out = new Map<string, BookablePrescription[]>();
  if (!patientIds.length) return out;
  const today = opts.today ?? berlinDateIso();
  const rows = await tx
    .select()
    .from(prescriptions)
    .where(and(eq(prescriptions.organizationId, org), inArray(prescriptions.patientId, patientIds), inArray(prescriptions.status, ["open", "active"])))
    .orderBy(asc(prescriptions.issuedAt), asc(prescriptions.createdAt));
  const usage = await usageFor(tx, org, rows.map((r) => r.id));
  for (const r of rows) {
    const dates = usage.get(r.id) ?? [];
    const ev = evaluate(r, dates, today);
    // abgelaufen (wie prescriptionGate) oder keine Einheit mehr frei → nicht buchbar
    if (ev.expiry || ev.unitsRemaining <= 0) continue;
    const lastDate = dates.at(-1) ?? null;
    const deviation = frequencyDeviation({ group: r.diagnosisGroup, frequency: r.frequencyPerWeek, lastDate, date: today });
    const label = opts.medical === false ? `Verordnung vom ${dateDe(r.issuedAt)} · noch ${ev.unitsRemaining} von ${r.units} Einheiten` : prescriptionLabel(r, ev.unitsRemaining);
    const list = out.get(r.patientId) ?? [];
    list.push({
      id: r.id,
      label,
      remaining: ev.unitsRemaining,
      units: r.units,
      warning: ev.messages[0] ?? (DIAGNOSIS_GROUPS[r.diagnosisGroup as DiagnosisGroup]?.frequencyBinding ? frequencyUnclear(r.frequencyPerWeek) : null),
      deviation,
      deviationText: deviation ? frequencyDeviationText(deviation) : null,
      lastDate,
      diagnosisGroup: r.diagnosisGroup,
      frequency: r.frequencyPerWeek ?? (DIAGNOSIS_GROUPS[r.diagnosisGroup as DiagnosisGroup]?.defaultFrequency ?? null),
      issuedAt: r.issuedAt,
      urgent: r.urgent,
      startBy: r.startBy,
      reopenedAt: r.reopenedAt,
      started: ev.startState === "started",
      dates,
    });
    out.set(r.patientId, list);
  }
  return out;
}

/** wie bookablePrescriptionsFor, für eine Person */
export async function bookablePrescriptions(tx: Tx, org: string, patientId: string, opts: { medical?: boolean; today?: string } = {}): Promise<BookablePrescription[]> {
  return (await bookablePrescriptionsFor(tx, org, [patientId], opts)).get(patientId) ?? [];
}

/**
 * Für das Doku-Formular: laufende und automatisch abgelaufene Verordnungen mit freien Einheiten. Welche davon am gewählten
 * Behandlungstag gültig waren, entscheidet bookableOn (src/lib/rules/prescription-bookable.ts). Rein lesend.
 */
export async function backdatablePrescriptions(tx: Tx, org: string, patientId: string, /** auch mitliefern, wenn nicht mehr buchbar (am Termin gewählt) – das Formular nennt dann den Grund */ alsoId?: string | null): Promise<BackdatablePrescription[]> {
  const rows = await tx
    .select()
    .from(prescriptions)
    .where(
      and(
        eq(prescriptions.organizationId, org),
        eq(prescriptions.patientId, patientId),
        or(inArray(prescriptions.status, ["open", "active"]), and(eq(prescriptions.status, "expired"), inArray(prescriptions.expiredReason, ["start_missed", "interrupted"])), ...(alsoId ? [eq(prescriptions.id, alsoId)] : [])),
      ),
    )
    .orderBy(asc(prescriptions.issuedAt), asc(prescriptions.createdAt));
  const usage = await usageFor(tx, org, rows.map((r) => r.id));
  return rows
    .map((r) => ({
      id: r.id,
      issuedAt: r.issuedAt,
      urgent: r.urgent,
      units: r.units,
      status: r.status,
      expiredReason: r.expiredReason,
      diagnosisGroup: r.diagnosisGroup,
      frequency: r.frequencyPerWeek,
      startBy: r.startBy,
      reopenedAt: r.reopenedAt,
      rulesVersion: r.rulesVersion,
      importedOn: r.createdAt ? berlinDateIso(r.createdAt) : null,
      startedOn: startedElsewhereOn(r.importData),
      dates: usage.get(r.id) ?? [],
    }))
    .filter((r) => r.dates.length < r.units || r.id === alsoId);
}

/** Übersicht aller laufenden Verordnungen der Praxis (Ampel). */
export async function listRunningPrescriptions(auth: AuthContext, statuses: PrescriptionStatus[] = ["open", "active", "completed", "billing_ready", "correction_needed"]) {
  assertCan(auth, "patients.read");
  const medical = auth.can("medical.read");
  const org = auth.organization.id;
  const rows = await withOrg(org, async (tx) => {
    const list = await tx
      .select({ vo: prescriptions, p: { id: patients.id, number: patients.number, firstName: patients.firstName, lastName: patients.lastName, title: patients.title, salutation: patients.salutation, insurerName: patients.insurerName }, birthDate: patients.birthDate, exemptions: patients.copaymentExemptions })
      .from(prescriptions)
      .innerJoin(patients, eq(patients.id, prescriptions.patientId))
      .where(and(eq(prescriptions.organizationId, org), inArray(prescriptions.status, statuses)))
      .orderBy(asc(prescriptions.startBy), asc(prescriptions.issuedAt));
    const usage = await usageFor(tx, org, list.map((r) => r.vo.id));
    const expired = canAutoExpire(auth) ? await expireOverdue(tx, org, list.map((r) => r.vo), usage) : [];
    const ik = await practiceIk(tx, org);
    // Abrechnungsliste: Stand der Zuzahlung nach den Quittungen, nicht nach dem Altvermerk (copayment_paid_at)
    const ready = medical ? list.filter((r) => r.vo.status === "billing_ready").map((r) => r.vo.id) : [];
    const receipts = await copaymentReceiptsFor(tx, org, ready);
    const starts = await receiptStarts(tx, org, receipts, ready);
    const copayment = (r: (typeof list)[number]) =>
      ready.includes(r.vo.id)
        ? copaymentStateLabel(copaymentDue(r.vo, { birthDate: r.birthDate, copaymentExemptions: r.exemptions }, usage.get(r.vo.id) ?? [], receipts.get(r.vo.id), undefined, starts.get(r.vo.id)), collectedCents(receipts.get(r.vo.id)) + (legacyCopayment(r.vo)?.cents ?? 0))
        : null;
    // Ohne medizinisches Leserecht (Empfang): nur Fristen/Einheiten, keine Diagnose-/Arztdetails
    const out = list
      .filter((r) => (statuses as string[]).includes(r.vo.status))
      .map(({ exemptions, birthDate, ...r }) => ({ ...r, copaymentState: copayment({ ...r, exemptions, birthDate }), exemptionHint: medical ? exemptionHint(r.vo, exemptions) : null, vo: medical ? r.vo : redact(r.vo), evaluation: evaluate(r.vo, usage.get(r.vo.id) ?? []), findings: medical ? findingsFor(r.vo, ik) : [] }));
    return { out, expired };
  });
  await auditExpired(auth, rows.expired);
  await audit({ organizationId: org, userId: auth.user.id, action: "prescriptions.list", meta: { n: rows.out.length } });
  return rows.out;
}

/** Legt eine Verordnung an oder ändert sie (nur solange noch keine Einheit erbracht wurde). */
/** Herkunft beim Anlegen aus einem Import (eVerordnung) – nur beim Neuanlegen, Bearbeitungen behalten die Herkunft. */
export type PrescriptionOrigin = { source: "everordnung"; externalRef: string; importData: Record<string, unknown> };

/**
 * `opts.tx`: in einer bestehenden Transaktion des Aufrufers speichern (z. B. eVerordnung-Import zusammen mit
 * der Patientenanlage). Dann schreibt diese Funktion KEIN Audit – der Aufrufer ruft nach dem Commit
 * `afterCommit()` auf. Ohne `tx`: eigene Transaktion, Audit nach dem Commit (wie bisher).
 */
export async function savePrescription(
  auth: AuthContext,
  d: PrescriptionInput,
  opts: { origin?: PrescriptionOrigin; tx?: Tx } = {},
): Promise<{ id: string; warnings: string[]; afterCommit?: () => Promise<void> } | { error: string }> {
  assertCan(auth, "medical.write");
  const blocked = gkvGuard(auth.organization, "verordnungen");
  if (blocked) return blocked;
  const org = auth.organization.id;
  const today = berlinDateIso();
  // erst jede Zeile prüfen (Einheiten ≥ 1), dann doppelte Positionsnummern zusammenfassen – PR #111 Runde 2/3 (H-2)
  const prepared = preparePositions(d.positions.map((p) => ({ ...(p.position ? { position: p.position } : {}), label: p.label, units: p.units })));
  if ("error" in prepared) return { error: prepared.error };
  const positions = prepared.positions;
  // über der Höchstmenge trotzdem speichern (Hinweis kommt aus findingsFor bzw. validatePrescription)
  const check = validatePrescription({ issuedAt: d.issuedAt, diagnosisGroup: d.diagnosisGroup, units: d.units, positions, icd10: d.icd10, today, prescriptionKind: "04" /* Höchstmenge meldet findingsFor mit dem echten Kennzeichen */ });
  if (check.errors.length) return { error: check.errors[0] };

  const ocr = d.source === "ocr" ? parseImportData(d.importData) : null;
  if (d.source === "ocr" && !ocr) return { error: "Die ausgelesenen Daten sind ungültig – bitte erneut auslesen oder manuell erfassen." };
  if (ocr && !d.scanMediaId) return { error: "Zur Auslesung gehört das Foto der Verordnung." };

  const run = async (tx: Tx): Promise<{ error: string } | { id: string; warnings: string[]; created: boolean; correction?: boolean; changedFields?: string[]; previousSnapshot?: unknown; correctionBasis?: { doctorChangedOn?: string; typo?: boolean }; start?: { from: TreatmentStart | null; to: TreatmentStart | null } }> => {
    const [p] = await tx
      .select({ id: patients.id, birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions })
      .from(patients)
      .where(and(eq(patients.organizationId, org), eq(patients.id, d.patientId)));
    if (!p) return { error: "Patient nicht gefunden." };
    if (d.scanMediaId) {
      const [m] = await tx.select({ id: media.id }).from(media).where(and(eq(media.organizationId, org), eq(media.id, d.scanMediaId), eq(media.patientId, d.patientId), eq(media.purpose, "prescription")));
      if (!m) return { error: "Das Foto der Verordnung gehört nicht zu diesem Patienten." };
    }
    const [oldRow] = d.id
      ? await tx.select({ status: prescriptions.status, importData: prescriptions.importData, rulesVersion: prescriptions.rulesVersion, externalRef: prescriptions.externalRef, prescriptionKind: prescriptions.prescriptionKind }).from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, d.id), eq(prescriptions.patientId, d.patientId))).for("update")
      : [];
    // Zuzahlung (Schätzung): Preise aus der bundeseinheitlichen Vergütungsliste (Anlage 2) zum heutigen Datum,
    // Altpositionen ohne Listenpreis aus dem Leistungskatalog (Feld „GKV-Position“). Endgültig: Preis-Snapshot bei
    // Abrechnungsreife mit den echten Behandlungstagen (changePrescriptionStatus).
    const codes = positions.map((x) => x.position).filter((x): x is string => !!x && !priceFor(x, today));
    const priced = codes.length
      ? await tx.select({ gkvPosition: services.gkvPosition, priceCents: services.priceCents }).from(services).where(and(eq(services.organizationId, org), inArray(services.gkvPosition, codes), isNotNull(services.gkvPosition)))
      : [];
    const catalogPrice = new Map(priced.map((s) => [s.gkvPosition, s.priceCents]));
    const cost = remedyCostCents(positions.map((x) => ({ units: x.units, priceCents: x.position ? (priceFor(x.position, today)?.cents ?? catalogPrice.get(x.position)) : null })));
    const maxUnits = Math.max(0, ...positions.map((x) => x.units));
    // Behandlungsbeginn vor PodoHero (anderes Programm): bestimmt die Pauschale und wahrt die Beginnfrist
    // Ein leeres oder unverändertes Feld lässt die gespeicherte Angabe stehen – das Formular kann älter sein als sie.
    // Entfernt wird sie nur ausdrücklich an der Verordnung („Behandlungsbeginn ändern“, setTreatmentStart).
    const keptStart = treatmentStart(oldRow?.importData);
    const newStart: TreatmentStart | null = d.startedOnAsked && d.startedOn && !(keptStart && d.startedOn === d.startedOnWas) ? { on: d.startedOn } : keptStart;
    const startedOn = newStart?.on ?? null;
    if (startedOn) {
      const firstRecorded = d.id ? ((await usageFor(tx, org, [d.id])).get(d.id)?.[0] ?? null) : null;
      const problem = treatmentStartProblem(startedOn, d, firstRecorded, today);
      if (problem) return { error: problem };
    }
    // Schätzung: je Einheit ein eigener (gedachter) Behandlungstag ab heute – mehrere Einträge am selben Tag zählen seit
    // Runde 4 nur einmal je Tag (priceSnapshot), gleiche Tage würden die Zuzahlung zu niedrig schätzen
    const estimate = priceSnapshot({ positions, treatmentDates: Array.from({ length: maxUnits }, (_, i) => addDaysIso(today, i)), birthDate: p.birthDate, exemptions: p.copaymentExemptions, computedOn: today, insurerIk: d.insurerIk, startedOn });
    const warnings = [...check.warnings];
    if (d.startedOnAsked && startedOn && startedOn !== d.startedOn) warnings.push(`Der eingetragene Behandlungsbeginn (${dateDe(startedOn)}) bleibt gespeichert. Ändern oder entfernen: an der Verordnung unter „Behandlungsbeginn ändern“.`);
    // Jahreswechsel 2026/2027: die Schätzung nimmt „Beginn heute“ an (10 € je Verordnung); beginnt die Behandlung erst
    // ab 01.01.2027, sind es 15 € (erster Behandlungstag maßgeblich) – nur vor der ersten Behandlung (nicht bei Korrektur)
    const flatChangeNote = startedOn ? null : estimate.flatFeeCents > 0 || !estimate.complete ? copaymentFlatChangeNote(today, startDeadline(d.issuedAt, d.urgent)) : null;
    if (!cost.complete) warnings.push("Für mindestens eine Position gibt es keinen Preis in der Vergütungsliste Podologie (Anlage 2) – Zuzahlung bitte prüfen.");
    const exemption = exemptOn(p.copaymentExemptions, today);
    if (d.copaymentExempt && !exemption) {
      warnings.push("„Zuzahlungsfrei“ ist angekreuzt, aber es ist keine gültige Befreiungsbescheinigung hinterlegt – auf die Zuzahlung darf nur mit Bescheinigung verzichtet werden.");
    }
    // Bescheinigung „der Krankenkasse“ (Vertrag § 8 Abs. 3): von einer anderen Kasse als auf der VO → bitte prüfen
    if (exemption?.insurerIk && d.insurerIk && normalizeId(exemption.insurerIk) !== normalizeId(d.insurerIk)) {
      warnings.push(`Die gültige Befreiungsbescheinigung ist von einer anderen Krankenkasse (IK ${exemption.insurerIk}) als auf der Verordnung (IK ${d.insurerIk}) – bitte prüfen (Kassenwechsel?).`);
    }
    const ik = await practiceIk(tx, org);
    const importBase = ocr ?? opts.origin?.importData ?? oldRow?.importData ?? null;
    // Herkunft merken, bevor unten das aktuelle Regelwerk eingetragen wird – sonst entfiele die Frage nach dem Beginn
    const start = (keptStart?.on ?? null) !== startedOn ? { from: keptStart, to: newStart } : undefined;
    // „Korrektur nötig“: ohne neue Angabe exakt unverändert lassen – das Regelwerk (und damit die Herkunft) bleibt dort
    // stehen, und jede Änderung an import_data sperrt den Abschluss ohne Neuabrechnung (gkv-billing.ts, Trigger 0066)
    const untouched = oldRow?.status === "correction_needed" && !ocr && !start;
    const mergedImportData = untouched ? oldRow.importData : withTreatmentStart(oldRow?.status === "correction_needed" ? importBase : withImportOrigin(importBase, oldRow), newStart);
    const values = {
      issuedAt: d.issuedAt,
      doctorName: d.doctorName ?? null,
      doctorLanr: d.doctorLanr ?? null,
      doctorBsnr: d.doctorBsnr ?? null,
      diagnosisGroup: d.diagnosisGroup,
      icd10: d.icd10 ?? null,
      remedy: d.remedy ?? null,
      units: d.units,
      frequencyPerWeek: d.frequencyPerWeek ?? null,
      homeVisit: d.homeVisit,
      urgent: d.urgent,
      copaymentExempt: d.copaymentExempt,
      therapyReportRequested: d.therapyReportRequested,
      positions,
      icd10Second: d.icd10Second ?? null,
      diagnosisText: d.diagnosisText ?? null,
      leitsymptomatik: d.leitsymptomatik ?? null,
      leitsymptomatikText: d.leitsymptomatikText ?? null,
      insurerIk: d.insurerIk ?? null,
      insuranceNumber: d.insuranceNumber ?? null,
      insuredStatus: d.insuredStatus ?? null,
      accident: d.accident,
      bvg: d.bvg,
      doctorSigned: d.doctorSigned ? true : d.doctorSignedAsked ? false : null,
      startBy: startDeadline(d.issuedAt, d.urgent),
      copaymentCents: d.copaymentExempt && !estimate.lines.length ? 0 : estimate.copaymentCents,
      rulesVersion: RULES_VERSION,
      ...(d.scanMediaId ? { scanMediaId: d.scanMediaId } : {}),
      ...(ocr ? { source: "ocr" } : {}),
      // Herkunftsdaten bleiben, Angabe zum Beginn wird ergänzt bzw. ersetzt
      importData: mergedImportData,
    };
    const findings = findingsFor({ ...(values as unknown as PrescriptionRow), rulesVersion: RULES_VERSION, prescriptionKind: oldRow?.prescriptionKind ?? null }, ik);
    for (const f of findings) warnings.push(`${f.level === "warning" ? "Hinweis" : f.level === "start" ? "Fehler (Behandlung darf nicht beginnen)" : "Fehler (vor Abrechnung korrigieren)"}: ${f.message}`);
    if (d.id) {
      const [old] = await tx
        .select()
        .from(prescriptions)
        .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, d.id), eq(prescriptions.patientId, d.patientId)))
        .for("update");
      if (!old) return { error: "Verordnung nicht gefunden." };
      const used = (await usageFor(tx, org, [d.id])).get(d.id)?.length ?? 0;
      // „Korrektur nötig“ (GKV Paket C): abgerechnete Verordnung nach Korrekturvermerk wieder bearbeitbar – Regelwerk und
      // Zuzahlung der Erstabrechnung bleiben (neuer Snapshot erst mit „abrechnungsreif“), Änderung im Audit als Korrektur
      if (old.status === "correction_needed") {
        if (d.units < used) return { error: `Es sind schon ${used} Einheiten erbracht – weniger verordnete Einheiten sind nicht möglich.` };
        const before = await prescriptionJson(tx, org, d.id);
        await tx.update(prescriptions).set({ ...values, rulesVersion: old.rulesVersion, copaymentCents: old.copaymentCents }).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, d.id)));
        // Audit: Namen der geänderten Felder (keine Werte – Diagnosen/ICD), damit keine Änderung im Korrekturstatus still bleibt
        const changedFields = changedPrescriptionFields(before, await prescriptionJson(tx, org, d.id));
        const changed = correctionDiff(old, { ...values, scanMediaId: d.scanMediaId ?? old.scanMediaId }).values;
        const reason = (await correctionsFor(tx, org, [d.id])).get(d.id)?.find((c) => !c.resolvedAt)?.reason;
        if (changed.length) await addPrescriptionChange(tx, { org, userId: auth.user.id }, { prescriptionId: d.id, patientId: d.patientId, kind: "correction", note: reason ?? "Korrektur nach der Abrechnung", values: changed });
        return { id: d.id, warnings, created: false, correction: true, changedFields, start };
      }
      if (old.status === "billing_ready") return { error: "Bitte zuerst „Abrechnungsreif zurücknehmen“, dann die Angaben berichtigen." };
      if (prescriptionCorrectable(old, used)) {
        const reason = correctionInput.safeParse(d);
        if (!reason.success) return { error: reason.error.issues[0]?.message ?? "Eingaben prüfen." };
        const { correctionNote: note, correctionBasis: basis, doctorChangedOn } = reason.data;
        const diff = correctionDiff(old, { ...values, scanMediaId: d.scanMediaId ?? old.scanMediaId });
        const problem = correctionProblem(diff, { note, basis, doctorChangedOn }, { issuedAt: d.issuedAt, today });
        if (problem) return { error: problem };
        if (d.units < used) return { error: `Es sind schon ${used} Einheiten erbracht – weniger verordnete Einheiten sind nicht möglich.` };
        const dates = (await usageFor(tx, org, [d.id])).get(d.id) ?? [];
        if (d.issuedAt > dates[0]) return { error: `Das Ausstellungsdatum liegt nach der ersten Behandlung (${dateDe(dates[0])}).` };
        if (diff.keys.some((k) => k === "issuedAt" || k === "urgent") && !startedOn && dates[0] > values.startBy) warnings.push(`Die erste Behandlung (${dateDe(dates[0])}) liegt nach dem spätesten Beginn (${dateDe(values.startBy)}) – bitte prüfen.`);
        if (basis === "doctor" && diff.keys.includes("insurerIk")) warnings.push("Die Krankenkasse darf auf der Verordnung nicht handschriftlich geändert werden (Anlage 3 Ziff. 5 Buchst. a). Bitte prüfen, ob eine neue Verordnung nötig ist.");
        const doctorField = diff.doctor.length ? (basis === "doctor" ? { doctorChangedOn } : { typo: true }) : {};
        // Einheiten geändert: voll erbracht → abgeschlossen; wieder Einheiten frei (ohne Abbruchvermerk) → läuft weiter
        const status = old.status === "active" && used >= d.units ? "completed" : old.status === "completed" && !old.interruptionNote && used < d.units ? "active" : old.status;
        // Preisstand gilt nach geänderten Positionen/Einheiten nicht mehr – neu bei „abrechnungsreif“
        const next = {
          ...values,
          rulesVersion: old.rulesVersion,
          doctorSigned: diff.keys.includes("doctorSigned") ? values.doctorSigned : old.doctorSigned,
          status,
          ...(diff.price ? { priceSnapshot: null, remedyCostCents: null } : {}),
        };
        const receipts = (await copaymentReceiptsFor(tx, org, [d.id])).get(d.id);
        const row = { ...old, ...next };
        const due = copaymentDue(row, p, dates, receipts);
        const copaymentCents = due.expectedCents ?? old.copaymentCents;
        await addPrescriptionChange(tx, { org, userId: auth.user.id }, { prescriptionId: d.id, patientId: d.patientId, kind: "correction", note, values: diff.values, ...doctorField });
        await tx.update(prescriptions).set({ ...next, copaymentCents }).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, d.id)));
        const received = collectedCents(receipts);
        const over = overpaidText(due);
        if (over) warnings.push(over);
        else if (received > 0 && (due.openCents ?? 0) > 0) warnings.push(`Zuzahlung neu berechnet: quittiert sind ${money(received)}, offen sind noch ${money(due.openCents)}.`);
        return { id: d.id, warnings, created: false, correction: true, changedFields: diff.keys, correctionBasis: doctorField, ...(diff.price && old.priceSnapshot ? { previousSnapshot: old.priceSnapshot } : {}), start };
      }
      if (old.status !== "open" || used > 0) return { error: "Die Verordnung ist in diesem Stand nicht mehr änderbar." };
      await tx.update(prescriptions).set(values).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, d.id)));
      if (flatChangeNote) warnings.push(`Hinweis: ${flatChangeNote}`);
      return { id: d.id, warnings, created: false, start };
    }
    const [row] = await tx
      .insert(prescriptions)
      .values({ ...values, ...(opts.origin ? { ...opts.origin, importData: mergedImportData } : {}), organizationId: org, patientId: d.patientId, status: "open", createdBy: auth.user.id })
      .returning({ id: prescriptions.id });
    if (flatChangeNote) warnings.push(`Hinweis: ${flatChangeNote}`);
    return { id: row.id, warnings, created: true, start };
  };
  const result = opts.tx ? await run(opts.tx) : await withOrg(org, run);
  if ("error" in result) return { error: result.error };
  const writeAudit = () =>
    audit({ organizationId: org, userId: auth.user.id, action: result.created ? "prescription.create" : "prescription.update", entity: "prescription", entityId: result.id, meta: { patientId: d.patientId, rulesVersion: RULES_VERSION, source: ocr ? "ocr" : undefined, edited: ocr?.edited, correction: result.correction || undefined, changedFields: result.changedFields, ...result.correctionBasis, ...(result.previousSnapshot ? { previousSnapshot: result.previousSnapshot } : {}), ...(result.start ? { treatmentStart: result.start } : {}) } });
  if (opts.tx) return { id: result.id, warnings: result.warnings, afterCommit: writeAudit };
  await writeAudit();
  return { id: result.id, warnings: result.warnings };
}

/** Vermerk, wenn nach Fristablauf das Erbrachte abgerechnet wird und keiner eingetragen ist */
export const EXPIRED_BILLING_NOTE = "Frist überschritten – nur erbrachte Behandlungen abgerechnet";

const unitsMaxQuestion = (a: { units: number; max: number }) =>
  `Es sind ${a.units} Einheiten erbracht, die Höchstmenge je Verordnung ist ${a.max} (Verordnungsart 03). PodoHero kürzt nichts. Bitte klären, ob alle Einheiten abgerechnet werden können, und bewusst bestätigen.`;

export async function changePrescriptionStatus(
  auth: AuthContext,
  input: { id: string; patientId: string; to: PrescriptionStatus; interruptionNote?: string | null; /** als zusätzliche Leistung bestätigte private Belege („Verordnung:Beleg“) */ privateAck?: string[]; /** bestätigte Leistungen je Behandlungstag, falls nicht eindeutig (position-days.ts) */ distribution?: DistributionLine[] | null; /** Tage ohne Leistung sind Absicht */ emptyDaysOk?: boolean; /** Einheiten über der Höchstmenge (Verordnungsart 03) bewusst abrechnen */ confirmUnitsMax?: boolean; /** Storno trotz erbrachter Behandlungen bestätigt */ confirmDelivered?: boolean },
): Promise<{ ok: true; warning?: string } | { error: string; confirm?: PrivateDocument[]; distribution?: DistributionQuestion; unitsMax?: { units: number; max: number }; cancelDelivered?: number }> {
  assertCan(auth, "medical.write");
  const blocked = gkvGuard(auth.organization, "verordnungen");
  if (blocked) return blocked;
  const org = auth.organization.id;
  const today = berlinDateIso();
  const result = await withOrg(org, async (tx) => {
    // gegen gleichzeitig entstehende private Belege (gleiche Sperre wie createInvoice, vor der Zeilensperre)
    if (input.to === "billing_ready") await lockInvoiceRecords(tx, org);
    const [vo] = await tx.select().from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.id), eq(prescriptions.patientId, input.patientId))).for("update");
    if (!vo) return { error: "Verordnung nicht gefunden." };
    if (input.to === "billed") return { error: "„Abgerechnet“ wird nur über einen Abrechnungslauf gesetzt." };
    // „Abrechnungsreif zurücknehmen“ nach Fristablauf: wieder „Frist überschritten“, nicht „abgeschlossen“
    if (vo.status === "billing_ready" && input.to === "expired" && !vo.expiredReason) return { error: "Die Verordnung war nicht abgelaufen – bitte „Abrechnungsreif zurücknehmen“ wählen." };
    const target: PrescriptionStatus = vo.status === "billing_ready" && input.to === "completed" && vo.expiredReason ? "expired" : input.to;
    const used = (await usageFor(tx, org, [vo.id])).get(vo.id)?.length ?? 0;
    // Wiederaufnahme aus „Frist überschritten“: Begründung kommt im selben Feld, gehört aber nicht in den
    // Abbruch-/Unterbrechungsvermerk (der geht in den Abrechnungsexport) → Vermerk „reopen“ in prescription_changes
    const reopen = vo.status === "expired" && (input.to === "open" || input.to === "active");
    // Storno und dessen Rücknahme: Begründung steht in prescription_changes, nicht im Protokoll
    const cancel = input.to === "cancelled";
    const restore = vo.status === "cancelled";
    const lateBilling = vo.status === "expired" && input.to === "billing_ready";
    const given = input.interruptionNote?.trim() || null;
    const note = reopen || cancel || restore ? given : given || vo.interruptionNote || (lateBilling ? EXPIRED_BILLING_NOTE : null);
    // offener Korrekturvermerk (GKV Paket C): Rückweg „abrechnungsreif“ → „Korrektur nötig“ und Hinweis zur Zuzahlung
    const [openCorrection] = vo.status === "correction_needed" || vo.status === "billing_ready" || input.to === "correction_needed"
      ? await tx.select().from(prescriptionCorrections).where(and(eq(prescriptionCorrections.organizationId, org), eq(prescriptionCorrections.prescriptionId, vo.id), isNull(prescriptionCorrections.resolvedAt)))
      : [];
    const t = canTransition(vo.status as PrescriptionStatus, target, { unitsUsed: used, units: vo.units, interruptionNote: note, rulesVersion: vo.rulesVersion, openCorrection: !!openCorrection, billedBefore: !!vo.billedAt || !!openCorrection });
    if (!t.ok) return { error: t.reason };
    if (cancel && used > 0 && (!input.confirmDelivered || (given ?? "").length < NOTE_MIN)) {
      return { error: `Es ${used === 1 ? "ist schon 1 Behandlung" : `sind schon ${used} Behandlungen`} auf diese Verordnung dokumentiert. Nach dem Storno werden sie nicht mit der Krankenkasse abgerechnet. Bitte bestätigen und begründen (mind. ${NOTE_MIN} Zeichen).`, cancelDelivered: used };
    }
    const extra: Partial<typeof prescriptions.$inferInsert> = reopen || cancel || restore ? {} : { interruptionNote: note ?? null };
    if (cancel || restore) await addPrescriptionChange(tx, { org, userId: auth.user.id }, { prescriptionId: vo.id, patientId: vo.patientId, kind: cancel ? "cancel" : "restore", note: given });
    let auditMeta: Record<string, unknown> = {};
    let warning: string | null = null;
    if (input.to === "billing_ready") {
      // Pflichtangaben (Anlage 3): Korrekturen müssen vor Einreichung zur Abrechnung erfolgt sein
      const findings = findingsFor(vo, await practiceIk(tx, org));
      const block = findings.find((f) => f.level !== "warning");
      if (blocksBilling(findings) && block) return { error: `Noch nicht abrechnungsreif: ${block.message}` };
      // Leistungsnachweis: jede Behandlung mit Unterschrift der versicherten Person bzw. bewusstem Papier-Vermerk
      // (Anlage 3 Buchst. o, GKV Paket B) – für Verordnungen nach aktuellem Regelwerk
      if (signatureRequired(vo.rulesVersion)) {
        const sig = (await missingSignatureCounts(tx, org, [vo.id])).get(vo.id);
        if (sig?.missing) return { error: `Noch nicht abrechnungsreif: ${sig.missing === 1 ? "Eine Behandlung hat" : `${sig.missing} Behandlungen haben`} keine Unterschrift der versicherten Person – bitte im Leistungsnachweis nachtragen oder „Unterschrift auf der Papier-Verordnung“ vermerken.` };
      }
      // Preis-Snapshot mit den echten Behandlungstagen (Preis nach Behandlungsdatum, Zuzahlung je Tag)
      const [pt] = await tx.select({ birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions, insurerIk: patients.insurerIk }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, vo.patientId)));
      const dates = (await usageFor(tx, org, [vo.id])).get(vo.id) ?? [];
      // vorzeitig beendet = Abbruchvermerk UND weniger Einheiten erbracht als verordnet → 78610 nur einmal je Tag
      // (Runde 2; Runde 3 H-4: ein alter Vermerk nach Wiederaufnahme und vollständiger Behandlung zählt nicht)
      const endedEarly = !!note && used < vo.units;
      // Therapiebericht (78530) zählt mit dem Berichtsdatum (Paket B Teil 2)
      const reportDate = await therapyReportDate(tx, org, vo.id);
      // Übernahme mit unbekanntem Beginn: 10 € oder 15 € je Verordnung – nachfragen statt annehmen
      if (treatmentStartUnclear(vo, dates, today)) return { error: `Noch nicht abrechnungsreif: ${TREATMENT_START_UNCLEAR}` };
      const startedOn = startedElsewhereOn(vo.importData);
      const calculate = (distribution: DistributionLine[] | null) => priceSnapshot({ positions: vo.positions, treatmentDates: dates, birthDate: pt?.birthDate, exemptions: pt?.copaymentExemptions, computedOn: today, insurerIk: vo.insurerIk ?? pt?.insurerIk ?? null, endedEarly, therapyReportDate: reportDate, startedOn, distribution });
      let snap = calculate(null);
      // ohne Preis für jede Position und jeden Behandlungstag keine korrekten Heilmittelkosten/Zuzahlung (PR #111 S2)
      if (!snap.complete) return { error: `Noch nicht abrechnungsreif: Preis fehlt. ${snap.notes.filter((n) => n.startsWith("Kein Preis")).join(" ") || "Keine Behandlung erfasst."} Bitte jeder Position eine Positionsnummer aus der Vergütungsliste zuordnen.` };
      // Kennzeichen Verordnungsart (Anlage 3 § 302, 8.1.12) muss bestätigt sein – nie raten (GKV Paket C)
      if (!vo.prescriptionKind) return { error: `Noch nicht abrechnungsreif: ${KIND_MISSING}` };
      // mehr erbracht als die Höchstmenge (Verordnungsart 03): nicht kürzen, aber bewusst bestätigen lassen
      const above = unitsAboveMax(vo, used);
      const unitsMax = above ? { unitsMax: above } : {};
      // Leistungen je Tag nicht eindeutig (Abbruch, 78010 und 78020 …): bestätigen lassen, nichts Unerbrachtes ansetzen
      const question = distributionQuestion({ positions: vo.positions, dates, endedEarly, startedOn, stored: vo.priceSnapshot as PriceSnapshot | null });
      if (question) {
        const problem = input.distribution ? distributionProblem(question, input.distribution, !!input.emptyDaysOk) : DISTRIBUTION_QUESTION;
        if (problem) return { error: problem, distribution: question, ...unitsMax };
        snap = { ...calculate(input.distribution!), confirmedDistribution: question.days };
        if (!snap.complete) return { error: `Noch nicht abrechnungsreif: ${snap.notes.filter((n) => n.startsWith("Kein Preis")).join(" ")}`, distribution: question };
      }
      if (above && !input.confirmUnitsMax) return { error: unitsMaxQuestion(above), ...unitsMax, ...(question ? { distribution: question } : {}) };
      if (above) snap.confirmedUnitsMax = above.units;
      // Privat gegen Kasse: dieselbe Behandlung nicht doppelt abrechnen (Zusatzleistung nach Bestätigung möglich)
      const privateDocs = await privateDocumentsFor(tx, org, [vo.id]);
      // Belege sehen und bestätigen nur Personen mit Zugriff auf Rechnungen (nicht Azubis)
      if (privateDocs.length && !auth.can("invoices.read")) return { error: PRIVATE_DOCUMENTS_NEUTRAL };
      const ask = privateDocs.filter((x) => !input.privateAck?.includes(x.key));
      if (ask.length) return { error: privateDocumentsQuestion(ask), confirm: ask, ...unitsMax, ...(question ? { distribution: question } : {}) };
      if (privateDocs.length) snap.confirmedPrivateDocuments = privateDocs.map((x) => x.id);
      Object.assign(extra, { priceSnapshot: snap, remedyCostCents: snap.remedyCents, copaymentCents: snap.copaymentCents });
      // bisherigen Snapshot nachvollziehbar halten, wenn neu berechnet wird (billing_ready → completed → billing_ready, S1)
      auditMeta = { snapshot: { remedyCents: snap.remedyCents, copaymentCents: snap.copaymentCents, computedOn: snap.computedOn }, ...(above ? { confirmedUnitsMax: above } : {}), ...(question ? { confirmedDistribution: snap.lines.map((l) => `${l.date} ${l.position} × ${l.units}`) } : {}), ...(privateDocs.length ? { confirmedPrivateDocuments: privateDocs.map((x) => x.number ?? x.id) } : {}), ...(vo.priceSnapshot ? { previousSnapshot: vo.priceSnapshot } : {}) };
      // 78530 verordnet, aber kein Bericht → wird nicht abgerechnet; Hinweis statt Sperre (Review R2-23)
      if (!reportDate && reportOrdered(vo.positions)) warning = "Therapiebericht fehlt – Position 78530 wird nicht abgerechnet. Bericht erstellen und „abrechnungsreif“ erneut setzen, falls er angefordert war.";
      // Neuabrechnung nach Korrektur: geändertes Zuzahlungs-Soll anzeigen (nicht blockieren) – gegenüber der
      // Erstabrechnung und gegenüber bereits ausgestellten Zuzahlungsquittungen (+ Altvermerk)
      if (openCorrection) {
        const hint = rebillCopaymentHint(snap.copaymentCents, openCorrection.originalCopaymentCents, collectedCents((await copaymentReceiptsFor(tx, org, [vo.id])).get(vo.id)) + (legacyCopayment(vo)?.cents ?? 0));
        if (hint) warning = warning ? `${warning} ${hint}` : hint;
      } else if (pt) {
        // zu viel quittiert (z. B. nach nachgetragener früherer Behandlung) – bei offener Korrektur meldet das schon rebillCopaymentHint
        const hint = overpaidText(copaymentDue({ ...vo, priceSnapshot: snap }, pt, dates, (await copaymentReceiptsFor(tx, org, [vo.id])).get(vo.id)));
        if (hint) warning = warning ? `${warning} ${hint}` : hint;
      }
    }
    if (vo.status === "billing_ready" && (target === "completed" || target === "expired") && vo.priceSnapshot) auditMeta = { previousSnapshot: vo.priceSnapshot };
    if (vo.status === "billing_ready" && target === "expired" && vo.interruptionNote === EXPIRED_BILLING_NOTE) extra.interruptionNote = null;
    if (cancel || restore) auditMeta = { ...auditMeta, unitsUsed: used, ...(cancel && used > 0 ? { confirmedDelivered: true } : {}), ...(given ? { noted: true } : {}) };
    if (target === "cancelled" || target === "expired") {
      // storniert bzw. verfallen und mehr quittiert als für das Erbrachte fällig → Erstattung
      const [pt] = await tx.select({ birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, vo.patientId)));
      warning = overpaidText(copaymentDue({ ...vo, status: target, expiredReason: vo.expiredReason ?? "manual" }, pt ?? { birthDate: null, copaymentExemptions: [] }, (await usageFor(tx, org, [vo.id])).get(vo.id) ?? [], (await copaymentReceiptsFor(tx, org, [vo.id])).get(vo.id)));
    }
    if (target === "expired") extra.expiredReason = vo.expiredReason ?? "manual";
    if (target === "open" || target === "active") {
      const [pt] = await tx.select({ birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, vo.patientId)));
      Object.assign(extra, runningAgainAmounts(vo, pt, (await usageFor(tx, org, [vo.id])).get(vo.id) ?? [], target));
      if (vo.priceSnapshot) auditMeta = { ...auditMeta, previousSnapshot: vo.priceSnapshot };
    }
    if (reopen) {
      // reopen_note (Altbestand) bleibt unberührt, sonst ginge die frühere Begründung verloren
      Object.assign(extra, { expiredReason: null, reopenedAt: today });
      await addPrescriptionChange(tx, { org, userId: auth.user.id }, { prescriptionId: vo.id, patientId: vo.patientId, kind: "reopen", note });
    }
    await tx.update(prescriptions).set({ status: target, ...extra }).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, vo.id)));
    return { ok: true as const, from: vo.status, to: target, warning, meta: reopen ? { reopen: true, noted: true, expiredReason: vo.expiredReason } : auditMeta };
  });
  if ("error" in result) return { error: result.error ?? "Fehler", ...("confirm" in result && result.confirm ? { confirm: result.confirm } : {}), ...("distribution" in result && result.distribution ? { distribution: result.distribution } : {}), ...("unitsMax" in result && result.unitsMax ? { unitsMax: result.unitsMax } : {}), ...("cancelDelivered" in result && result.cancelDelivered ? { cancelDelivered: result.cancelDelivered } : {}) };
  await audit({ organizationId: org, userId: auth.user.id, action: "prescription.status", entity: "prescription", entityId: input.id, meta: { from: result.from, to: result.to, ...result.meta } });
  return result.warning ? { ok: true, warning: result.warning } : { ok: true };
}

/**
 * Behandlungsbeginn vor PodoHero festhalten (übernommene Verordnungen): Datum der ersten Behandlung im bisherigen Programm
 * oder null = bestätigt, dass die erste Behandlung in PodoHero erfasst ist bzw. noch bevorsteht.
 */
export async function setTreatmentStart(auth: AuthContext, input: { id: string; patientId: string; startedOn: string | null }): Promise<{ ok: true } | { error: string }> {
  assertCan(auth, "medical.write");
  const blocked = gkvGuard(auth.organization, "verordnungen");
  if (blocked) return blocked;
  const org = auth.organization.id;
  const today = berlinDateIso();
  const result = await withOrg(org, async (tx) => {
    const [vo] = await tx.select().from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.id), eq(prescriptions.patientId, input.patientId))).for("update");
    if (!vo) return { error: "Verordnung nicht gefunden." };
    if (!treatmentStartAllowed(vo)) return { error: "Einen früheren Behandlungsbeginn gibt es nur bei Verordnungen, die in einem anderen Programm begonnen wurden." };
    if (!treatmentStartEditable(vo)) return { error: "Der Behandlungsbeginn lässt sich in diesem Stand nicht mehr ändern – bei „abrechnungsreif“ zuerst zurücknehmen." };
    if (input.startedOn) {
      const problem = treatmentStartProblem(input.startedOn, vo, (await usageFor(tx, org, [vo.id])).get(vo.id)?.[0] ?? null, today);
      if (problem) return { error: problem };
    }
    await tx.update(prescriptions).set({ importData: withTreatmentStart(vo.importData, { on: input.startedOn }) }).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, vo.id)));
    return { before: treatmentStart(vo.importData) };
  });
  if ("error" in result) return { error: result.error ?? "Fehler" };
  await audit({ organizationId: org, userId: auth.user.id, action: "prescription.treatment_start", entity: "prescription", entityId: input.id, meta: { startedOn: input.startedOn, inPodoHero: input.startedOn === null, before: result.before } });
  return { ok: true };
}

export const COPAYMENT_METHODS = { cash: "bar", card: "Karte", transfer: "Überweisung", other: "sonstig" } as const;
export const COPAYMENT_LEGACY_BLOCKED = "„Zuzahlung erhalten“ wird jetzt als Zuzahlungsquittung erfasst (mit Kassenbuchung) – bitte „Zuzahlung quittieren“ verwenden.";
export type CopaymentMethod = keyof typeof COPAYMENT_METHODS;

/**
 * Altvermerk „Zuzahlung erhalten“ (vor Paket B: nur Datum/Betrag/Zahlungsart an der Verordnung, nie in der Kasse
 * gebucht). Seit Paket B wird die Zuzahlung als Zuzahlungsquittung erfasst (src/server/copayments.ts) – neue
 * Altvermerke sind nicht mehr möglich (`paid: true` → Fehler). Ein Altvermerk gilt als erhalten; entfernt werden darf er
 * nur als „Vermerk war falsch – nichts erhalten“ mit Pflichtbegründung (Review R2-5) – nie, um früher erhaltene Beträge
 * nachträglich zu quittieren (keine nachträgliche Kassenbuchung). Recht: Rechnungen schreiben + medizinisch lesen (R2-11).
 */
export async function setCopaymentPaid(
  auth: AuthContext,
  input: { id: string; patientId: string; paid: boolean; amountCents?: number | null; method?: CopaymentMethod | null; reason?: string | null },
): Promise<{ error: string } | { warning?: string }> {
  assertCan(auth, "invoices.write", "medical.read");
  const blocked = gkvGuard(auth.organization, "copayment");
  if (blocked) return blocked;
  if (input.paid) return { error: COPAYMENT_LEGACY_BLOCKED };
  const reason = (input.reason ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  if (reason.length < NOTE_MIN) return { error: "Begründung fehlt: bitte angeben, warum der Vermerk falsch war (mind. 5 Zeichen)." };
  const org = auth.organization.id;
  const done = await withOrg(org, async (tx) => {
    const [vo] = await tx
      .select({ paidAt: prescriptions.copaymentPaidAt, cents: prescriptions.copaymentPaidCents, method: prescriptions.copaymentPaidMethod })
      .from(prescriptions)
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.id), eq(prescriptions.patientId, input.patientId)))
      .for("update");
    if (!vo) return null;
    // kein Altvermerk → nichts zu entfernen, kein Audit (Review R3-7)
    if (!vo.paidAt) return "none" as const;
    await tx
      .update(prescriptions)
      .set({ copaymentPaidAt: null, copaymentPaidCents: null, copaymentPaidMethod: null })
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.id)));
    return vo;
  });
  if (!done) return { error: "Verordnung nicht gefunden." };
  if (done === "none") return { error: "Für diese Verordnung ist kein Vermerk vorhanden – nichts zu entfernen." };
  // bisherigen Altvermerk nachvollziehbar halten (Betrag/Zahlungsart/Datum stehen danach nur noch im Protokoll)
  await audit({ organizationId: org, userId: auth.user.id, action: "prescription.copayment", entity: "prescription", entityId: input.id, meta: { paid: false, wrongEntry: true, reason, legacy: { at: done.paidAt!.toISOString(), cents: done.cents, method: done.method } } });
  return {};
}

// ───────────────────────── Abrechnungslauf ─────────────────────────

export async function listBillingBatches(auth: AuthContext) {
  assertCan(auth, "invoices.write");
  const org = auth.organization.id;
  return withOrg(org, (tx) => tx.select().from(billingBatches).where(eq(billingBatches.organizationId, org)).orderBy(desc(billingBatches.createdAt)).limit(50));
}

/** Erstellt einen Abrechnungslauf aus abrechnungsreifen Verordnungen und markiert sie als abgerechnet. */
export async function createBillingBatch(auth: AuthContext, ids: string[], opts: { partner: string; note?: string | null; /** als zusätzliche Leistung bestätigte private Belege („Verordnung:Beleg“) */ privateAck?: string[] }): Promise<{ id: string; count: number } | { error: string; confirm?: PrivateDocument[] }> {
  assertCan(auth, "invoices.write", "medical.read");
  const blocked = gkvGuard(auth.organization, "gkvBilling");
  if (blocked) return blocked;
  const org = auth.organization.id;
  if (!ids.length) return { error: "Bitte mindestens eine Verordnung auswählen." };
  const result = await withOrg(org, async (tx) => {
    await lockInvoiceRecords(tx, org);
    // Sperrt die Verordnungen; podo_delete_patient sperrt Person, dann Verordnungen (Migration 0067). Läuft beides
    // gleichzeitig für dieselbe Person, wartet eines auf das andere; ein seltener Deadlock (40P01) bricht eine der beiden
    // Transaktionen ab – kein Datenschaden, Aktion wiederholen. Lauf und Verordnungen werden beim Commit gegen die Summen
    // geprüft (CONSTRAINT TRIGGER, 0067) – app.org_id muss dabei die eigene Praxis bleiben (withOrg).
    const rows = await tx
      .select()
      .from(prescriptions)
      .where(and(eq(prescriptions.organizationId, org), inArray(prescriptions.id, ids), eq(prescriptions.status, "billing_ready")))
      .for("update");
    if (rows.length !== ids.length) return { error: "Einige Verordnungen sind nicht (mehr) abrechnungsreif. Bitte Seite neu laden." };
    // ohne vollständigen Preis-Snapshot keine korrekten Heilmittelkosten/Zuzahlung (Altbestand vor dem Snapshot,
    // fehlender Preis) → nicht übergeben; „Abrechnungsreif zurücknehmen“ und neu setzen erzeugt den Snapshot (Review-Runde 2)
    const incomplete = rows.filter((r) => !(r.priceSnapshot as PriceSnapshot | null)?.complete);
    if (incomplete.length) return { error: `${incomplete.length === 1 ? "Eine Verordnung hat" : `${incomplete.length} Verordnungen haben`} keinen vollständigen Preis-Snapshot – bitte „Abrechnungsreif zurücknehmen“ und erneut auf „Abrechnungsreif“ setzen (Preise prüfen).` };
    // Kennzeichen Verordnungsart nicht bestätigt (Bestand vor Paket C) → erst bestätigen, nie raten
    const noKind = rows.filter((r) => !r.prescriptionKind);
    if (noKind.length) return { error: `${noKind.length === 1 ? "Eine Verordnung hat" : `${noKind.length} Verordnungen haben`} kein bestätigtes Kennzeichen Verordnungsart (03/04) – bitte in der Akte unter „Abrechnungsangaben“ wählen.` };
    // vorzeitig beendet und Leistungen je Tag nicht bestätigt (Bestand vor der Rückfrage) → erst bestätigen
    const usage = await usageFor(tx, org, rows.map((r) => r.id));
    const open = rows.filter((r) => distributionOpen(r, usage.get(r.id) ?? []));
    if (open.length) return { error: `${open.length === 1 ? "Eine vorzeitig beendete Verordnung hat" : `${open.length} vorzeitig beendete Verordnungen haben`} noch keine bestätigten Leistungen je Behandlungstag – bitte „Abrechnungsreif zurücknehmen“ und erneut auf „Abrechnungsreif“ setzen.` };
    // Kennzeichen erst nach „abrechnungsreif“ auf 03 geändert oder Bestand vor der Rückfrage → Höchstmenge bestätigen lassen
    const above = rows.filter((r) => {
      const over = unitsAboveMax(r, (usage.get(r.id) ?? []).length);
      return over && (r.priceSnapshot as PriceSnapshot).confirmedUnitsMax !== over.units;
    });
    if (above.length) return { error: `${above.length === 1 ? "Bei einer Verordnung" : `Bei ${above.length} Verordnungen`} sind mehr Einheiten erbracht als die Höchstmenge (Verordnungsart 03) – bitte „Abrechnungsreif zurücknehmen“, erneut auf „Abrechnungsreif“ setzen und dort bestätigen.` };
    // private Belege, die seit „abrechnungsreif“ dazugekommen sind (dort bestätigte stehen im Snapshot)
    const known = new Set(rows.flatMap((r) => ((r.priceSnapshot as PriceSnapshot).confirmedPrivateDocuments ?? []).map((id) => privateAckKey(r.id, id))));
    const newDocs = (await privateDocumentsFor(tx, org, rows.map((r) => r.id))).filter((x) => !known.has(x.key));
    if (newDocs.length && !auth.can("invoices.read")) return { error: PRIVATE_DOCUMENTS_NEUTRAL };
    const ask = newDocs.filter((x) => !opts.privateAck?.includes(x.key));
    if (ask.length) return { error: privateDocumentsQuestion(ask), confirm: ask };
    const total = rows.reduce((s, r) => s + (r.copaymentCents ?? 0), 0);
    // Heilmittelkosten aus den Preis-Snapshots (fehlt einer → Summe unvollständig, Spalte bleibt trotzdem die Summe der vorhandenen)
    const remedyTotal = rows.reduce((s, r) => s + (r.remedyCostCents ?? 0), 0);
    const [batch] = await tx
      .insert(billingBatches)
      .values({ organizationId: org, createdBy: auth.user.id, partner: opts.partner, status: "draft", prescriptionCount: rows.length, totalCents: total, copaymentTotalCents: total, remedyTotalCents: remedyTotal, note: opts.note ?? null })
      .returning({ id: billingBatches.id });
    const now = new Date();
    await tx.update(prescriptions).set({ status: "billed", billedAt: now, billingBatchId: batch.id }).where(and(eq(prescriptions.organizationId, org), inArray(prescriptions.id, ids)));
    // erneut abgerechnete Korrekturen (GKV Paket C) als „erneut abgerechnet in diesem Lauf“ abschließen
    const rebilled = await resolveCorrectionsRebilled(tx, org, auth.user.id, ids, batch.id);
    return { id: batch.id, count: rows.length, rebilled, confirmedPrivate: rows.flatMap((r) => {
      const documents = newDocs.filter((x) => x.prescriptionId === r.id).map((x) => x.number ?? x.id);
      return documents.length ? [{ prescriptionId: r.id, documents }] : [];
    }) };
  });
  if ("error" in result) return { error: result.error ?? "Fehler", ...("confirm" in result && result.confirm ? { confirm: result.confirm } : {}) };
  await audit({ organizationId: org, userId: auth.user.id, action: "billing_batch.create", entity: "billing_batch", entityId: result.id, meta: { count: result.count, partner: opts.partner, ...(result.rebilled ? { rebilledCorrections: result.rebilled } : {}), ...(result.confirmedPrivate.length ? { confirmedPrivateDocuments: result.confirmedPrivate } : {}) } });
  for (const c of result.confirmedPrivate) await audit({ organizationId: org, userId: auth.user.id, action: "prescription.private_documents_confirmed", entity: "prescription", entityId: c.prescriptionId, meta: { batchId: result.id, documents: c.documents } });
  return { id: result.id, count: result.count };
}

/** Spalte „Korrektur“: Bezug der Verordnung zu Korrekturvermerken aus Sicht dieses Laufs */
function correctionNote(list: { originalBatchId: string | null; resolvedBatchId: string | null; resolution: string | null; createdAt: Date }[] | undefined, batchId: string): string {
  if (!list?.length) return "";
  const parts: string[] = [];
  for (const c of list) {
    if (c.originalBatchId === batchId) parts.push(c.resolution === "rebilled" ? "in späterem Lauf neu abgerechnet" : c.resolution === "no_rebill" ? "Korrektur ohne Neuabrechnung" : "Korrektur offen");
    else if (c.resolvedBatchId === batchId) parts.push(`Neuabrechnung nach Korrektur vom ${berlinDateIso(c.createdAt)}`);
  }
  return parts.join(" | ");
}

/** Tag der Zuzahlung für den Export: letzte gültige Zuzahlungsquittung, sonst Altvermerk (copayment_paid_at) */
export function copaymentPaidOn(receipts: CopaymentReceiptRow[] | undefined, legacy: Date | null): string {
  const valid = (receipts ?? []).filter((r) => r.status !== "cancelled" && r.issuedAt).map((r) => r.issuedAt!);
  if (valid.length) return valid.sort().at(-1)!;
  return legacy ? berlinDateIso(legacy) : "";
}

export const GKV_BATCH_HEADER = [
  "Lauf-ID",
  "Verordnung-ID",
  "Versichertennummer",
  "Krankenkasse",
  "Nachname",
  "Vorname",
  "Geburtsdatum",
  "Arzt",
  "LANR",
  "BSNR",
  "Ausstellungsdatum",
  "Diagnosegruppe",
  "ICD-10",
  "Heilmittel",
  "Hausbesuch",
  "Dringlich",
  "Verordnete Einheiten",
  "Erbrachte Einheiten",
  "Positionen (Nr:Bezeichnung:Einheiten)",
  "Behandlungstage",
  "Zuzahlung EUR",
  "Zuzahlungsbefreit",
  "Zuzahlung erhalten am",
  "Therapiebericht angefordert",
  "Abbruch-/Unterbrechungsvermerk",
  "Regelwerk",
  "IK Praxis",
  "Leistungserbringergruppe",
  "IK Krankenkasse",
  "Versichertenstatus",
  "ICD-10 (2)",
  "Diagnose (Klartext)",
  "Leitsymptomatik",
  "Unfallfolgen",
  "BVG",
  "Heilmittelkosten EUR",
  "Preisstand",
  "Zuzahlungsfrei angekreuzt (VO)",
  // GKV Paket C (am Ende angehängt, bestehende Spalten unverändert)
  "Verordnungsart",
  "Verordnungsbesonderheit",
  "Genehmigung Kennzeichen",
  "Genehmigung Datum",
  "Korrektur",
];

/**
 * Daten eines Abrechnungslaufs für den Export (CSV, Übergabepaket GKV Paket E): Lauf, Praxis-IK, abgerechnete
 * Verordnungen des Laufs samt Person – dazu Verordnungen, die in diesem Lauf abgerechnet und danach zur Korrektur
 * geöffnet bzw. neu abgerechnet wurden (GKV Paket C), mit dem Stand der Erstabrechnung (original_row, reproduzierbar,
 * Zeilensumme = Laufsumme). Liest nur; null = Lauf nicht gefunden.
 */
export async function loadBatchExport(tx: Tx, org: string, batchId: string) {
  const [batch] = await tx.select().from(billingBatches).where(and(eq(billingBatches.organizationId, org), eq(billingBatches.id, batchId)));
  if (!batch) return null;
  const [o] = await tx.select({ ik: organizations.ik, legsCode: organizations.legsCode }).from(organizations).where(eq(organizations.id, org));
  const corrected = await correctedFromBatch(tx, org, batchId);
  const ids = [...corrected.keys()];
  const inBatch = and(eq(prescriptions.billingBatchId, batchId), eq(prescriptions.status, "billed"));
  const rows = (
    await tx
      .select({ vo: prescriptions, p: patients })
      .from(prescriptions)
      .innerJoin(patients, eq(patients.id, prescriptions.patientId))
      // nur abgerechnete Verordnungen des Laufs (+ Korrekturen mit Stand der Erstabrechnung) – AppSec Runde 4, R1
      .where(and(eq(prescriptions.organizationId, org), ids.length ? or(inBatch, inArray(prescriptions.id, ids)) : inBatch))
      .orderBy(asc(patients.lastName), asc(prescriptions.issuedAt))
  ).map((r) => ({ ...r, vo: corrected.get(r.vo.id) ?? r.vo }));
  const corrections = await correctionsFor(tx, org, rows.map((r) => r.vo.id));
  const usage = await usageFor(tx, org, rows.map((r) => r.vo.id));
  const receipts = await copaymentReceiptsFor(tx, org, rows.map((r) => r.vo.id));
  return { batch, rows, usage, receipts, org: o, corrections };
}
export type BatchExportData = NonNullable<Awaited<ReturnType<typeof loadBatchExport>>>;

/** Lauf beim ersten Export als übergeben vermerken – nur, solange nicht übergeben (erster Übergabezeitpunkt bleibt) */
export async function markBatchExported(tx: Tx, org: string, batchId: string) {
  // ein gleichzeitiger zweiter Export wartet auf die Zeilensperre und ändert danach nichts (statt am Guard
  // „Übergabezeitpunkt unveränderlich“ zu scheitern)
  await tx
    .update(billingBatches)
    .set({ exportedAt: new Date(), status: "exported" })
    .where(and(eq(billingBatches.organizationId, org), eq(billingBatches.id, batchId), isNull(billingBatches.exportedAt)));
}

const euroCsv = (c: number | null) => ((c ?? 0) / 100).toFixed(2).replace(".", ",");

/** Spalte „Korrektur“ einer Verordnung aus Sicht des Laufs */
export const batchCorrectionNote = (data: BatchExportData, prescriptionId: string) => correctionNote(data.corrections.get(prescriptionId), data.batch.id);

/** Eine CSV-Zeile (Spalten GKV_BATCH_HEADER) – ohne Formel-Entschärfung (macht der Aufrufer bzw. writeCsv) */
export function batchCsvLine(data: BatchExportData, { vo, p }: BatchExportData["rows"][number]): unknown[] {
  const dates = data.usage.get(vo.id) ?? [];
  return [
    data.batch.id,
    vo.id,
    // Versichertennummer der Verordnung (Stand der Abrechnung bzw. original_row), nicht der heutige Stand der Person
    vo.insuranceNumber || p.insuranceNumber || "",
    p.insurerName ?? "",
    p.lastName,
    p.firstName ?? "",
    p.birthDate ?? "",
    vo.doctorName ?? "",
    vo.doctorLanr ?? "",
    vo.doctorBsnr ?? "",
    vo.issuedAt,
    vo.diagnosisGroup,
    vo.icd10 ?? "",
    vo.remedy ?? "",
    vo.homeVisit ? "ja" : "nein",
    vo.urgent ? "ja" : "nein",
    vo.units,
    dates.length,
    vo.positions.map((x) => `${x.position ?? ""}:${x.label}:${x.units}`).join(" | "),
    dates.join(" | "),
    euroCsv(vo.copaymentCents),
    // tatsächliche Befreiung je Behandlungstag aus dem Preis-Snapshot (Bescheinigung/minderjährig, PR #111 B1);
    // das Kreuz auf der VO steht in der Spalte „Zuzahlungsfrei angekreuzt (VO)“
    exemptionSummary(vo.priceSnapshot as PriceSnapshot | null),
    // Zuzahlungsquittung(en) seit Paket B (letzte gültige), sonst Altvermerk
    copaymentPaidOn(data.receipts.get(vo.id), vo.copaymentPaidAt),
    vo.therapyReportRequested ? "ja" : "nein",
    vo.interruptionNote ?? "",
    vo.rulesVersion ?? "",
    data.org?.ik ?? "",
    data.org?.legsCode ?? "",
    vo.insurerIk ?? p.insurerIk ?? "",
    vo.insuredStatus ?? p.insuredStatus ?? "",
    vo.icd10Second ?? "",
    vo.diagnosisText ?? "",
    vo.leitsymptomatik === "x" ? (vo.leitsymptomatikText ?? "") : (vo.leitsymptomatik ?? ""),
    vo.accident ? "ja" : "nein",
    vo.bvg ? "ja" : "nein",
    vo.remedyCostCents === null ? "" : euroCsv(vo.remedyCostCents),
    [...new Set(((vo.priceSnapshot as { lines?: { tableVersion: string | null }[] } | null)?.lines ?? []).map((l) => l.tableVersion).filter(Boolean))].join(" | "),
    vo.copaymentExempt ? "ja" : "nein",
    vo.prescriptionKind ?? "",
    vo.prescriptionSpecial ? `${vo.prescriptionSpecial} ${PRESCRIPTION_SPECIALS[vo.prescriptionSpecial as PrescriptionSpecial] ?? ""}`.trim() : "",
    vo.approvalRef ?? "",
    vo.approvalDate ?? "",
    correctionNote(data.corrections.get(vo.id), data.batch.id),
  ];
}

/**
 * NUR FÜR TESTS (Altweg vor GKV Paket E, von der App nicht mehr aufgerufen): CSV-Zeilen eines Abrechnungslaufs mit dem
 * aktuellen Stand, ohne Archiv. Vermerkt – wie der frühere CSV-Export – die Übergabe; damit stellen Tests „vor Paket E
 * übergebene“ Läufe nach. Die Übergabe an das Abrechnungszentrum läuft ausschließlich über das archivierte Übergabepaket
 * (src/server/gkv-handover.ts) – keine Übergabe ohne Archiv.
 * @internal
 */
export async function billingBatchExport(auth: AuthContext, batchId: string) {
  // enthält Diagnosen (ICD-10) → zusätzlich medizinisches Leserecht
  assertCan(auth, "invoices.write", "medical.read");
  const org = auth.organization.id;
  const data = await withOrg(org, async (tx) => {
    const d = await loadBatchExport(tx, org, batchId);
    if (d && !d.batch.exportedAt) await markBatchExported(tx, org, batchId);
    return d;
  });
  if (!data) return null;
  const lines: unknown[][] = [GKV_BATCH_HEADER, ...data.rows.map((r) => batchCsvLine(data, r))];
  await audit({ organizationId: org, userId: auth.user.id, action: "billing_batch.export", entity: "billing_batch", entityId: batchId, meta: { count: data.rows.length } });
  // Formel-Injection verhindern (Namen, Arzt, Freitexte stammen aus Eingaben)
  return { batch: data.batch, lines: neutralizeCsvRows(lines) };
}
