import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { auditLog, invoiceLines, invoices, patients, payments, prescriptions, treatmentRecords } from "@/db/schema";
import { recordOnPrescription } from "@/server/record-prescription-sql";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { EURO_INPUT_MAX_CENTS } from "@/lib/euro-input";
import { gkvGuard } from "@/lib/features";
import { berlinDateIso, dateDe } from "@/lib/format";
import { computeTotals } from "@/lib/invoice-math";
import { nextNumber } from "@/lib/numbering";
import { PRAXISKASSE_BON_RE } from "@/lib/kasse/model";
import { COPAYMENT_RECEIPT_METHODS, copaymentBreakdown, copaymentExpectedNote, copaymentLegalNote, copaymentReceiptLines, legacyCopayment, legacyCopaymentNote, type CopaymentBreakdown } from "@/lib/rules/copayment";
import { COPAYMENT_FLAT_CHANGE_DATE, copaymentFlatChangeNote, copaymentFlatCents } from "@/lib/rules/copayment-flat";
import { COPAYMENT_FREE_UNDER_AGE, THERAPY_REPORT_HPNR, addDaysIso, ageOn, autoExpired, copaymentPaidHint, exemptOn, priceSnapshot, type PriceSnapshot } from "@/lib/rules/prescription";
import { confirmedDistribution, distributionQuestion } from "@/lib/rules/position-days";
import { TREATMENT_START_UNCLEAR, isImportedPrescription, possibleStartDays, startedElsewhereOn, treatmentStart, treatmentStartEditable, treatmentStartProblem, treatmentStartUnclear, withTreatmentStart } from "@/lib/rules/treatment-start";
import { positionInfo } from "@/lib/rules/podologie-verguetung";
import { withArchiveCleanup } from "./document-archive";
import { alreadyBooked, earlierRequest, formRequest, requestAudit, requestIdField } from "./form-request";
import { InvoiceError, addPayments, applyPayments, archiveIssued, cancelInvoice, issuedSnapshot, loadOrg, reportInvoiceArchivePending } from "./invoices";

/**
 * Zuzahlungsquittung (GKV Paket B, Teil 1 – Abschnitt B2): „Zuzahlung erhalten“ erzeugt einen echten Beleg (Belegart „copayment“,
 * Nummernkreis ZZ) mit Zahlung über den bestehenden Weg (applyPayments): PodoHero-Kasse → TSE-Signatur, Z-Bon und
 * DSFinV-K; eigene Praxiskasse → Vermerk mit Bon-Nr. (payments.register = 'external'). Keine zweite Kasse.
 * Erstattung (z. B. Überzahlung): Quittung stornieren → Stornobeleg mit negativer Zahlung, danach ggf. neu quittieren.
 * Die bisherigen Felder prescriptions.copayment_paid_* sind Altvermerke (nur Anzeige, kein Beleg in PodoHero, keine
 * nachträgliche Kassenbuchung); ihr Betrag gilt als erhalten und wird angerechnet – ein Rest kann quittiert werden
 * (Review R3-3). „bereits quittiert“ meint nur Beträge mit ZZ-Beleg; der Altvermerk wird gesondert ausgewiesen.
 */

/** Plausibilitätsgrenze bei frei eingegebenem Betrag (Preis unbekannt): darüber nur mit ausdrücklicher Bestätigung */
export const MANUAL_COPAYMENT_PLAUSIBLE_CENTS = 20_000;

