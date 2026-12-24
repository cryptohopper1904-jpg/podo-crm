import "server-only";
import { and, eq, gt, gte, inArray, isNull, lt, lte, ne, or } from "drizzle-orm";
import type { Tx } from "@/db";
import { absences, appointments, memberships, organizations, workingHours } from "@/db/schema";
import { CALENDAR_ROLES } from "@/lib/auth/permissions";
import { computeAvailability, fitsInRanges, type TimeRange } from "@/lib/availability";
import { blocksFor } from "@/lib/calendar-blocks";
import { berlinDateIso, timeDe } from "@/lib/format";
import { holidayOn, type StateCode } from "@/lib/holidays";
import { practiceHours } from "@/lib/opening-hours";
import { loadBlockOccurrences } from "./calendar-blocks";

/**
 * Ist eine Zeit wirklich noch zu vergeben? EINE Prüfung je Behandler:in für alles, was Patient:innen selbst buchen:
 * Wartelisten-Angebot (Auswahl, Anzeige, Annahme), Portal (Buchen, Verschieben) und /buchen. Geprüft werden
 * Arbeitszeiten (ohne gepflegte: Öffnungszeiten), Abwesenheit, Sperrzeiten, Feiertag und Termine – eigene UND solche
 * ohne Behandler:in (Online, Telefon …), denn die könnte sie noch übernehmen. Im Zweifel „nicht frei“.
 * Beim Speichern innerhalb der Buchungssperre (lockBooking) aufrufen.
 */
export type SlotProblem = "taken" | "unavailable";
export type SlotQuery = {
  /** null = noch niemand zugeordnet: dann zählt jeder Termin der Praxis, und mindestens eine Person muss arbeiten */
  therapistId: string | null;
  start: Date;
  end: Date;
  /** eigener Termin beim Verschieben */
  excludeId?: string;
};

/** Aktive Behandler:innen (eigene Kalenderspalte) – in der laufenden Transaktion */
async function calendarMemberIds(tx: Tx, org: string): Promise<string[]> {
  const rows = await tx
    .select({ id: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.organizationId, org), eq(memberships.active, true), inArray(memberships.role, [...CALENDAR_ROLES])));
  return rows.map((r) => r.id);
}

/** Verfügbare Zeitfenster je Person an einem Berliner Tag. Ohne Team (nur Praxis): ein Eintrag mit den Öffnungszeiten. */
async function dayRanges(tx: Tx, org: string, ids: string[], dateIso: string): Promise<TimeRange[][]> {
  const [o] = await tx.select({ state: organizations.state, settings: organizations.settings }).from(organizations).where(eq(organizations.id, org));
  const holiday = holidayOn(dateIso, (o?.state ?? "BB") as StateCode);
  const opening = practiceHours(o?.settings);
  const hours = ids.length
    ? await tx
        .select({ userId: workingHours.userId, weekday: workingHours.weekday, startTime: workingHours.startTime, endTime: workingHours.endTime })
        .from(workingHours)
        .where(and(eq(workingHours.organizationId, org), inArray(workingHours.userId, ids)))
    : [];
  const abs = ids.length
    ? await tx
        .select({ userId: absences.userId, startsOn: absences.startsOn, endsOn: absences.endsOn, kind: absences.kind })
        .from(absences)
        .where(and(eq(absences.organizationId, org), inArray(absences.userId, ids), lte(absences.startsOn, dateIso), gte(absences.endsOn, dateIso)))
    : [];
  const blocks = await loadBlockOccurrences(tx, org, ids, dateIso, dateIso);
  if (!ids.length) return [computeAvailability({ dateIso, hours: [], absences: [], holiday, opening, blocks: blocksFor(blocks, null, dateIso) }).ranges];
  return ids.map(
    (id) =>
      computeAvailability({
        dateIso,
        hours: hours.filter((h) => h.userId === id),
        absences: abs.filter((a) => a.userId === id),
        holiday,
        opening,
        blocks: blocksFor(blocks, id, dateIso),
      }).ranges,
  );
}

/** null = frei; „taken“ = Zeit vergeben; „unavailable“ = niemand da (Abwesenheit, Arbeitszeit, Sperrzeit, Feiertag). */
export async function slotProblem(tx: Tx, org: string, q: SlotQuery): Promise<SlotProblem | null> {
  const members = await calendarMemberIds(tx, org);
  // nicht (mehr) im Kalender → wie ohne Zuordnung behandeln (streng)
  const therapistId = q.therapistId && members.includes(q.therapistId) ? q.therapistId : null;
  const [clash] = await tx
    .select({ id: appointments.id })
    .from(appointments)
    .where(
      and(
        eq(appointments.organizationId, org),
        lt(appointments.startsAt, q.end),
        gt(appointments.endsAt, q.start),
        ne(appointments.status, "cancelled"),
        q.excludeId ? ne(appointments.id, q.excludeId) : undefined,
        therapistId ? or(eq(appointments.therapistId, therapistId), isNull(appointments.therapistId)) : undefined,
      ),
    )
    .limit(1);
  if (clash) return "taken";
  const day = berlinDateIso(q.start);
  // über Mitternacht: nie anbieten (keine Arbeitszeit deckt das ab)
  if (berlinDateIso(new Date(q.end.getTime() - 1)) !== day) return "unavailable";
  const endHhmm = berlinDateIso(q.end) === day ? timeDe(q.end) : "24:00";
  const ranges = await dayRanges(tx, org, therapistId ? [therapistId] : members, day);
  // eine Person muss die ganze Zeit abdecken – nicht zwei nacheinander
  return ranges.some((r) => fitsInRanges(r, timeDe(q.start), endHhmm)) ? null : "unavailable";
}
