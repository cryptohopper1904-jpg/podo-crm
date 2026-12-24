import { checkBatchUsable } from "@/server/hygiene";
import "server-only";
import { and, asc, count, desc, eq, gte, inArray, lt, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { withOrg, type Tx } from "@/db";
import { appointments, organizations, patients, prescriptions, treatmentRecords, type FootPoint } from "@/db/schema";
import { recordOnPrescription } from "@/server/record-prescription-sql";
import { audit } from "@/lib/audit";
import type { AuthContext } from "@/lib/auth/session";
import type { Role } from "@/lib/auth/permissions";
import { chainHash, treatmentContent } from "@/lib/records";
import { assertCan } from "./authz";
import { recordPrescriptionId } from "./record-prescription-sql";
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
import { statusForDay } from "@/lib/rules/prescription-bookable";
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinDateIso, berlinToUtc, dateDe, timeDe } from "@/lib/format";
import { appointmentLinkable, backdatedInfo, earliestTreatmentDay, resolveTreatedAt } from "@/lib/treatment-date";
import { startedElsewhereOn } from "@/lib/rules/treatment-start";
import { runningAgainAmounts } from "./copayments";
import { invoicedAppointmentIdsInTx } from "./appointment-invoiced";
import { SignatureError, auditSignature, cleanupSignatureFiles, insertSignature, type PendingSignatureFiles, type PreparedSignature } from "./signatures";

/**
 * Gemeinsame Logik zum Anlegen eines Behandlungseintrags (Hash-Kette je Patient, append-only).
 * Genutzt von der Einzel-Doku (/kunden/[id]/doku) und der Listen-Doku im Pflegeheim-Modus.
 */

export type RecordCtx = { org: string; userId: string; role: Role };

export type NewTreatment = {
  /** vom Formular vergebene Kennung (savedAttempt); fehlt sie, vergibt die Datenbank eine */
  id?: string;
  patientId: string;
  /**
   * Termin, zu dem die Doku gehört. Verknüpft (und auf „erledigt“ gesetzt) wird er, wenn er zur Person gehört, weder
   * abgesagt noch „nicht erschienen“ ist und nicht an einem künftigen Tag liegt (Logik-Review L-9) – auch wenn der
   * Behandlungstag abweicht: Ohne den Bezug wären Termin und Doku einzeln abrechenbar. Lässt er sich nicht verknüpfen,
   * entsteht die Doku ohne Terminbezug (SavedTreatment.appointmentNotLinked); ist er dabei schon abgerechnet oder
   * angezahlt, wird nicht gespeichert.
   */
  appointmentId?: string | null;
  /** Im Formular ausdrücklich „ohne Termin“ gewählt: am Behandlungstag keinen Termin selbst zuordnen. Doppelabrechnung am selben Tag fragt createInvoice ab. */
  withoutAppointment?: boolean;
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

export type SavedTreatment = {
  id: string;
  /** Behandlungstag (Berliner Datum) */
  treatedOn: string;
  /** Behandlungstag ≠ Tag der Erfassung */
  backdated: boolean;
  /** angegebener Termin, der nicht verknüpft wurde (abgesagt, nicht erschienen, künftig) – sichtbar melden */
  appointmentNotLinked: { id: string; startsAt: Date } | null;
  /** Nachtrag auf eine automatisch abgelaufene Verordnung – sie läuft wieder */
  prescriptionResumed: boolean;
};

/** Angaben zum Behandlungstag für den Audit-Eintrag record.create (ohne Inhalte) */
export function recordAuditMeta(r: SavedTreatment): Record<string, unknown> {
  return {
    treatedOn: r.treatedOn,
    backdated: r.backdated,
    ...(r.appointmentNotLinked ? { appointmentNotLinked: r.appointmentNotLinked.id } : {}),
    ...(r.prescriptionResumed ? { prescriptionResumed: true } : {}),
  };
}

/** Termine der Person im Zeitraum (Berliner Tage, inklusive), die sich verknüpfen lassen und noch keine Doku haben */
async function linkableAppointments(tx: Tx, org: string, patientId: string, fromDay: string, toDay: string, now: Date, lock = false) {
  const q = tx
    .select({ id: appointments.id, status: appointments.status, startsAt: appointments.startsAt })
    .from(appointments)
    .where(
      and(
        eq(appointments.organizationId, org),
        eq(appointments.patientId, patientId),
        inArray(appointments.status, ["planned", "confirmed", "done"]),
        gte(appointments.startsAt, berlinToUtc(fromDay, "00:00")),
        lt(appointments.startsAt, berlinToUtc(addDaysIso(toDay, 1), "00:00")),
        notExists(tx.select({ one: sql`1` }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.appointmentId, appointments.id)))),
      ),
    )
    .orderBy(asc(appointments.startsAt));
  return (lock ? await q.for("update") : await q).filter((a) => appointmentLinkable(a, now));
}