const euro = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} €`;
const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

export const copaymentReceiptInput = z.object({
  prescriptionId: z.string().uuid(),
  patientId: z.string().uuid(),
  /** null = offene Zuzahlung laut Berechnung */
  amountCents: z.number().int().min(1, "Betrag ungültig.").max(EURO_INPUT_MAX_CENTS, "Betrag ist zu groß.").nullable(),
  method: z.enum(COPAYMENT_RECEIPT_METHODS, { message: "Bitte die Zahlungsart wählen." }),
  /** übernommene, schon abgerechnete Verordnung ohne Preisstand: Tag der ersten Behandlung (an der Verordnung gesperrt) */
  startedOn: z.preprocess(emptyToNull, z.string().max(10).nullable().optional()),
  /** Betrag über der offenen Zuzahlung ausdrücklich bestätigt (Review R2-14) */
  confirmOverpay: z.boolean().optional(),
  registerReceiptNo: z.preprocess(
    emptyToNull,
    z.string().trim().max(40, "Bon-Nr. der Praxiskasse: höchstens 40 Zeichen.").regex(PRAXISKASSE_BON_RE, "Bon-Nr. der Praxiskasse: nur Buchstaben, Ziffern, „-“ und „/“.").nullable().optional(),
  ),
  /** Kennung des geöffneten Formulars: erneutes Absenden quittiert nur einmal (form-request.ts) */
  requestId: requestIdField,
});
export type CopaymentReceiptInput = z.infer<typeof copaymentReceiptInput>;

export type CopaymentReceiptRow = {
  invoiceId: string;
  number: string | null;
  issuedAt: string | null;
  totalCents: number;
  status: string;
  methods: string[];
  /** Zahlung(en) der eigenen Praxiskasse (Vermerk) */
  external: boolean;
  /** Stornobeleg (Erstattung): Nummer und ob die Erstattung gebucht ist */
  refund: { invoiceId: string; number: string | null; refunded: boolean } | null;
};

/** Behandlungstage einer Verordnung (Berliner Datum, aufsteigend) */
async function treatmentDates(tx: Tx, org: string, prescriptionId: string): Promise<string[]> {
  const rows = await tx
    .select({ treatedAt: treatmentRecords.treatedAt })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), recordOnPrescription([prescriptionId])))
    .orderBy(asc(treatmentRecords.treatedAt));
  return rows.map((r) => berlinDateIso(r.treatedAt));
}

/** Angaben zum Behandlungsbeginn (übernommene Verordnungen, src/lib/rules/treatment-start.ts) */
type CopaymentStart = { rulesVersion?: string | null; issuedAt?: string | null; importData?: unknown; externalRef?: string | null };

/**
 * Preisstand einer nicht (mehr) abrechnungsreifen Verordnung, bei der seither der Behandlungsbeginn geändert wurde: gilt
 * nicht mehr, neu gerechnet wird bis zum nächsten „abrechnungsreif“. Bei abgerechneten bleibt er immer stehen.
 */
function snapshotStale(vo: CopaymentStart & { status?: string }, stored: PriceSnapshot): boolean {
  if (!vo.status || vo.status === "billing_ready" || vo.status === "billed") return false;
  const first = stored.lines.map((l) => l.date).sort()[0];
  const start = startedElsewhereOn(vo.importData);
  return (start && first && start < first ? start : null) !== (stored.firstTreatmentOn ?? null);
}

/** Zustände ohne weitere Behandlungen: die Zuzahlung richtet sich nur noch nach dem Erbrachten */
const FINISHED: readonly string[] = ["completed", "expired", "cancelled", "correction_needed"];

/**
 * Vorzeitig beendet und nicht eindeutig, welche Leistungen an welchem Tag erbracht wurden: Bis zur Bestätigung vor
 * „abrechnungsreif“ (position-days.ts) steht die Zuzahlung nicht fest.
 */
export function distributionOpen(vo: Pick<typeof prescriptions.$inferSelect, "positions" | "priceSnapshot"> & CopaymentStart & { status?: string; units?: number }, dates: string[]): boolean {
  // storniert: keine Kassenabrechnung, also ohnehin keine Zuzahlung
  if (!dates.length || vo.units === undefined || dates.length >= vo.units || vo.status === "billed" || vo.status === "cancelled") return false;
  if (vo.status !== "billing_ready" && !FINISHED.includes(vo.status ?? "")) return false;
  const stored = vo.priceSnapshot as PriceSnapshot | null;
  // Korrektur: bis zur Neuabrechnung gilt der Preisstand der Erstabrechnung
  if (vo.status === "correction_needed" && stored?.complete) return false;
  return !confirmedDistribution(stored, dates) && !!distributionQuestion({ positions: vo.positions, dates, endedEarly: true, startedOn: startedElsewhereOn(vo.importData) });
}
export const DISTRIBUTION_OPEN = "Die Zuzahlung steht fest, sobald bestätigt ist, welche Leistungen an welchem Tag erbracht wurden (an der Verordnung mit „Abrechnungsreif“ bzw. „Erbrachtes abrechnen“).";

/** Ohne Behandlung beendet? Behandlungen im bisherigen Programm zählen; ist dort der Beginn unbekannt, erst nachfragen. */
function untreatedEnd(vo: CopaymentStart & { status?: string }, dates: string[]): "cancelled" | "expired" | null {
  if (dates.length || startedElsewhereOn(vo.importData)) return null;
  if (vo.status === "cancelled") return "cancelled";
  return vo.status === "expired" && (treatmentStart(vo.importData) || !isImportedPrescription(vo)) ? "expired" : null;
}

/**
 * Erwartete Zuzahlung: Preis-Snapshot der Verordnung (bei Abrechnungsreife), sonst Schätzung wie beim Anlegen – erbrachte
 * Behandlungstage plus gedachte Folgetage ab heute für die noch offenen Einheiten (Zuzahlung wird oft vorab für die ganze
 * Verordnung kassiert).
 */
export function expectedCopayment(
  vo: Pick<typeof prescriptions.$inferSelect, "positions" | "priceSnapshot" | "insurerIk"> & CopaymentStart & { status?: string; units?: number },
  patient: { birthDate: string | null; copaymentExemptions: typeof patients.$inferSelect.copaymentExemptions },
  dates: string[],
  today = berlinDateIso(),
): { snapshot: PriceSnapshot; breakdown: CopaymentBreakdown; estimated: boolean; flatNominalCents: number; firstDayAssumed: boolean; /** übernommene Verordnung ohne Angabe zum Beginn: Pauschale nur vorläufig */ startUnclear: boolean; /** gespeicherter Preisstand gilt nach geändertem Beginn nicht mehr */ snapshotStale: boolean } {
  const stored = vo.priceSnapshot as PriceSnapshot | null;
  // Pauschale je Verordnung (ungedeckelt) nach dem ersten Behandlungstag: 10 €, ab 01.01.2027 15 € (copayment-flat.ts)
  const flatNominal = (days: string[]) => copaymentFlatCents(days.length ? days.reduce((a, d) => (d < a ? d : a)) : today);
  const stale = !!stored?.complete && snapshotStale(vo, stored);
  if (stored?.complete && !stale) {
    // erster Behandlungstag = frühester Tag im Snapshot; der Therapiebericht (78530) liegt nie davor
    return { snapshot: stored, breakdown: copaymentBreakdown(stored), estimated: false, flatNominalCents: flatNominal([...stored.lines.map((l) => l.date), ...(stored.firstTreatmentOn ? [stored.firstTreatmentOn] : [])]), firstDayAssumed: false, startUnclear: false, snapshotStale: false };
  }
  // beendet (abgeschlossen, abgelaufen, storniert, Korrektur) oder schon einmal abrechnungsreif: es kommen keine
  // Behandlungen mehr dazu, nur die erbrachten zählen
  const finished = dates.length > 0 && (FINISHED.includes(vo.status ?? "") || (stale && vo.status !== "open" && vo.status !== "active"));
  const maxUnits = Math.max(0, ...vo.positions.map((p) => p.units));
  const future: string[] = [];
  const days = new Set(dates);
  for (let i = 0; !finished && days.size + future.length < maxUnits && i < 400; i++) {
    const d = addDaysIso(today, i);
    if (!days.has(d)) future.push(d);
  }
  const startUnclear = treatmentStartUnclear(vo, dates, today);
  const startedOn = startedElsewhereOn(vo.importData);
  const snapshot = priceSnapshot({ positions: vo.positions, treatmentDates: [...dates, ...future], birthDate: patient.birthDate, exemptions: patient.copaymentExemptions, computedOn: today, insurerIk: vo.insurerIk, startedOn, ...(finished ? { endedEarly: dates.length < (vo.units ?? maxUnits), therapyReportDate: stored?.lines.find((l) => l.position === THERAPY_REPORT_HPNR)?.date ?? null, distribution: confirmedDistribution(stored, dates) } : {}) });
  // noch keine Behandlung erfasst: die Schätzung nimmt „Beginn heute“ an (`firstDayAssumed`)
  return { snapshot, breakdown: copaymentBreakdown(snapshot), estimated: true, flatNominalCents: flatNominal([...dates, ...future, ...(startedOn ? [startedOn] : [])]), firstDayAssumed: dates.length === 0 && !startedOn, startUnclear, snapshotStale: stale };
}

/**
 * Verordnung läuft wieder (Wiederaufnahme, Storno zurückgenommen, Behandlung nachgetragen): Der Preisstand aus einem früheren
 * „abrechnungsreif“ enthält nur das damals Erbrachte und gilt nicht mehr; die Zuzahlung wird neu geschätzt.
 */
export function runningAgainAmounts(vo: Parameters<typeof expectedCopayment>[0], patient: Parameters<typeof expectedCopayment>[1], dates: string[], status: string) {
  const { snapshot } = expectedCopayment({ ...vo, priceSnapshot: null, status }, patient, dates);
  return { priceSnapshot: null, remedyCostCents: null, copaymentCents: snapshot.copaymentCents };
}

/** Altvermerk (vor Paket B) als bereits erhaltener Betrag – reine Funktion in @/lib/rules/copayment */
export { legacyCopayment };

export type CopaymentDue = {
  /** Preis bzw. Positionsnummer fehlt → keine Berechnung, Betrag wird frei eingegeben */
  manual: boolean;
  /** erwartete Zuzahlung (null bei manual) */
  expectedCents: number | null;
  /** noch offen nach Quittungen und Altvermerk (null bei manual; 0 auch bei manual, wenn ein voller Altvermerk vorliegt) */
  openCents: number | null;
  /**
   * zu viel erhalten: quittiert (+ Altvermerk) über der erwarteten Zuzahlung, z. B. wenn nach der Quittung eine frühere
   * Behandlung nachgetragen wird und damit die niedrigere Pauschale gilt. 0 ohne Preis, ohne gültige Quittung und solange
   * keine Behandlung erfasst ist (dann ist die Erwartung nur eine Annahme).
   */
  overpaidCents: number;
  /** Schätzung (noch kein vollständiger Preis-Snapshot) */
  estimated: boolean;
  /**
   * Hinweis zum Jahreswechsel 2026/2027: Behandlung noch nicht begonnen und der späteste Beginn liegt im neuen Jahr →
   * die Schätzung rechnet mit 10 € je Verordnung, bei Beginn ab 01.01.2027 sind es 15 € (sonst null)
   */
  flatChangeNote: string | null;
  /** noch keine Behandlung erfasst: der Betrag ist geschätzt und kann sich mit der ersten Behandlung ändern */
  beforeTreatment: boolean;
  /** übernommene Verordnung, Behandlungsbeginn unbekannt → Betrag nur vorläufig, Quittung und Abrechnung fragen nach */
  startUnclear: boolean;
  /** Beginn unbekannt und an der (abgerechneten) Verordnung nicht mehr eintragbar → beim Quittieren angeben */
  startAtReceipt: boolean;
  /** Verordnung ohne Behandlung storniert bzw. verfallen: keine Zuzahlung fällig, quittierte Beträge sind zu erstatten */
  untreatedEnd: "cancelled" | "expired" | null;
  /** nach Behandlungen storniert: nicht mit der Kasse abgerechnet, also keine Zuzahlung – alles Quittierte ist zu erstatten */
  cancelledTreated: boolean;
  /** verfallen, aber eine frühere Behandlung lässt sich noch nachtragen (nicht bei von Hand verfallenen) */
  backdatable: boolean;
  /**
   * abgerechnete Übernahme, nach heutigem Stand nichts offen: So viel käme höchstens dazu, wenn die erste Behandlung an einem
   * anderen Tag war (ab 01.01.2027: 15 statt 10 €; vor bzw. nach einer Befreiung: Pauschale fällig). Nur ein Hinweis, kein
   * offener Betrag. `startedOn`: beim Quittieren angegebener Beginn (null = unbekannt); `exemption`: hängt an einer Befreiung.
   */
  restIfLater: { cents: number; startedOn: string | null; exemption: boolean } | null;
  /** abgerechnete Übernahme: beim Quittieren angegebener (ggf. berichtigter) Behandlungsbeginn */
  startedOn: string | null;
  /** Preisstand nach geändertem Behandlungsbeginn veraltet (nicht mehr anzeigen) */
  snapshotStale: boolean;
  /** vorzeitig beendet, Leistungen je Tag noch nicht bestätigt → Betrag vorläufig, nichts offen oder überzahlt */
  distributionOpen: boolean;
};

/** Offene Zuzahlung für die Anzeige – dieselbe Berechnung wie beim Quittieren (Review R3-2) */
export function copaymentDue(
  vo: Pick<typeof prescriptions.$inferSelect, "positions" | "priceSnapshot" | "insurerIk" | "copaymentPaidAt" | "copaymentPaidCents" | "copaymentCents"> & CopaymentStart & { startBy?: string | null; status?: string; units?: number; expiredReason?: string | null },
  patient: { birthDate: string | null; copaymentExemptions: typeof patients.$inferSelect.copaymentExemptions },
  dates: string[],
  receipts: CopaymentReceiptRow[] | undefined,
  today = berlinDateIso(),
  /** beim Quittieren protokollierter Beginn (receiptStarts) – zählt nur, wenn die Verordnung ihn nicht mehr aufnehmen kann */
  receiptStart: string | null = null,
): CopaymentDue {
  // ohne Behandlung storniert/verfallen: keine Leistung, also keine Zuzahlung – alles Quittierte ist zurückzuzahlen; ebenso
  // nach Behandlungen storniert (keine Kassenabrechnung; vorläufige Regel, docs/GKV.md Punkt 63)
  const ended = untreatedEnd(vo, dates);
  if (ended || vo.status === "cancelled") {
    return { manual: false, expectedCents: 0, openCents: 0, overpaidCents: collectedCents(receipts), estimated: false, flatChangeNote: null, beforeTreatment: false, startUnclear: false, startAtReceipt: false, untreatedEnd: ended, cancelledTreated: !ended, backdatable: ended === "expired" && autoExpired(vo.expiredReason), restIfLater: null, startedOn: null, snapshotStale: false, distributionOpen: false };
  }
  const undecided = distributionOpen(vo, dates);
  const startingOn = (on: string) => expectedCopayment({ ...vo, importData: withTreatmentStart(vo.importData, { on }) }, patient, dates, today);
  const unknown = expectedCopayment(vo, patient, dates, today);
  const legacy = legacyCopayment(vo);
  const startAtReceipt = unknown.startUnclear && !!vo.status && !treatmentStartEditable({ status: vo.status });
  const known = startAtReceipt ? receiptStart : null;
  const exp = known ? startingOn(known) : unknown;
  const start = { startAtReceipt, beforeTreatment: exp.estimated && dates.length === 0, startUnclear: exp.startUnclear, untreatedEnd: null, cancelledTreated: false, backdatable: false, restIfLater: null, startedOn: known, snapshotStale: exp.snapshotStale, distributionOpen: undecided };
  // ohne Preis: frei einzugebender Betrag – außer der Altvermerk gilt als vollständig erhalten (Paket-B-Nachzug)
  // ohne Preis (manuell) lässt sich nicht sagen, ob die Pauschale anfällt → Hinweis trotzdem zeigen
  const flatChangeNote = exp.firstDayAssumed && (!exp.snapshot.complete || exp.snapshot.flatFeeCents > 0) ? copaymentFlatChangeNote(today, vo.startBy ?? null) : null;
  if (!exp.snapshot.complete) return { manual: true, expectedCents: null, openCents: legacy?.full || vo.status === "cancelled" ? 0 : null, overpaidCents: 0, estimated: exp.estimated, flatChangeNote, ...start };
  const receipted = collectedCents(receipts);
  const paid = receipted + (legacy?.cents ?? 0);
  const diff = exp.breakdown.totalCents - paid;
  // Beginn nicht (sicher) bekannt: Beträge für jeden möglichen Beginn – es zählt der Befreiungsstand am jeweiligen Tag
  const lastStart = dates.length ? dates.reduce((a, d) => (d < a ? d : a)) : today;
  const possible = startAtReceipt ? possibleStartDays(vo.issuedAt!, lastStart, patient.copaymentExemptions, patient.birthDate).map((on) => ({ on, cents: startingOn(on).breakdown.totalCents })) : [];
  const highest = possible.reduce((m, x) => Math.max(m, x.cents), 0);
  // Reicht das Bezahlte für einen Beginn im alten Jahr (10 € bzw. befreit), gilt nichts als offen – nur ein Hinweis (restIfLater)
  const settled = startAtReceipt && !known && receipted > 0 && diff > 0 && possible.some((x) => x.on < COPAYMENT_FLAT_CHANGE_DATE && paid >= x.cents);
  // storniert: nichts mehr zu kassieren, auch wenn schon behandelt wurde
  const cancelled = vo.status === "cancelled";
  const open = cancelled || undecided || legacy?.full || settled ? 0 : Math.max(0, diff);
  // Beginn unbekannt: sicher zu viel ist nur, was über jeder möglichen Zuzahlung liegt
  const excess = !exp.startUnclear ? -diff : startAtReceipt ? paid - highest : 0;
  const overpaid = receipted > 0 && !undecided && !legacy?.full && !exp.firstDayAssumed ? Math.min(receipted, Math.max(0, excess)) : 0;
  const exemption = possible.some((x) => !!exemptOn(patient.copaymentExemptions, x.on)) && possible.some((x) => !exemptOn(patient.copaymentExemptions, x.on));
  const restIfLater = !cancelled && !undecided && open === 0 && !legacy?.full && highest > paid ? { cents: highest - paid, startedOn: known, exemption } : null;
  return { manual: false, expectedCents: exp.breakdown.totalCents, openCents: open, overpaidCents: overpaid, estimated: exp.estimated, flatChangeNote, ...start, restIfLater };
}

/** Hinweis bei zu viel erhaltener Zuzahlung (Weg: refundCopaymentReceipt, danach neu quittieren) – null, wenn nichts überzahlt ist */
export function overpaidText(due: Pick<CopaymentDue, "overpaidCents" | "expectedCents"> & { startUnclear?: boolean; untreatedEnd?: CopaymentDue["untreatedEnd"]; cancelledTreated?: boolean; backdatable?: boolean }): string | null {
  if (due.overpaidCents <= 0) return null;
  if (due.cancelledTreated) return `Verordnung storniert: ${euro(due.overpaidCents)} Zuzahlung sind vollständig zu erstatten – Quittung stornieren und den Betrag zurückzahlen, nicht neu quittieren.`;
  if (due.untreatedEnd) {
    return `Verordnung ohne Behandlung ${due.untreatedEnd === "expired" ? "verfallen" : "storniert"}: ${euro(due.overpaidCents)} Zuzahlung sind zu erstatten – Quittung stornieren und den Betrag zurückzahlen${due.backdatable ? " (außer es wird noch eine Behandlung nachgetragen)" : ""}.`;
  }
  return `Überzahlt: ${euro(due.overpaidCents)} – Quittung stornieren${(due.expectedCents ?? 0) > 0 || due.startUnclear ? ", erstatten und neu quittieren" : " und erstatten"}.`;
}

/** Überzahlungshinweis für eine Verordnung (Doku nach dem Speichern) */
export async function copaymentOverpaidHint(tx: Tx, org: string, prescriptionId: string): Promise<string | null> {
  const [row] = await tx
    .select({ vo: prescriptions, birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions })
    .from(prescriptions)
    .innerJoin(patients, eq(patients.id, prescriptions.patientId))
    .where(and(eq(prescriptions.organizationId, org), eq(patients.organizationId, org), eq(prescriptions.id, prescriptionId)));
  if (!row) return null;
  const receipts = (await copaymentReceiptsFor(tx, org, [prescriptionId])).get(prescriptionId);
  return overpaidText(copaymentDue(row.vo, row, await treatmentDates(tx, org, prescriptionId), receipts));
}

/** Zuzahlungsquittungen je Verordnung (inkl. Storno/Erstattung) – für Akte, Leistungsnachweis und Export */
export async function copaymentReceiptsFor(tx: Tx, org: string, prescriptionIds: string[]): Promise<Map<string, CopaymentReceiptRow[]>> {
  const out = new Map<string, CopaymentReceiptRow[]>();
  if (!prescriptionIds.length) return out;
  const rows = await tx
    .select({ id: invoices.id, prescriptionId: invoices.prescriptionId, number: invoices.number, issuedAt: invoices.issuedAt, totalCents: invoices.totalCents, status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.organizationId, org), inArray(invoices.prescriptionId, prescriptionIds)))
    .orderBy(asc(invoices.issuedAt), asc(invoices.number));
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const pays = await tx
    .select({ invoiceId: payments.invoiceId, method: payments.method, register: payments.register })
    .from(payments)
    .where(and(eq(payments.organizationId, org), inArray(payments.invoiceId, ids)));
  const storno = await tx
    .select({ id: invoices.id, cancels: invoices.cancelsInvoiceId, number: invoices.number, status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.organizationId, org), inArray(invoices.cancelsInvoiceId, ids)));
  for (const r of rows) {
    const p = pays.filter((x) => x.invoiceId === r.id);
    const s = storno.find((x) => x.cancels === r.id);
    const list = out.get(r.prescriptionId!) ?? [];
    list.push({
      invoiceId: r.id,
      number: r.number,
      issuedAt: r.issuedAt,
      totalCents: r.totalCents,
      status: r.status,
      methods: [...new Set(p.map((x) => x.method))],
      external: p.some((x) => x.register === "external"),
      refund: s ? { invoiceId: s.id, number: s.number, refunded: s.status === "paid" } : null,
    });
    out.set(r.prescriptionId!, list);
  }
  return out;
}

/**
 * Behandlungsbeginn laut Protokoll je Verordnung: jüngste Angabe aus einer gültigen Quittung oder einer Berichtigung
 * (correctCopaymentStart). Nur für abgerechnete Übernahmen nötig, an denen der Beginn nicht mehr eintragbar ist – deshalb
 * eine eigene Abfrage.
 */
export async function receiptStarts(tx: Tx, org: string, receipts: Map<string, CopaymentReceiptRow[]>, prescriptionIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const valid = new Map(prescriptionIds.map((id) => [id, (receipts.get(id) ?? []).filter((r) => r.status !== "cancelled" && r.status !== "draft")]));
  if (!prescriptionIds.length) return out;
  const rows = await tx
    .select({ prescriptionId: auditLog.entityId, action: auditLog.action, meta: auditLog.meta })
    .from(auditLog)
    .where(and(eq(auditLog.organizationId, org), inArray(auditLog.action, ["prescription.copayment_receipt", START_CORRECTED]), inArray(auditLog.entityId, prescriptionIds)))
    // laufende Nummer statt Zeit: `at` ist der Beginn der Transaktion, geschrieben wird unter der Sperre der Verordnung
    .orderBy(desc(auditLog.id));
  for (const r of rows) {
    const id = r.prescriptionId!;
    const on = r.meta?.startedOn;
    if (!out.has(id) && typeof on === "string" && (r.action === START_CORRECTED || valid.get(id)!.some((x) => x.invoiceId === r.meta!.invoiceId))) out.set(id, on);
  }
  return out;
}

/** Summe der gültigen (nicht stornierten) Zuzahlungsquittungen */
export const collectedCents = (rows: CopaymentReceiptRow[] | undefined) => (rows ?? []).filter((r) => r.status !== "cancelled" && r.status !== "draft").reduce((s, r) => s + r.totalCents, 0);

/**
 * Zuzahlung quittieren. Recht „Rechnungen schreiben“ (Kassenvorgang am Tresen) – nicht mehr medical.write
 * (offener Punkt 20, Azubis). Sperrt die Verordnung (FOR UPDATE), damit zwei gleichzeitige Quittungen die
 * Heilmittelkosten nicht überschreiten.
 */
export async function createCopaymentReceipt(auth: AuthContext, raw: CopaymentReceiptInput): Promise<{ error: string } | { id: string; number: string; amountCents: number; warning: string | null }> {
  assertCan(auth, "invoices.write");
  const blocked = gkvGuard(auth.organization, "copayment");
  if (blocked) return blocked;
  const parsed = copaymentReceiptInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const input = parsed.data;
  const org = auth.organization.id;
  const today = berlinDateIso();
  const request = formRequest(input.requestId, { ...input, confirmOverpay: null });
  try {
    const { repeated, ...result } = await withArchiveCleanup(org, (pending) =>
      withOrg(org, async (tx) => {
        const earlier = await earlierRequest(tx, org, "prescription.copayment_receipt", request);
        if (earlier && !earlier.same) throw new InvoiceError(alreadyBooked(`die Zuzahlungsquittung ${earlier.meta.number} erstellt`, "Bitte die Seite neu laden und die Quittung prüfen."));
        if (earlier) return { ...(earlier.result as typeof booked), repeated: true };
        const [vo] = await tx
          .select()
          .from(prescriptions)
          .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.prescriptionId), eq(prescriptions.patientId, input.patientId)))
          .for("update");
        if (!vo) throw new InvoiceError("Verordnung nicht gefunden.");
        if (vo.status === "cancelled") throw new InvoiceError("Die Verordnung ist storniert – keine Zuzahlung.");
        if (distributionOpen(vo, await treatmentDates(tx, org, vo.id))) throw new InvoiceError(DISTRIBUTION_OPEN);
        const [p] = await tx
          .select({ birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions, archivedAt: patients.archivedAt, contactErasedAt: patients.contactErasedAt })
          .from(patients)
          .where(and(eq(patients.organizationId, org), eq(patients.id, input.patientId)));
        if (!p) throw new InvoiceError("Patient nicht gefunden.");
        if (p.archivedAt || p.contactErasedAt) throw new InvoiceError("Für archivierte Patient:innen ist keine Quittung möglich.");
        const existing = (await copaymentReceiptsFor(tx, org, [vo.id])).get(vo.id) ?? [];
        // keine doppelte Erfassung: ein Altvermerk („Zuzahlung erhalten“ vor Paket B) gilt als erhalten (Review R2-5) und
        // wird angerechnet – quittiert wird höchstens der Rest (Review R3-3); der Altbetrag selbst nie nachträglich
        const legacy = legacyCopayment(vo);
        const legacyBlocked = () => {
          const eur = vo.copaymentPaidCents !== null ? ` (${euro(vo.copaymentPaidCents)})` : "";
          return new InvoiceError(`Die Zuzahlung ist bereits als Altvermerk „erhalten“ erfasst${eur} – nichts mehr offen, keine weitere Quittung. War der Vermerk falsch (nichts erhalten), zuerst „Vermerk war falsch – nichts erhalten“ mit Begründung setzen.`);
        };
        if (legacy?.full) throw legacyBlocked();
        // Storno ohne gebuchte Erstattung: erst erstatten (am Stornobeleg), dann neu quittieren (Review R2-14)
        const unrefunded = existing.find((r) => r.status === "cancelled" && r.refund && !r.refund.refunded);
        if (unrefunded) throw new InvoiceError(`Die Erstattung zur stornierten Quittung ${unrefunded.number} ist noch nicht gebucht – bitte zuerst am Stornobeleg ${unrefunded.refund!.number} die Erstattung erfassen.`);
        const receipted = collectedCents(existing);
        const already = receipted + (legacy?.cents ?? 0);
        const dates = await treatmentDates(tx, org, vo.id);
        if (untreatedEnd(vo, dates)) throw new InvoiceError("Die Verordnung ist ohne Behandlung verfallen – keine Zuzahlung.");
        let exp = expectedCopayment(vo, p, dates, today);
        /** geprüfter und für den Betrag verwendeter Beginn – nur der kommt ins Protokoll */
        let usedStart: string | null = null;
        if (exp.startUnclear && exp.snapshot.complete && !treatmentStartEditable(vo)) {
          if (!input.startedOn) throw new InvoiceError("Bitte angeben, wann die erste Behandlung war – davon hängt ab, ob 10 € oder 15 € je Verordnung anfallen.");
          const problem = treatmentStartProblem(input.startedOn, vo, dates[0] ?? null, today);
          if (problem) throw new InvoiceError(problem);
          exp = expectedCopayment({ ...vo, importData: withTreatmentStart(vo.importData, { on: input.startedOn }) }, p, dates, today);
          usedStart = input.startedOn;
        }
        // ohne Preis/Positionsnummer lässt sich die Zuzahlung nicht berechnen → frei eingegebener Betrag (Review R2-4)
        const manual = !exp.snapshot.complete;
        // Höhe der Pauschale hängt am unbekannten Beginn im bisherigen Programm → nachfragen statt annehmen
        if (exp.startUnclear && !manual) throw new InvoiceError(TREATMENT_START_UNCLEAR);
        let amount: number;
        let open = 0;
        if (manual) {
          if (input.amountCents === null) throw new InvoiceError("Die Zuzahlung lässt sich nicht berechnen (Preis bzw. Positionsnummer fehlt) – bitte den erhaltenen Betrag angeben.");
          // Befreiung und Alter wie im berechneten Zweig – Stichtag heute (Review R3-4)
          if (exemptOn(p.copaymentExemptions, today)) throw new InvoiceError("Keine Zuzahlung: Die Person ist laut Befreiungsbescheinigung heute befreit.");
          const age = ageOn(p.birthDate, today);
          if (age !== null && age < COPAYMENT_FREE_UNDER_AGE) throw new InvoiceError("Keine Zuzahlung: Die Person ist unter 18 Jahre alt.");
          amount = input.amountCents;
          if (already + amount > EURO_INPUT_MAX_CENTS) throw new InvoiceError("Betrag ist zu groß.");
          if (already + amount > MANUAL_COPAYMENT_PLAUSIBLE_CENTS && !input.confirmOverpay) {
            throw new InvoiceError(
              `Die Zuzahlung zu dieser Verordnung läge damit insgesamt bei ${euro(already + amount)} – mehr als ${euro(MANUAL_COPAYMENT_PLAUSIBLE_CENTS)}, das ist ungewöhnlich hoch. Bitte den Betrag prüfen und ausdrücklich bestätigen (Häkchen) oder korrigieren.`,
            );
          }
        } else {
          if (exp.breakdown.totalCents <= 0) throw new InvoiceError("Laut Berechnung ist keine Zuzahlung fällig (befreit, unter 18 oder ohne zuzahlungspflichtige Position).");
          open = exp.breakdown.totalCents - already;
          if (legacy && open <= 0) {
            // Rest schon per Zuzahlungsquittung erhalten: beide Beträge nennen, nicht nur den Altvermerk (Paket-B-Nachzug)
            if (receipted > 0) throw new InvoiceError(`Die Zuzahlung ist vollständig erhalten – nichts mehr offen (quittiert ${euro(receipted)}, Altvermerk ${euro(legacy.cents)}), keine weitere Quittung.`);
            throw legacyBlocked();
          }
          amount = input.amountCents ?? open;
          if (amount <= 0 || (open <= 0 && input.amountCents === null)) throw new InvoiceError("Die Zuzahlung ist bereits vollständig quittiert.");
          if (amount > Math.max(0, open) && !input.confirmOverpay) {
            throw new InvoiceError(`Der Betrag liegt über der offenen Zuzahlung (${euro(Math.max(0, open))}) – Überzahlung bitte ausdrücklich bestätigen (Häkchen) oder den Betrag korrigieren.`);
          }
          // Obergrenze: Heilmittelkosten der Verordnung (Snapshot bzw. Schätzung)
          const limit = exp.snapshot.remedyCents > 0 ? exp.snapshot.remedyCents : EURO_INPUT_MAX_CENTS;
          if (already + amount > limit) throw new InvoiceError(`Betrag ist höher als die Heilmittelkosten der Verordnung (${euro(limit)}) – bitte prüfen.`);
        }

        const o = await loadOrg(tx, org);
        const label = `Zuzahlung zur Verordnung vom ${dateDe(vo.issuedAt)}${vo.doctorName ? ` (${vo.doctorName})` : ""}`;
        const lines = manual
          ? [{ description: "Zuzahlung laut Verordnung", cents: amount }]
          : copaymentReceiptLines(already ? null : exp.breakdown, amount, { prescriptionLabel: `Verordnung vom ${dateDe(vo.issuedAt)}`, positionLabel: (code) => positionInfo(code)?.label ?? null });
        const totals = computeTotals(lines.map((l) => ({ totalCents: l.cents, vatRate: 0 })));
        const expectedNote = manual ? "Betrag manuell, Berechnung nicht möglich (Preis bzw. Positionsnummer fehlt)." : copaymentExpectedNote(exp.breakdown, amount, receipted, legacy?.cents ?? 0);
        const estimateNote = !manual && exp.estimated && dates.length === 0 ? "Zuzahlung vor der ersten Behandlung geschätzt – endgültig nach den Behandlungstagen (erster Behandlungstag, Preisstand)." : null;
        const legacyNote = legacy ? legacyCopaymentNote(legacy) : null;
        const [draft] = await tx
          .insert(invoices)
          .values({
            organizationId: org,
            patientId: input.patientId,
            kind: "copayment",
            status: "draft",
            prescriptionId: vo.id,
            serviceDate: dates[0] ?? null,
            serviceDateTo: dates.length > 1 ? dates.at(-1)! : null,
            serviceDateFixed: true,
            notes: [`${label}.`, expectedNote, estimateNote, legacyNote].filter(Boolean).join("\n"),
            createdBy: auth.user.id,
          })
          .returning({ id: invoices.id });
        await tx.insert(invoiceLines).values(
          lines.map((l, i) => ({ organizationId: org, invoiceId: draft.id, description: l.description, quantity: "1", factor: "1", unitPriceCents: l.cents, vatRate: 0, totalCents: l.cents, position: i + 1 })),
        );
        const number = await nextNumber(tx, org, "copayment", Number(today.slice(0, 4)));
        await tx
          .update(invoices)
          .set({ number, status: "issued", issuedAt: today, dueAt: today, netCents: totals.netCents, vatCents: totals.vatCents, totalCents: totals.totalCents, issuedSnapshot: { ...(await issuedSnapshot(tx, org, o, input.patientId, null)), copaymentNote: copaymentLegalNote(exp.flatNominalCents) } })
          .where(and(eq(invoices.organizationId, org), eq(invoices.id, draft.id)));
        await applyPayments(
          tx,
          org,
          auth.user.id,
          { id: draft.id, number, totalCents: totals.totalCents, paidCents: 0 },
          [{ method: input.method, amountCents: totals.totalCents, voucherCode: null, externalRef: null, registerReceiptNo: input.registerReceiptNo ?? null }],
          today,
        );
        const archived = await archiveIssued(tx, org, draft.id, auth.user.id, pending);
        const expected = manual ? null : exp.breakdown.totalCents;
        const booked = { id: draft.id, number, amountCents: totals.totalCents, archived, expected, already };
        // in derselben Transaktion: Am protokollierten Behandlungsbeginn hängt die weitere Berechnung (receiptStarts) –
        // eine Quittung ohne diesen Eintrag darf es nicht geben
        await audit(
          {
            organizationId: org,
            userId: auth.user.id,
            action: "prescription.copayment_receipt",
            entity: "prescription",
            entityId: input.prescriptionId,
            meta: { invoiceId: draft.id, number, cents: totals.totalCents, method: input.method, expectedCents: expected, estimated: exp.estimated, manual, ...(usedStart ? { startedOn: usedStart } : {}), overpayConfirmed: !!input.confirmOverpay, ...requestAudit(request, booked) },
          },
          tx,
        );
        return { ...booked, repeated: false };
      }),
    );
    if (!repeated) await reportInvoiceArchivePending(org, result);
    return { id: result.id, number: result.number, amountCents: result.amountCents, warning: copaymentPaidHint(result.already + result.amountCents, result.expected) };
  } catch (e) {
    if (e instanceof InvoiceError) return { error: e.message };
    throw e;
  }
}

const START_CORRECTED = "prescription.copayment_start";

export const copaymentStartInput = z.object({ prescriptionId: z.string().uuid(), patientId: z.string().uuid(), startedOn: z.string().trim().min(1, "Bitte das Datum der ersten Behandlung eintragen.").max(10) });

/**
 * Behandlungsbeginn einer abgerechneten Übernahme angeben oder berichtigen, OHNE Quittung und ohne Storno (z. B. beim
 * Quittieren irrtümlich 2027 statt 2026 eingetragen). Nur wenn mit dem neuen Beginn nichts mehr offen ist – sonst läuft die
 * Angabe über „Zuzahlung quittieren“. Ausgestellte Quittungen bleiben unverändert; alter und neuer Wert stehen im Protokoll.
 */
export async function correctCopaymentStart(auth: AuthContext, raw: z.infer<typeof copaymentStartInput>): Promise<{ ok: true } | { error: string }> {
  assertCan(auth, "invoices.write");
  const blocked = gkvGuard(auth.organization, "copayment");
  if (blocked) return blocked;
  const parsed = copaymentStartInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const { prescriptionId, patientId, startedOn } = parsed.data;
  const org = auth.organization.id;
  const today = berlinDateIso();
  return withOrg(org, async (tx) => {
    // Sperre wie beim Quittieren: Angabe und Quittung können sich nicht überholen
    const [vo] = await tx
      .select()
      .from(prescriptions)
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, prescriptionId), eq(prescriptions.patientId, patientId)))
      .for("update");
    if (!vo) return { error: "Verordnung nicht gefunden." };
    if (vo.status === "cancelled") return { error: "Die Verordnung ist storniert – der Behandlungsbeginn lässt sich nicht mehr ändern." };
    const [p] = await tx.select({ birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
    if (!p) return { error: "Patient nicht gefunden." };
    const dates = await treatmentDates(tx, org, vo.id);
    // vorzeitig beendet und nicht bestätigt: Der Betrag steht noch nicht fest
    if (distributionOpen(vo, dates)) return { error: DISTRIBUTION_OPEN };
    const receipts = await copaymentReceiptsFor(tx, org, [vo.id]);
    const previous = (await receiptStarts(tx, org, receipts, [vo.id])).get(vo.id) ?? null;
    const due = copaymentDue(vo, p, dates, receipts.get(vo.id), today, startedOn);
    if (!due.startAtReceipt || due.manual) return { error: "Der Behandlungsbeginn lässt sich hier nur bei übernommenen, schon abgerechneten Verordnungen berichtigen." };
    const problem = treatmentStartProblem(startedOn, vo, dates[0] ?? null, today);
    if (problem) return { error: problem };
    if (previous === startedOn) return { error: "Der Behandlungsbeginn ist schon so eingetragen." };
    if ((due.openCents ?? 0) > 0) return { error: `Mit diesem Beginn wären noch ${euro(due.openCents!)} offen – bitte über „Zuzahlung quittieren“ mit diesem Datum erfassen.` };
    await audit({ organizationId: org, userId: auth.user.id, action: START_CORRECTED, entity: "prescription", entityId: vo.id, meta: { startedOn, previousStartedOn: previous } }, tx);
    return { ok: true };
  });
}

export const copaymentRefundInput = z.object({
  invoiceId: z.string().uuid(),
  patientId: z.string().uuid(),
  method: z.enum(COPAYMENT_RECEIPT_METHODS, { message: "Bitte die Zahlungsart der Erstattung wählen." }),
  registerReceiptNo: copaymentReceiptInput.shape.registerReceiptNo,
  reason: z.string().trim().min(5, "Bitte einen Grund angeben (mind. 5 Zeichen).").max(300),
  requestId: requestIdField,
});
export type CopaymentRefundInput = z.infer<typeof copaymentRefundInput>;

/**
 * Zuzahlungsquittung stornieren und den Betrag erstatten (negative Zahlung auf dem Stornobeleg, über denselben
 * Kassen-/TSE-Weg). Danach kann der richtige Betrag neu quittiert werden (Überzahlung, Tippfehler).
 */
export async function refundCopaymentReceipt(auth: AuthContext, raw: CopaymentRefundInput): Promise<{ error: string } | { creditNoteId: string; number: string; refundedCents: number; refundError: string | null }> {
  assertCan(auth, "invoices.write");
  const blocked = gkvGuard(auth.organization, "copayment");
  if (blocked) return blocked;
  const parsed = copaymentRefundInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const input = parsed.data;
  const org = auth.organization.id;
  const [inv] = await withOrg(org, (tx) =>
    tx
      .select({ kind: invoices.kind, status: invoices.status, patientId: invoices.patientId, prescriptionId: invoices.prescriptionId })
      .from(invoices)
      .where(and(eq(invoices.organizationId, org), eq(invoices.id, input.invoiceId))),
  );
  if (!inv || inv.kind !== "copayment" || inv.patientId !== input.patientId) return { error: "Zuzahlungsquittung nicht gefunden." };
  const { requestId, method, registerReceiptNo = null } = input;
  // Storno und Erstattung sind zwei Buchungen. Mit derselben Formular-Kennung holt ein zweiter Versuch eine fehlende
  // Erstattung nach; was schon gebucht ist, liefern cancelInvoice und addPayments nur zurück.
  if (inv.status === "cancelled" && !(await withOrg(org, (tx) => earlierRequest(tx, org, "invoice.cancel", formRequest(requestId, {}))))) return { error: "Die Quittung ist bereits storniert." };
  try {
    const storno = await cancelInvoice(auth, input.invoiceId, `Erstattung der Zuzahlung: ${input.reason}`, { requestId, requestContent: { method, registerReceiptNo } });
    let refundError: string | null = null;
    if (storno.refundCents > 0) {
      try {
        await addPayments(auth, storno.id, [{ method, amountCents: -storno.refundCents, voucherCode: null, externalRef: null, registerReceiptNo }], { requestId });
      } catch (e) {
        // Storno steht; die Erstattung kann am Stornobeleg nachgetragen werden
        if (!(e instanceof InvoiceError)) throw e;
        refundError = e.message;
      }
    }
    // je Formular und Ausgang nur ein Eintrag (zweiter Versuch)
    const logged = formRequest(requestId, { creditNoteId: storno.id, refundError: !!refundError });
    await withOrg(org, async (tx) => {
      if ((await earlierRequest(tx, org, "prescription.copayment_refund", logged))?.same) return;
      await audit({ organizationId: org, userId: auth.user.id, action: "prescription.copayment_refund", entity: "prescription", entityId: inv.prescriptionId ?? undefined, meta: { invoiceId: input.invoiceId, creditNoteId: storno.id, cents: storno.refundCents, method, refundError: !!refundError, ...requestAudit(logged) } }, tx);
    });
    return { creditNoteId: storno.id, number: storno.number, refundedCents: refundError ? 0 : storno.refundCents, refundError };
  } catch (e) {
    if (e instanceof InvoiceError) return { error: e.message };
    throw e;
  }
}
