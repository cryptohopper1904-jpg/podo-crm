import "server-only";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { withOrg } from "@/db";
import { appointments, appointmentServices, patients, prescriptions, services, treatmentRecords } from "@/db/schema";
import { recordPrescriptionId } from "@/server/record-prescription-sql";
import type { AuthContext } from "@/lib/auth/session";
import { berlinParts, toHhmm } from "@/lib/calendar-grid";
import { feature } from "@/lib/features";
import { followUpSuggestion, type FollowUpSuggestion } from "@/lib/follow-up-date";
import { berlinDateIso } from "@/lib/format";
import type { StateCode } from "@/lib/holidays";
import { isDeceased } from "@/lib/patient-deceased";
import { DIAGNOSIS_GROUPS, type DiagnosisGroup } from "@/lib/rules/prescription";
import { assertCan } from "./authz";

/**
 * „Nächsten Termin vergeben“ direkt nach der Doku: Vorschlagsdatum (Wunsch-Intervall der Akte → Frequenz der
 * Verordnung → 6 Wochen, src/lib/follow-up-date.ts) und die Vorbelegung für die vorhandene Terminanlage
 * (/kalender/neu: Patient:in, Leistungen, Uhrzeit und Behandler:in des dokumentierten Termins).
 * Verfügbarkeit, Doppelbelegung und Verordnungs-Hinweise prüft unverändert die Terminanlage.
 * null: Eintrag nicht gefunden oder Person archiviert/verstorben (kein Vorschlag).
 */
type Auth = Pick<AuthContext, "can" | "organization">;

export type FollowUpProposal = {
  suggestion: FollowUpSuggestion;
  /** Frequenzangabe, falls der Vorschlag aus der Verordnung stammt oder an sie angepasst wurde */
  frequency: string | null;
  serviceIds: string[];
  therapistId: string | null;
  /** Uhrzeit des dokumentierten Termins (Berlin, HH:MM) */
  time: string | null;
  /** bereits eingetragener nächster Termin (geplant/bestätigt) */
  next: { id: string; startsAt: Date } | null;
};

export async function followUpProposal(auth: Auth, patientId: string, recordId: string, now = new Date()): Promise<FollowUpProposal | null> {
  assertCan(auth, "appointments.write", "medical.read");
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const [r] = await tx
      .select({ treatedAt: treatmentRecords.treatedAt, appointmentId: treatmentRecords.appointmentId, prescriptionId: recordPrescriptionId })
      .from(treatmentRecords)
      .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.id, recordId), eq(treatmentRecords.patientId, patientId)));
    if (!r) return null;
    const [p] = await tx.select({ visitIntervalWeeks: patients.visitIntervalWeeks, archivedAt: patients.archivedAt, extra: patients.extra }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
    if (!p || p.archivedAt || isDeceased(p.extra)) return null;

    let frequency: string | null = null;
    let frequencyBinding = false;
    if (r.prescriptionId && feature(auth.organization, "verordnungen")) {
      const [vo] = await tx.select({ frequency: prescriptions.frequencyPerWeek, group: prescriptions.diagnosisGroup }).from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, r.prescriptionId)));
      const rule = vo ? DIAGNOSIS_GROUPS[vo.group as DiagnosisGroup] : undefined;
      frequency = vo ? vo.frequency?.trim() || (rule?.defaultFrequency ?? null) : null;
      frequencyBinding = rule?.frequencyBinding ?? false;
    }

    let serviceIds: string[] = [];
    let therapistId: string | null = null;
    let time: string | null = null;
    if (r.appointmentId) {
      const [a] = await tx.select({ startsAt: appointments.startsAt, therapistId: appointments.therapistId }).from(appointments).where(and(eq(appointments.organizationId, org), eq(appointments.id, r.appointmentId), eq(appointments.patientId, patientId)));
      if (a) {
        therapistId = a.therapistId;
        time = toHhmm(berlinParts(a.startsAt).min);
        const svc = await tx
          .select({ id: services.id })
          .from(appointmentServices)
          .innerJoin(services, eq(services.id, appointmentServices.serviceId))
          .where(and(eq(appointmentServices.organizationId, org), eq(appointmentServices.appointmentId, r.appointmentId), eq(services.active, true)));
        serviceIds = [...new Set(svc.map((s) => s.id))];
      }
    }

    const [next] = await tx
      .select({ id: appointments.id, startsAt: appointments.startsAt })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.patientId, patientId), inArray(appointments.status, ["planned", "confirmed"]), gt(appointments.startsAt, now)))
      .orderBy(asc(appointments.startsAt))
      .limit(1);

    const suggestion = followUpSuggestion({ treatedDate: berlinDateIso(r.treatedAt), visitIntervalWeeks: p.visitIntervalWeeks, frequency, frequencyBinding, state: auth.organization.state as StateCode, today: berlinDateIso(now) });
    return { suggestion, frequency: suggestion.source === "verordnung" || suggestion.adjusted ? frequency : null, serviceIds, therapistId, time, next: next ?? null };
  });
}
