import "server-only";
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { appointments, calendarFeedEvents, invoiceLines, invoices, messages, patients, treatmentRecords } from "@/db/schema";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { onlineRequestKey, onlineRequestMessageAppointmentId, ONLINE_REQUEST_SUBJECT } from "@/lib/online-request";
import { isDeceased } from "@/lib/patient-deceased";
import { billedIdsInTx } from "./appointments";
import { matchPatientByAddress } from "./messages";
import { lockBooking } from "./portal-booking";

/**
 * Person zu einem Termin bzw. einer Nachricht zuordnen – die eine Stelle für Kalender-Abo, Online-Buchung, KI-Telefon,
 * selbst angelegte Termine und den Posteingang. Immer bewusst durch die Praxis, nie automatisch über den Namen.
 * Archivierte Personen sind ausgeschlossen, verstorbene ebenso (Ausnahme: vergangene Termine, z. B. für die Abrechnung –
 * wie bei der Terminanlage). Nachrichten bleiben Verstorbenen zuordenbar (z. B. von Angehörigen), ein dazu
 * vorgemerkter künftiger Termin aber nicht.
 */

export const ASSIGN_NOT_FOUND = "Zuordnung nicht möglich (Termin oder Patient:in nicht gefunden).";
export const ASSIGN_ARCHIVED = "Diese Patient:in ist archiviert – bitte zuerst wiederherstellen.";
export const ASSIGN_DECEASED = "Patient:in ist als verstorben markiert – ein künftiger Termin kann nicht zugeordnet werden.";

export const ASSIGN_STALE = "Der Termin wurde inzwischen einer anderen Person zugeordnet – bitte die Seite neu laden und prüfen.";
export const MATCH_STALE = "Die Nachricht wurde inzwischen einer anderen Person zugeordnet – bitte die Seite neu laden und prüfen.";

export type AssignResult = { ok: true; prescriptionCleared: boolean } | { ok: false; error: string };

/** Darf diese Person zugeordnet werden? Sperrt die Zeile (paralleles Archivieren/„verstorben“ wird gesehen). */
async function patientProblem(tx: Tx, org: string, patientId: string, opts: { allowDeceased: boolean; deceasedMessage: string }): Promise<string | null> {
  const [p] = await tx
    .select({ archivedAt: patients.archivedAt, extra: patients.extra })
    .from(patients)
    .where(and(eq(patients.organizationId, org), eq(patients.id, patientId)))
    .for("update");
  if (!p) return ASSIGN_NOT_FOUND;
  if (p.archivedAt) return ASSIGN_ARCHIVED;
  if (!opts.allowDeceased && isDeceased(p.extra)) return opts.deceasedMessage;
  return null;
}

/** Eigene Eingangsnachricht zu einem vorgemerkten Termin (nicht fälschbar über einen fremden thread_key, AppSec I-4) */
function requestMessages(a: { id: string; source: string; externalId: string | null }): SQL | null {
  if (a.source === "online" && a.externalId === onlineRequestKey(a.id)) {
    return and(eq(messages.threadKey, a.externalId), eq(messages.direction, "inbound"), isNull(messages.externalId), eq(messages.subject, ONLINE_REQUEST_SUBJECT))!;
  }
  if (a.source === "voice_agent" && a.externalId) {
    return and(eq(messages.threadKey, a.externalId), eq(messages.channel, "phone"), eq(messages.direction, "inbound"), isNull(messages.externalId))!;
  }
  return null;
}

/**
 * Termin einer Person zuordnen oder umordnen. Nicht möglich bei abgesagten, abgerechneten und dokumentierten Terminen
 * (Beleg bzw. Dokumentation gehören schon zu einer Person). Beim Umordnen entfällt die Verordnung der bisherigen Person,
 * die zugehörige Nachricht im Posteingang (Online-Anfrage, KI-Telefon) zieht mit um.
 */
