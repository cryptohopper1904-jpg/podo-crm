import "server-only";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { withOrg } from "@/db";
import { appointments, organizations, patients } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import type { SlipAppointment, SlipPractice } from "@/lib/appointment-slip";
import { assertCan } from "./authz";

/**
 * Daten für Terminzettel und Kalenderdatei: kommende Termine (geplant/bestätigt) einer Person.
 * Liefert bewusst NUR Name, Zeiten, Hausbesuch-Kennzeichen und die Praxisdaten – keine Leistung, kein Titel,
 * keine Notiz (der Zettel geht an Patient:innen und liegt ggf. offen herum).
 * Rechte: appointments.read und patients.read (wie Terminseite + Name der Person).
 */
type Auth = Pick<AuthContext, "can" | "organization">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** so viele kommende Termine stehen höchstens auf einem Zettel */
export const SLIP_MAX = 12;

export type SlipData = {
  patient: { id: string; salutation: string | null; title: string | null; firstName: string | null; lastName: string };
  practice: SlipPractice;
  appointments: SlipAppointment[];
};

export async function appointmentSlip(auth: Auth, patientId: string, onlyAppointmentId?: string | null, now = new Date()): Promise<SlipData | null> {
  assertCan(auth, "appointments.read", "patients.read");
  if (!UUID.test(patientId) || (onlyAppointmentId && !UUID.test(onlyAppointmentId))) return null;
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const [p] = await tx
      .select({ id: patients.id, salutation: patients.salutation, title: patients.title, firstName: patients.firstName, lastName: patients.lastName })
      .from(patients)
      .where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
    if (!p) return null;
    const [o] = await tx.select({ name: organizations.name, street: organizations.street, zip: organizations.zip, city: organizations.city, phone: organizations.phone }).from(organizations).where(eq(organizations.id, org));
    if (!o) return null;
    const rows = await tx
      .select({ id: appointments.id, startsAt: appointments.startsAt, endsAt: appointments.endsAt, homeVisit: appointments.homeVisit })
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, org),
          eq(appointments.patientId, patientId),
          inArray(appointments.status, ["planned", "confirmed"]),
          gte(appointments.startsAt, now),
          onlyAppointmentId ? eq(appointments.id, onlyAppointmentId) : undefined,
        ),
      )
      .orderBy(asc(appointments.startsAt))
      .limit(SLIP_MAX);
    return { patient: p, practice: o, appointments: rows };
  });
}