export type OpenAppointment = { id: string; day: string; time: string; invoiced: boolean };

/** Für das Doku-Formular: noch nicht dokumentierte Termine, zu denen sich heute eine Doku erfassen lässt (14 Tage), mit Abrechnungsstand. */
export async function undocumentedAppointments(tx: Tx, org: string, patientId: string, now = new Date()): Promise<OpenAppointment[]> {
  const list = await linkableAppointments(tx, org, patientId, earliestTreatmentDay(now), berlinDateIso(now), now);
  const invoiced = await invoicedAppointmentIdsInTx(tx, org, list.map((a) => a.id), { deposits: true });
  return list.map((a) => ({ id: a.id, day: berlinDateIso(a.startsAt), time: timeDe(a.startsAt), invoiced: invoiced.has(a.id) }));
}

/** Serialisiert die Hash-Kette eines Patienten (parallele Einträge dürfen nicht verzweigen). */
export async function lockPatientChain(tx: Tx, patientId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"rec:" + patientId}))`);
}

/**
 * Letzter Eintrag der Kette = der, auf den noch kein anderer zeigt. Nicht der mit der jüngsten Erfassungszeit: Eine
 * früher begonnene, aber später gespeicherte Transaktion trug bisher eine ältere Zeit als ihr Vorgänger – der nächste
 * Eintrag hängte sich dann an den falschen und scheiterte dauerhaft am eindeutigen Index treatment_records_chain.
 * Vorher lockPatientChain aufrufen.
 */
async function chainTip(tx: Tx, org: string, patientId: string): Promise<{ id: string; hash: string } | null> {
  const next = alias(treatmentRecords, "next_record");
  const [tip] = await tx
    .select({ id: treatmentRecords.id, hash: treatmentRecords.hash })
    .from(treatmentRecords)
    .where(
      and(
        eq(treatmentRecords.organizationId, org),
        eq(treatmentRecords.patientId, patientId),
        notExists(tx.select({ one: sql`1` }).from(next).where(and(eq(next.organizationId, org), eq(next.patientId, patientId), eq(next.prevHash, treatmentRecords.hash)))),
      ),
    )
    .orderBy(desc(treatmentRecords.createdAt))
    .limit(1);
  return tip ?? null;
}

/**
 * Prüft Patient, Termin und Verordnung. Gibt eine Fehlermeldung zurück oder null. Vorher lockPatientChain aufrufen.
 * Der Behandlungstag (Eingabe, sonst Tag des Termins, sonst heute) zählt für Nachträge auf abgelaufene Verordnungen.
 */
export async function checkTreatmentRefs(tx: Tx, ctx: RecordCtx, input: Pick<NewTreatment, "patientId" | "appointmentId" | "prescriptionId" | "treatedOn">): Promise<string | null> {
  const { org } = ctx;
  const [p] = await tx.select({ id: patients.id }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, input.patientId)));
  if (!p) return "Patient nicht gefunden.";
  const today = berlinDateIso();
  let day = input.treatedOn || today;
  if (input.appointmentId) {
    const [a] = await tx.select({ status: appointments.status, startsAt: appointments.startsAt }).from(appointments).where(and(eq(appointments.organizationId, org), eq(appointments.id, input.appointmentId), eq(appointments.patientId, input.patientId)));
    if (!a) return "Der Termin gehört nicht zu diesem Patienten.";
    if (!input.treatedOn && appointmentLinkable(a)) day = berlinDateIso(a.startsAt);
  }
  if (input.prescriptionId) {
    const [vo] = await tx
      .select({ status: prescriptions.status, units: prescriptions.units, expiredReason: prescriptions.expiredReason })
      .from(prescriptions)
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.prescriptionId), eq(prescriptions.patientId, input.patientId)));
    if (!vo) return "Die Verordnung gehört nicht zu diesem Patienten.";
    const used = await unitsUsed(tx, org, input.prescriptionId);
    if (!acceptsUnit(vo.status, used, vo.units, { date: day, today, expiredReason: vo.expiredReason })) return "Auf diese Verordnung kann keine weitere Einheit gebucht werden (abgeschlossen oder alle Einheiten erbracht).";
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
    .where(and(eq(treatmentRecords.organizationId, org), recordOnPrescription([input.prescriptionId])));
  if (input.date < vo.issuedAt) {
    return { error: `Das Behandlungsdatum liegt vor dem Ausstellungsdatum der Verordnung (${vo.issuedAt.split("-").reverse().join(".")}).` };
  }
  // Stand am Behandlungstag: Beim Nachtragen einer früheren Behandlung zählen spätere, schon dokumentierte Behandlungen
  // nicht als „letzte Behandlung“ (Unterbrechung, Frequenz). Die Einheitenzahl prüft checkTreatmentRefs über alle Einträge.
  const dates = recs.map((r) => berlinDateIso(r.treatedAt)).filter((d) => d <= input.date).sort();
  const startedOn = startedElsewhereOn(vo.importData);
  const ev = evaluatePrescription({
    issuedAt: vo.issuedAt,
    urgent: vo.urgent,
    units: vo.units,
    // automatisch abgelaufen, aber an einem früheren Tag behandelt: mit dem Stand dieses Tages bewerten
    status: statusForDay(vo.status, dates.length > 0, { date: input.date, today: berlinDateIso(), expiredReason: vo.expiredReason }),
    frequency: vo.frequencyPerWeek,
    treatmentDates: dates,
    today: input.date,
    startBy: vo.startBy,
    reopenedOn: vo.reopenedAt,
    rulesVersion: vo.rulesVersion,
    importedOn: vo.createdAt ? berlinDateIso(vo.createdAt) : null,
    startedOn: startedOn && startedOn <= input.date ? startedOn : null,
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
    .where(and(eq(treatmentRecords.organizationId, org), recordOnPrescription([prescriptionId])));
  return Number(r?.n ?? 0);
}

/** Status nach einer neu gebuchten Einheit fortschreiben (open → active → completed); true = abgelaufene Verordnung läuft weiter */
export async function countPrescriptionUnit(tx: Tx, org: string, prescriptionId: string): Promise<boolean> {
  const [vo] = await tx
    .select()
    .from(prescriptions)
    .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, prescriptionId)));
  const used = await unitsUsed(tx, org, prescriptionId);
  // „Frist überschritten“ kommt hier nur beim Nachtragen an (checkTreatmentRefs, prescriptionGate): Die Behandlung war
  // rechtzeitig, der Ablauf beruhte auf der fehlenden Erfassung → Verordnung läuft weiter
  const resumed = vo.status === "expired";
  const next = statusAfterUnit(resumed ? "active" : (vo.status as PrescriptionStatus), used, vo.units);
  if (next !== vo.status || vo.priceSnapshot) {
    // Preisstand aus „Erbrachtes abrechnen“ gilt nicht mehr, sobald eine Behandlung dazukommt
    let amounts = {};
    if (vo.priceSnapshot) {
      const [p] = await tx.select({ birthDate: patients.birthDate, copaymentExemptions: patients.copaymentExemptions }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, vo.patientId)));
      const treated = await tx.select({ at: treatmentRecords.treatedAt }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), recordOnPrescription([prescriptionId]))).orderBy(asc(treatmentRecords.treatedAt));
      amounts = runningAgainAmounts(vo, p, treated.map((t) => berlinDateIso(t.at)), next);
    }
    await tx.update(prescriptions).set({ status: next, ...(resumed ? { expiredReason: null } : {}), ...amounts }).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, prescriptionId)));
  }
  return resumed;
}

/**
 * Wiederholtes Absenden derselben Doku (Antwort des ersten Versuchs kam nicht an): liefert den schon gespeicherten Eintrag,
 * null = noch nicht gespeichert. Wurde seither etwas geändert, Fehlertext statt stillem Verwerfen – der Eintrag selbst ist
 * unveränderbar. Vorher lockPatientChain aufrufen.
 */
export async function savedAttempt(tx: Tx, ctx: RecordCtx, d: { recordId: string; patientId: string; inputHash: string; prescriptionId?: string | null }): Promise<{ existing: string } | { error: string } | null> {
  const [r] = await tx
    .select({ id: treatmentRecords.id, structured: treatmentRecords.structured, prescriptionId: recordPrescriptionId })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, ctx.org), eq(treatmentRecords.id, d.recordId), eq(treatmentRecords.patientId, d.patientId), eq(treatmentRecords.authorId, ctx.userId)));
  if (!r) return null;
  if (r.structured.inputHash === d.inputHash) return { existing: r.id };
  const link = d.prescriptionId && !r.prescriptionId ? " Die Verordnung ist noch nicht zugeordnet: Das holst du dort unter „Vergessen? Behandlung nachträglich einer Verordnung zuordnen“ nach." : "";
  return { error: `Diese Doku wurde beim ersten Versuch schon gespeichert – ohne deine späteren Änderungen. Bitte öffne den Eintrag in der Akte (neuer Tab) und trage die Änderungen dort als Nachtrag ein.${link}` };
}

/**
 * Legt den Eintrag an (innerhalb einer withOrg-Transaktion). Wirft RecordInputError bei ungültigen Bezügen.
 * Zählt bei gesetzter Verordnung eine Einheit (Status open → active → completed).
 */
export async function insertTreatmentRecord(tx: Tx, ctx: RecordCtx, input: NewTreatment): Promise<SavedTreatment> {
  const { org, userId, role } = ctx;
  await lockPatientChain(tx, input.patientId);
  const refError = await checkTreatmentRefs(tx, ctx, input);
  if (refError) throw new RecordInputError(refError);
  // Termin nur verknüpfen, wenn er dafür taugt (L-9); gehört er nicht zur Person, hat checkTreatmentRefs schon abgewiesen
  const now = new Date();
  let appointment: { id: string; startsAt: Date } | null = null;
  let requested: { id: string; startsAt: Date } | null = null;
  if (input.appointmentId) {
    const [a] = await tx
      .select({ id: appointments.id, status: appointments.status, startsAt: appointments.startsAt })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, input.appointmentId), eq(appointments.patientId, input.patientId)))
      .for("update");
    if (a) requested = { id: a.id, startsAt: a.startsAt };
    if (a && appointmentLinkable(a, now)) appointment = a;
  }
  // Behandlungstag: Eingabe, sonst Tag des Termins, sonst heute (L-1) – nicht der Zeitpunkt des Speicherns
  const resolved = resolveTreatedAt({ treatedOn: input.treatedOn, appointmentStartsAt: appointment?.startsAt, now });
  if ("error" in resolved) throw new RecordInputError(resolved.error);
  let treatedAt = resolved.treatedAt;
  const appointmentNotLinked = requested && !appointment ? requested : null;
  // Doppelabrechnung verhindern: Belege werden über Doku- oder Termin-ID gefunden (assertNotInvoiced, unbilledItems).
  // Ginge der Bezug zu einem abgerechneten oder angezahlten Termin (z. B. nachträglich abgesagt) verloren, ließe sich
  // die Doku noch einmal abrechnen.
  if (appointmentNotLinked && (await invoicedAppointmentIdsInTx(tx, org, [appointmentNotLinked.id], { deposits: true })).size) {
    const day = dateDe(appointmentNotLinked.startsAt);
    throw new RecordInputError(
      `Der Termin vom ${day} ist bereits abgerechnet oder angezahlt – er lässt sich aber nicht mit der Doku verknüpfen (abgesagt, nicht erschienen oder in der Zukunft). Bitte zuerst den Termin berichtigen oder den Beleg stornieren. Gehört die Behandlung nicht zu diesem Termin, dokumentiere sie über die Akte ohne diesen Termin.`,
    );
  }
  // Keine Terminangabe: gibt es am Behandlungstag einen abgerechneten Termin ohne Doku, gehört die Behandlung zu ihm –
  // außer im Formular wurde ausdrücklich „ohne Termin“ gewählt (dann fragt createInvoice vor dem zweiten Beleg nach)
  if (!appointment && !input.withoutAppointment) {
    const sameDay = await linkableAppointments(tx, org, input.patientId, resolved.date, resolved.date, now, true);
    const invoiced = await invoicedAppointmentIdsInTx(tx, org, sameDay.map((a) => a.id), { deposits: true });
    const match = sameDay.find((a) => invoiced.has(a.id));
    if (match) {
      appointment = { id: match.id, startsAt: match.startsAt };
      if (resolved.date !== berlinDateIso(now)) treatedAt = match.startsAt;
    }
  }
  const appointmentId = appointment?.id ?? null;
  // Verordnung sperren und erneut prüfen: Ein gleichzeitiger Statuswechsel („abrechnungsreif“, Korrektur) darf weder
  // übersehen noch überschrieben werden. Reihenfolge wie beim Bearbeiten eines Termins: erst Termin, dann Verordnung.
  if (input.prescriptionId) {
    await tx.select({ id: prescriptions.id }).from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, input.prescriptionId))).for("update");
    const changed = await checkTreatmentRefs(tx, ctx, input);
    if (changed) throw new RecordInputError(changed);
  }
  // Gesperrte oder am Behandlungstag abgelaufene Sterilgut-Chargen dürfen nicht dokumentiert werden.
  // Unbekannte Chargen bleiben erlaubt (Praxen ohne Hygiene-Modul / Fremdetiketten).
  if (input.sterileBatchCode) {
    const batch = await checkBatchUsable(tx, org, input.sterileBatchCode, resolved.date);
    if (!batch.ok && (batch.reason === "rejected" || batch.reason === "expired")) {
      throw new RecordInputError(
        batch.reason === "rejected"
          ? "Diese Sterilgut-Charge ist gesperrt und darf nicht verwendet werden."
          : `Diese Sterilgut-Charge ist abgelaufen${resolved.date === berlinDateIso(now) ? "" : ` (Behandlungstag ${dateDe(resolved.treatedAt)})`}.`,
      );
    }
  }
  let structured = input.structured ?? {};
  // Nachtrag in der Akte erkennbar machen; ohne Abweichung bleibt der Inhalt wie bisher (gleiche Hashes)
  const backdated = backdatedInfo(resolved.date, now);
  if (backdated) structured = { ...structured, backdated };
  if (input.prescriptionId) {
    const gate = await prescriptionGate(tx, org, { prescriptionId: input.prescriptionId, date: resolved.date, frequencyDeviationNote: input.frequencyDeviationNote });
    if ("error" in gate) throw new RecordInputError(gate.error, gate.deviationText ?? null);
    // Abweichung + Begründung gehen in die Hash-Kette ein (structured) – Dokumentation „auf der Verordnung“ (Anlage 3 Buchst. i a)
    if (gate.deviation) structured = { ...structured, frequencyDeviation: { ...gate.deviation, note: input.frequencyDeviationNote!.trim().slice(0, 500) } };
  }
  const prev = await chainTip(tx, org, input.patientId);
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
      ...(input.id ? { id: input.id } : {}),
      organizationId: org,
      patientId: input.patientId,
      authorId: userId,
      treatedAt,
      prescriptionId: input.prescriptionId ?? null,
      ...values,
      prevHash: prev?.hash ?? null,
      hash,
      // Zeitpunkt des Speicherns unter der Sperre (nicht now() = Beginn der Transaktion) und immer nach dem Vorgänger:
      // nach created_at gelesen steht die Kette in ihrer echten Reihenfolge. created_at ist nicht Teil des Hashes.
      createdAt: prev
        ? sql`greatest(clock_timestamp(), (select r.created_at + interval '1 microsecond' from treatment_records r where r.organization_id = ${org} and r.id = ${prev.id}))`
        : sql`clock_timestamp()`,
    })
    .returning({ id: treatmentRecords.id });

  if (appointmentId) {
    await tx
      .update(appointments)
      .set({ status: "done", updatedAt: new Date() })
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, appointmentId), eq(appointments.patientId, input.patientId)));
  }
  let prescriptionResumed = false;
  if (input.prescriptionId) {
    prescriptionResumed = await countPrescriptionUnit(tx, org, input.prescriptionId);
  }
  return { id: rec.id, treatedOn: resolved.date, backdated: !!backdated, appointmentNotLinked, prescriptionResumed };
}

/** Komfortfunktion: eigener Mandanten-Kontext + Audit. Gibt Fehlertext statt Exception zurück. */
export async function createTreatmentRecord(
  auth: AuthContext,
  input: NewTreatment,
  auditMeta: Record<string, unknown> = {},
  /** Unterschrift der versicherten Person (Leistungsnachweis) – nur bei Behandlung auf Verordnung gespeichert */
  signature: PreparedSignature | null = null,
): Promise<SavedTreatment | { error: string; deviationText?: string | null }> {
  assertCan(auth, "medical.write");
  if (input.prescriptionId) {
    const blocked = gkvGuard(auth.organization, "verordnungen");
    if (blocked) return blocked;
  }
  const org = auth.organization.id;
  const pending: PendingSignatureFiles = [];
  const ctx = { org, userId: auth.user.id, role: auth.role };
  let saved: { rec: SavedTreatment; sig: { id: string; prescriptionId: string } | null };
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
  await audit({ organizationId: org, userId: auth.user.id, action: "record.create", entity: "treatment_record", entityId: rec.id, meta: { patientId: input.patientId, prescriptionId: input.prescriptionId ?? null, ...recordAuditMeta(rec), ...auditMeta } });
  if (sig && signature) await auditSignature(org, auth.user.id, sig, rec.id, signature.kind, signature.signerRole, false);
  return rec;
}