export async function assignAppointmentPatient(auth: AuthContext, appointmentId: string, patientId: string, opts: { /** Person beim Öffnen der Seite (null = noch niemand) – sonst gewinnt bei zwei Fenstern still das letzte */ expectedPatientId?: string | null; now?: Date } = {}): Promise<AssignResult> {
  const now = opts.now ?? new Date();
  assertCan(auth, "appointments.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(appointmentId).success || !z.uuid().safeParse(patientId).success) return { ok: false, error: ASSIGN_NOT_FOUND };
  return withOrg(org, async (tx): Promise<AssignResult> => {
    await lockBooking(tx, org);
    const [a] = await tx.select().from(appointments).where(and(eq(appointments.organizationId, org), eq(appointments.id, appointmentId))).for("update");
    if (!a) return { ok: false, error: ASSIGN_NOT_FOUND };
    if (a.status === "cancelled") return { ok: false, error: "Der Termin ist abgesagt – eine Zuordnung ist nicht mehr möglich." };
    if (a.patientId === patientId) return { ok: true, prescriptionCleared: false };
    if (opts.expectedPatientId !== undefined && a.patientId !== opts.expectedPatientId) return { ok: false, error: ASSIGN_STALE };
    if ((await billedIdsInTx(tx, org, [a.id])).size) return { ok: false, error: "Der Termin ist bereits abgerechnet – bitte zuerst die Rechnung stornieren." };
    const [doc] = await tx.select({ id: treatmentRecords.id }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.appointmentId, a.id))).limit(1);
    if (doc) return { ok: false, error: "Zum Termin gibt es schon eine Dokumentation – die Zuordnung kann nicht mehr geändert werden." };
    const [draft] = await tx
      .select({ id: invoices.id })
      .from(invoiceLines)
      .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
      .where(and(eq(invoiceLines.organizationId, org), eq(invoiceLines.appointmentId, a.id), eq(invoices.status, "draft")))
      .limit(1);
    if (draft) return { ok: false, error: "Zum Termin gibt es einen Rechnungsentwurf – bitte zuerst den Entwurf löschen." };
    const problem = await patientProblem(tx, org, patientId, { allowDeceased: a.startsAt <= now, deceasedMessage: ASSIGN_DECEASED });
    if (problem) return { ok: false, error: problem };
    const [feed] = await tx.select({ id: calendarFeedEvents.id }).from(calendarFeedEvents).where(and(eq(calendarFeedEvents.organizationId, org), eq(calendarFeedEvents.appointmentId, a.id))).limit(1);
    // patient_id ist nicht Teil des Abgleich-Hashes (Kalender-Abo): die Zuordnung bleibt bei späteren Änderungen erhalten
    await tx
      .update(appointments)
      .set({ patientId, prescriptionId: null, updatedAt: sql`now()` })
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, a.id)));
    const own = requestMessages(a);
    const moved = own
      ? await tx
          .update(messages)
          .set({ patientId })
          .where(and(eq(messages.organizationId, org), own, a.patientId ? or(isNull(messages.patientId), eq(messages.patientId, a.patientId)) : isNull(messages.patientId)))
          .returning({ id: messages.id })
      : [];
    await audit(
      {
        organizationId: org,
        userId: auth.user.id,
        action: feed ? "calendar_feed.assign_patient" : "appointment.assign_patient",
        entity: "appointment",
        entityId: a.id,
        meta: { assigned: true, from: a.patientId, to: patientId, ...(moved.length ? { messages: moved.length } : {}), ...(a.prescriptionId ? { prescriptionCleared: true } : {}) },
      },
      tx,
    );
    return { ok: true, prescriptionCleared: !!a.prescriptionId };
  });
}

export type MatchTarget = { patientId: string } | { bySender: true };

/**
 * Nachricht im Posteingang einer Person zuordnen. Gehört sie zu einem vorgemerkten Termin (Online-Anfrage oder
 * KI-Telefon) ohne Person, wird der Termin gleich mit zugeordnet – sonst bliebe er „unbestätigt ohne Akte“ (und eine
 * Online-Anfrage fiele nach 6 Monaten unter die automatische Löschung).
 */
