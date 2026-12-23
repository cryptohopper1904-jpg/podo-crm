import { checkBatchUsable } from "@/server/hygiene";
import "server-only";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { withOrg, type Tx } from "@/db";
import { appointments, organizations, patients, prescriptions, treatmentRecords, type FootPoint } from "@/db/schema";
import { audit } from "@/lib/audit";
import type { AuthContext } from "@/lib/auth/session";
import type { Role } from "@/lib/auth/permissions";
import { chainHash, treatmentContent } from "@/lib/records";
import { assertCan } from "./authz";
import { gkvGuard } from "@/lib/features";
import {
  FREQUENCY_NOTE_MIN,
  INTERRUPTION_WEEKS,
  acceptsUnit,
  anlage3Findings,
  evaluatePrescription,
  frequencyDeviation,
  frequencyDeviationText,
  hasAnlage3Fields,
  statusAfterUnit,
  type FrequencyDeviation,
  type PrescriptionStatus,
} from "@/lib/rules/prescription";
import { berlinDateIso } from "@/lib/format";
import { appointmentLinkable, resolveTreatedAt } from "@/lib/treatment-date";
import { SignatureError, auditSignature, cleanupSignatureFiles, insertSignature, type PendingSignatureFiles, type PreparedSignature } from "./signatures";

/**
 * Gemeinsame Logik zum Anlegen eines Behandlungseintrags (Hash-Kette je Patient, append-only).
 * Genutzt von der Einzel-Doku (/kunden/[id]/doku) und der Listen-Doku im Pflegeheim-Modus.
 */

export type RecordCtx = { org: string; userId: string; role: Role };

export type NewTreatment = {
  patientId: string;
  /**
   * Termin, zu dem die Doku gehört. Verknüpft (und auf „erledigt“ gesetzt) wird er nur, wenn er zur Person gehört,
   * weder abgesagt noch „nicht erschienen“ ist, nicht an einem künftigen Tag liegt und am Behandlungstag stattfand –
   * sonst entsteht die Doku ohne Terminbezug (Logik-Review L-9).
   */
  appointmentId?: string | null;
  prescriptionId?: string | null;
  /**
   * Behandlungstag (Berliner Datum JJJJ-MM-TT). Standard: Tag des verknüpften Termins, sonst heute. Nie in der Zukunft,
   * rückwirkend höchstens BACKDATE_MAX_DAYS Tage (src/lib/treatment-date.ts). Die Erfassungszeit steht in created_at.
   */
  treatedOn?: string | null;
  findings: string | null;
  servicesText: string | null;
  material?: string | null;
  sterileBatchCode?: string | null;
  reaction?: string | null;
  recommendation?: string | null;
  footPoints?: FootPoint[];
  structured?: Record<string, unknown>;
  missingPhotoReason?: string | null;
  aiAssisted?: boolean;
  /** Begründung, wenn die Behandlung von der verordneten Frequenz abweicht (Pflicht, s. prescriptionGate) */
  frequencyDeviationNote?: string | null;
};

/**
 * Fachlicher Fehler – wird geworfen, damit die umgebende Transaktion zurückgerollt wird. `deviationText`: Die Behandlung
 * weicht von der Frequenz ab und die Begründung fehlt – das Formular zeigt dann das Begründungsfeld (PR #111 C5), auch
 * wenn es beim Laden der Seite noch keine Abweichung gab (z. B. Besuchstag über Mitternacht, parallele Doku).
 */
export class RecordInputError extends Error {
  constructor(
    message: string,
    readonly deviationText: string | null = null,
  ) {
    super(message);
  }
}

