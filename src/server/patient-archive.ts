import "server-only";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { appointments, patients, waitlist } from "@/db/schema";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { dateDe, timeDe } from "@/lib/format";
import { lockBooking } from "./portal-booking";

/**
 * Archivieren (Logik-Review L-10). Bisher blieben künftige Termine einer archivierten Person im Kalender stehen: Die
 * Zeit war weiter belegt, die Erinnerung entfiel still (Erinnerungen überspringen archivierte Personen).
 *
 * Gewählte Variante: Archivieren ist gesperrt, solange es künftige geplante/bestätigte Termine gibt – die Meldung
 * nennt sie. Anders als „Verstorben“ (Bestätigungsfeld „künftige Termine absagen“, src/server/patient-deceased.ts)
 * hat das Archivieren keinen eigenen Bestätigungsschritt; Termine still mit abzusagen wäre eine zweite, nicht
 * angekündigte Folge, und Termine aus Doctolib/Kalender-Abo lassen sich hier ohnehin nicht absagen. Die Praxis sagt
 * die Termine deshalb bewusst selbst ab oder verschiebt sie (mit Wartelisten-Angebot wie bei jeder Absage).
 * Offene Wartelisten-Einträge der Person werden beim Archivieren erledigt (wie bei „Verstorben“).
 */
const OPEN_STATUSES = ["planned", "confirmed"] as const;

/** Meldung, wenn künftige Termine dem Archivieren entgegenstehen – sonst null. Vorher lockBooking aufrufen. */
export async function futureAppointmentsBlock(tx: Tx, org: string, patientId: string, now: Date = new Date()): Promise<string | null> {
  const rows = await tx
    .select({ startsAt: appointments.startsAt })
    .from(appointments)
    .where(and(eq(appointments.organizationId, org), eq(appointments.patientId, patientId), gt(appointments.startsAt, now), inArray(appointments.status, [...OPEN_STATUSES])))
    .orderBy(asc(appointments.startsAt));
  if (!rows.length) return null;
  const list = rows.slice(0, 5).map((r) => `${dateDe(r.startsAt)}, ${timeDe(r.startsAt)} Uhr`).join("; ");
  const more = rows.length > 5 ? ` und ${rows.length - 5} weitere` : "";
  const n = rows.length === 1 ? "noch 1 geplanter Termin" : `noch ${rows.length} geplante Termine`;
  return `Archivieren nicht möglich: Es gibt ${n} (${list}${more}). Bitte zuerst absagen oder verschieben.`;
}

/** Offene Wartelisten-Einträge der Person erledigen (archivierte Personen bekommen keine Terminangebote). */
export async function resolveWaitlistEntries(tx: Tx, org: string, patientId: string, now: Date = new Date()): Promise<number> {
  const rows = await tx
    .update(waitlist)
    .set({ resolvedAt: now })
    .where(and(eq(waitlist.organizationId, org), eq(waitlist.patientId, patientId), isNull(waitlist.resolvedAt)))
    .returning({ id: waitlist.id });
  return rows.length;
}

/** Patient:in archivieren statt löschen (Aufbewahrungspflicht 10 Jahre, § 630f BGB). Recht patients.write, protokolliert. */
export async function archivePatient(auth: AuthContext, patientId: string, now: Date = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  assertCan(auth, "patients.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(patientId).success) return { ok: false, error: "Patient:in nicht gefunden." };
  return withOrg(org, async (tx) => {
    // dieselbe Buchungssperre wie Terminanlage/Portal/Warteliste → parallel angelegte künftige Termine werden gesehen
    await lockBooking(tx, org);
    const [p] = await tx.select({ id: patients.id }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId))).for("update");
    if (!p) return { ok: false as const, error: "Patient:in nicht gefunden." };
    const block = await futureAppointmentsBlock(tx, org, patientId, now);
    if (block) return { ok: false as const, error: block };
    await tx.update(patients).set({ archivedAt: now }).where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
    const waitlistResolved = await resolveWaitlistEntries(tx, org, patientId, now);
    await audit({ organizationId: org, userId: auth.user.id, action: "patient.archive", entity: "patient", entityId: patientId, meta: { waitlistResolved } }, tx);
    return { ok: true as const };
  });
}