export async function matchMessagePatient(auth: AuthContext, messageId: string, target: MatchTarget, now = new Date()): Promise<{ ok: true; appointmentId: string | null; /** künftiger Termin blieb ohne Person (verstorben) */ appointmentSkipped?: true } | { ok: false; error: string }> {
  assertCan(auth, "messages.write");
  const org = auth.organization.id;
  const notFound = { ok: false as const, error: "Nachricht nicht gefunden." };
  if (!z.uuid().safeParse(messageId).success) return notFound;
  const [m] = await withOrg(org, (tx) => tx.select().from(messages).where(and(eq(messages.organizationId, org), eq(messages.id, messageId))));
  if (!m) return notFound;
  let patientId: string;
  if ("patientId" in target) {
    if (!z.uuid().safeParse(target.patientId).success) return { ok: false, error: "Bitte eine Patient:in wählen." };
    patientId = target.patientId;
  } else if (m.channel === "kim") {
    // KIM: Absender ist eine Arztpraxis – nie über die Adresse zuordnen
    return { ok: false, error: "Bitte die Patient:in auswählen oder einen Vorschlag übernehmen." };
  } else {
    const found = await matchPatientByAddress(org, m.fromAddress);
    if (!found) return { ok: false, error: "Keine eindeutige Zuordnung über den Absender möglich – bitte die Patient:in auswählen." };
    patientId = found;
  }
  const requestId = onlineRequestMessageAppointmentId(m);
  const voiceKey = m.channel === "phone" && m.direction === "inbound" && !m.externalId && !requestId ? m.threadKey : null;
  return withOrg(org, async (tx) => {
    await lockBooking(tx, org);
    // der Posteingang ordnet nur Nachrichten ohne Person zu – war jemand schneller, nicht still überschreiben
    const [cur] = await tx.select({ patientId: messages.patientId }).from(messages).where(and(eq(messages.organizationId, org), eq(messages.id, m.id))).for("update");
    if (!cur) return notFound;
    if (cur.patientId && cur.patientId !== patientId) return { ok: false as const, error: MATCH_STALE };
    const [appt] =
      m.threadKey && (requestId || voiceKey)
        ? await tx
            .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status })
            .from(appointments)
            .where(
              and(
                eq(appointments.organizationId, org),
                eq(appointments.externalId, m.threadKey),
                requestId ? eq(appointments.id, requestId) : eq(appointments.source, "voice_agent"),
                isNull(appointments.patientId),
              ),
            )
            .for("update")
        : [];
    const problem = await patientProblem(tx, org, patientId, { allowDeceased: true, deceasedMessage: ASSIGN_DECEASED });
    if (problem) return { ok: false as const, error: problem === ASSIGN_NOT_FOUND ? "Patient:in nicht gefunden." : problem };
    await tx.update(messages).set({ patientId }).where(and(eq(messages.organizationId, org), eq(messages.id, m.id)));
    // gleiche Regel wie beim Termin selbst: Verstorbene nur bei Vergangenem
    const skip = !!appt && !!(await patientProblem(tx, org, patientId, { allowDeceased: appt.startsAt <= now, deceasedMessage: ASSIGN_DECEASED }));
    const linked = skip ? undefined : appt;
    if (linked) await tx.update(appointments).set({ patientId, updatedAt: sql`now()` }).where(and(eq(appointments.organizationId, org), eq(appointments.id, linked.id)));
    await audit({ organizationId: org, userId: auth.user.id, action: "message.match", entity: "message", entityId: m.id, meta: { patientId, ...(linked ? { appointmentId: linked.id } : {}) } }, tx);
    return { ok: true as const, appointmentId: linked && linked.status !== "cancelled" && linked.startsAt > now ? linked.id : null, ...(skip && appt.status !== "cancelled" ? { appointmentSkipped: true as const } : {}) };
  });
}

/** Vorgemerkte Termine zu Nachrichten (Online-Anfrage, KI-Telefon): Nachrichten-ID → Termin (für Knöpfe im Posteingang) */
export async function requestAppointments(org: string, list: (typeof messages.$inferSelect)[]) {
  const keys = [...new Set(list.filter((m) => m.threadKey && (onlineRequestMessageAppointmentId(m) || (m.channel === "phone" && m.direction === "inbound" && !m.externalId))).map((m) => m.threadKey!))];
  type Appt = { id: string; status: string; source: string; patientId: string | null; startsAt: Date };
  const out = new Map<string, Appt>();
  if (!keys.length) return out;
  const rows = await withOrg(org, (tx) =>
    tx
      .select({ id: appointments.id, status: appointments.status, source: appointments.source, patientId: appointments.patientId, startsAt: appointments.startsAt, key: appointments.externalId })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), inArray(appointments.source, ["online", "voice_agent"]), inArray(appointments.externalId, keys))),
  );
  for (const m of list) {
    const requestId = onlineRequestMessageAppointmentId(m);
    const a = rows.find((r) => r.key === m.threadKey && (requestId ? r.id === requestId && r.source === "online" : r.source === "voice_agent"));
    if (a && keys.includes(m.threadKey!)) out.set(m.id, { id: a.id, status: a.status, source: a.source, patientId: a.patientId, startsAt: a.startsAt });
  }
  return out;
}