/** Serialisiert die Hash-Kette eines Patienten (parallele Einträge dürfen nicht verzweigen). */
export async function lockPatientChain(tx: Tx, patientId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"rec:" + patientId}))`);
}

/** Prüft Patient, Termin und Verordnung. Gibt eine Fehlermeldung zurück oder null. Vorher lockPatientChain aufrufen. */
export async function checkTreatmentRefs(tx: Tx, ctx: RecordCtx, input: Pick<NewTreatment, "patientId" | "appointmentId" | "prescriptionId">): Promise<string | null> {
  const { org } = ctx;
  const [p] = await tx.select({ id: patients.id }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, input.patientId)));
  if (!p) return "Patient nicht gefunden.";
  if (input.appointmentId) {
    const [a] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.organizationId, org), eq(appointments.id, input.appointmentId), eq(appointments.patientId, input.patientId)));
    if (!a) return "Der Termin gehört nicht zu diesem Patienten.";
  }
  if (input.prescriptionId) {
    const [vo] = await tx
      .select({ status: prescriptions.status, units: prescriptions.units })
      .from(prescriptions)
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.prescriptionId), eq(prescriptions.patientId, input.patientId)));
    if (!vo) return "Die Verordnung gehört nicht zu diesem Patienten.";
    const used = await unitsUsed(tx, org, input.prescriptionId);
    if (!acceptsUnit(vo.status, used, vo.units)) return "Auf diese Verordnung kann keine weitere Einheit gebucht werden (abgeschlossen oder alle Einheiten erbracht).";
  }
  return null;
}

/**
 * Prüfungen vor dem Buchen einer Einheit auf eine Verordnung am Tag `date` (Berliner Datum):
 *  - Frist überschritten (Beginnfrist HeilM-RL § 15 / Vertrag § 6 Abs. 4, Unterbrechung Vertrag § 7 Abs. 7) → Fehler
 *  - Pflichtangaben, ohne die die Behandlung nicht beginnen darf (Anlage 3 Ziff. 3/Buchst. a, n) → Fehler
 *    (nur Verordnungen nach aktuellem Regelwerk)
 *  - Abweichung von der Frequenz über ± 2 Werktage (Vertrag § 7 Abs. 6, HeilM-RL § 16 Abs. 3) → Begründung Pflicht
 */
export async function prescriptionGate(
  tx: Tx,
  org: string,
  input: { prescriptionId: string; date: string; frequencyDeviationNote?: string | null },
): Promise<{ error: string; deviationText?: string } | { deviation: FrequencyDeviation | null }> {
  const [vo] = await tx.select().from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.prescriptionId)));
  if (!vo) return { error: "Verordnung nicht gefunden." };
  const recs = await tx
    .select({ treatedAt: treatmentRecords.treatedAt })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.prescriptionId, input.prescriptionId)));
  if (input.date < vo.issuedAt) {
    return { error: `Das Behandlungsdatum liegt vor dem Ausstellungsdatum der Verordnung (${vo.issuedAt.split("-").reverse().join(".")}).` };
  }
  // Stand am Behandlungstag: Beim Nachtragen einer früheren Behandlung zählen spätere, schon dokumentierte Behandlungen
  // nicht als „letzte Behandlung“ (Unterbrechung, Frequenz). Die Einheitenzahl prüft checkTreatmentRefs über alle Einträge.
  const dates = recs.map((r) => berlinDateIso(r.treatedAt)).filter((d) => d <= input.date).sort();
  const ev = evaluatePrescription({
    issuedAt: vo.issuedAt,
    urgent: vo.urgent,
    units: vo.units,
    status: vo.status,
    frequency: vo.frequencyPerWeek,
    treatmentDates: dates,
    today: input.date,
    startBy: vo.startBy,
    reopenedOn: vo.reopenedAt,
    rulesVersion: vo.rulesVersion,
    importedOn: vo.createdAt ? berlinDateIso(vo.createdAt) : null,
  });
  if (ev.expiry === "start_missed") return { error: `Frist überschritten: Die Behandlung hätte bis ${ev.startBy.split("-").reverse().join(".")} beginnen müssen – die Verordnung ist ungültig.` };
  if (ev.expiry === "interrupted") {
    // Bezugspunkt aus der Bewertung (letzte Behandlung, Wiederaufnahme oder Übernahme) – Runde 3, H-6
    const since = ev.interruptionSince ? `${ev.interruptionSince.label} (${ev.interruptionSince.date.split("-").reverse().join(".")})` : "der letzten Behandlung";
    return { error: `Frist überschritten: Seit ${since} sind mehr als ${INTERRUPTION_WEEKS} Wochen vergangen – die Verordnung ist ungültig.` };
  }
  if (hasAnlage3Fields(vo.rulesVersion)) {
    const [o] = await tx.select({ ik: organizations.ik }).from(organizations).where(eq(organizations.id, org));
    const start = anlage3Findings({ ...vo, icd10Second: vo.icd10Second, frequency: vo.frequencyPerWeek, practiceIk: o?.ik ?? null }).find((f) => f.level === "start");
    if (start) return { error: `Behandlung auf diese Verordnung noch nicht möglich: ${start.message}` };
  }
  const deviation = frequencyDeviation({ group: vo.diagnosisGroup, frequency: vo.frequencyPerWeek, lastDate: dates.at(-1), date: input.date });
  if (deviation && (input.frequencyDeviationNote ?? "").trim().length < FREQUENCY_NOTE_MIN) {
    const text = frequencyDeviationText(deviation);
    return { error: `${text} Bitte die Absprache mit der Ärztin/dem Arzt im Feld „Begründung der Frequenzabweichung“ eintragen.`, deviationText: text };
  }
  return { deviation };
}

export async function unitsUsed(tx: Tx, org: string, prescriptionId: string): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.prescriptionId, prescriptionId)));
  return Number(r?.n ?? 0);
}

/**
 * Legt den Eintrag an (innerhalb einer withOrg-Transaktion). Wirft RecordInputError bei ungültigen Bezügen.
 * Zählt bei gesetzter Verordnung eine Einheit (Status open → active → completed).
 */
export async function insertTreatmentRecord(tx: Tx, ctx: RecordCtx, input: NewTreatment): Promise<{ id: string }> {
  const { org, userId, role } = ctx;
  await lockPatientChain(tx, input.patientId);
  const refError = await checkTreatmentRefs(tx, ctx, input);
  if (refError) throw new RecordInputError(refError);
  // Gesperrte oder abgelaufene Sterilgut-Chargen dürfen nicht dokumentiert werden.
  // Unbekannte Chargen bleiben erlaubt (Praxen ohne Hygiene-Modul / Fremdetiketten).
  if (input.sterileBatchCode) {
    const batch = await checkBatchUsable(tx, org, input.sterileBatchCode);
    if (!batch.ok && (batch.reason === "rejected" || batch.reason === "expired")) {
      throw new RecordInputError(
        batch.reason === "rejected"
          ? "Diese Sterilgut-Charge ist gesperrt und darf nicht verwendet werden."
          : "Diese Sterilgut-Charge ist abgelaufen.",
      );
    }
  }

  // Termin nur verknüpfen, wenn er dafür taugt (L-9); gehört er nicht zur Person, hat checkTreatmentRefs schon abgewiesen
  const now = new Date();
  let appointment: { id: string; startsAt: Date } | null = null;
  if (input.appointmentId) {
    const [a] = await tx
      .select({ id: appointments.id, status: appointments.status, startsAt: appointments.startsAt })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, input.appointmentId), eq(appointments.patientId, input.patientId)))
      .for("update");
    if (a && appointmentLinkable(a, now)) appointment = a;
  }
  // Behandlungstag: Eingabe, sonst Tag des Termins, sonst heute (L-1) – nicht der Zeitpunkt des Speicherns
  const resolved = resolveTreatedAt({ treatedOn: input.treatedOn, appointmentStartsAt: appointment?.startsAt, now });
  if ("error" in resolved) throw new RecordInputError(resolved.error);
  const treatedAt = resolved.treatedAt;
  // fand die Behandlung an einem anderen Tag statt als der Termin, gehört sie nicht zu ihm
  if (appointment && berlinDateIso(appointment.startsAt) !== resolved.date) appointment = null;
  const appointmentId = appointment?.id ?? null;
  let structured = input.structured ?? {};
  if (input.prescriptionId) {
    const gate = await prescriptionGate(tx, org, { prescriptionId: input.prescriptionId, date: resolved.date, frequencyDeviationNote: input.frequencyDeviationNote });
    if ("error" in gate) throw new RecordInputError(gate.error, gate.deviationText ?? null);
    // Abweichung + Begründung gehen in die Hash-Kette ein (structured) – Dokumentation „auf der Verordnung“ (Anlage 3 Buchst. i a)
    if (gate.deviation) structured = { ...structured, frequencyDeviation: { ...gate.deviation, note: input.frequencyDeviationNote!.trim().slice(0, 500) } };
  }
  const [prev] = await tx
    .select({ hash: treatmentRecords.hash })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.patientId, input.patientId)))
    .orderBy(desc(treatmentRecords.createdAt))
    .limit(1);
  const values = {
    findings: input.findings,
    servicesText: input.servicesText,
    material: input.material ?? null,
    sterileBatchCode: input.sterileBatchCode ?? null,
    reaction: input.reaction ?? null,
    recommendation: input.recommendation ?? null,
    footPoints: input.footPoints ?? [],
    structured,
    appointmentId,
    missingPhotoReason: input.missingPhotoReason ?? null,
    aiAssisted: input.aiAssisted ?? false,
    countersignRequired: role === "trainee",
  };
  const content = treatmentContent({
    patientId: input.patientId,
    authorId: userId,
    treatedAt: treatedAt.toISOString(),
    ...values,
    prescriptionId: input.prescriptionId ?? null,
  });
  const hash = chainHash(prev?.hash ?? null, content);
  const [rec] = await tx
    .insert(treatmentRecords)
    .values({
      organizationId: org,
      patientId: input.patientId,
      authorId: userId,
      treatedAt,
      prescriptionId: input.prescriptionId ?? null,
      ...values,
      prevHash: prev?.hash ?? null,
      hash,
    })
    .returning({ id: treatmentRecords.id });

  if (appointmentId) {
    await tx
      .update(appointments)
      .set({ status: "done", updatedAt: new Date() })
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, appointmentId), eq(appointments.patientId, input.patientId)));
  }
  if (input.prescriptionId) {
    const [vo] = await tx
      .select({ status: prescriptions.status, units: prescriptions.units })
      .from(prescriptions)
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.prescriptionId)));
    const used = await unitsUsed(tx, org, input.prescriptionId);
    const next = statusAfterUnit(vo.status as PrescriptionStatus, used, vo.units);
    if (next !== vo.status) {
      await tx.update(prescriptions).set({ status: next }).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.prescriptionId)));
    }
  }
  return rec;
}

/** Komfortfunktion: eigener Mandanten-Kontext + Audit. Gibt Fehlertext statt Exception zurück. */
export async function createTreatmentRecord(
  auth: AuthContext,
  input: NewTreatment,
  auditMeta: Record<string, unknown> = {},
  /** Unterschrift der versicherten Person (Leistungsnachweis) – nur bei Behandlung auf Verordnung gespeichert */
  signature: PreparedSignature | null = null,
): Promise<{ id: string } | { error: string; deviationText?: string | null }> {
  assertCan(auth, "medical.write");
  if (input.prescriptionId) {
    const blocked = gkvGuard(auth.organization, "verordnungen");
    if (blocked) return blocked;
  }
  const org = auth.organization.id;
  const pending: PendingSignatureFiles = [];
  const ctx = { org, userId: auth.user.id, role: auth.role };
  let saved: { rec: { id: string }; sig: { id: string; prescriptionId: string } | null };
  try {
    saved = await withOrg(org, async (tx) => {
      const rec = await insertTreatmentRecord(tx, ctx, input);
      const sig = signature && input.prescriptionId ? await insertSignature(tx, ctx, { recordId: rec.id, patientId: input.patientId }, signature, pending) : null;
      return { rec, sig };
    });
  } catch (e) {
    // nur nach einem Rollback aufräumen – nach dem Commit gehört die Datei zur (append-only) Zeile (Review R3-1)
    await cleanupSignatureFiles(pending);
    if (e instanceof RecordInputError) return { error: e.message, deviationText: e.deviationText };
    if (e instanceof SignatureError) return { error: e.message };
    throw e;
  }
  const { rec, sig } = saved;
  await audit({ organizationId: org, userId: auth.user.id, action: "record.create", entity: "treatment_record", entityId: rec.id, meta: { patientId: input.patientId, prescriptionId: input.prescriptionId ?? null, ...auditMeta } });
  if (sig && signature) await auditSignature(org, auth.user.id, sig, rec.id, signature.kind, signature.signerRole, false);
  return rec;
}
