import "server-only";
import { withOrg, type Tx } from "@/db";
import type { AuthContext } from "@/lib/auth/session";
import { berlinDateIso } from "@/lib/format";
import { therapists } from "@/server/appointments";
import { canCreateBlocks } from "@/server/calendar-blocks";
import { patientForSelect } from "@/server/patient-search";
import { servicesByUsage } from "@/server/service-catalog";
import { feature } from "@/lib/features";

/** Leistung in der Auswahl „Neuer Termin“ */
export type NewAppointmentService = { id: string; code: string; name: string; durationMin: number };

/**
 * Leistungen für „Neuer Termin“ (Seite und Fenster) – eine Stelle für die Reihenfolge: aktive Leistungen,
 * „häufig gebucht“ zuerst (gemeinsame Quelle mit der Rechnung, src/server/service-catalog.ts).
 */
export async function loadAppointmentServices(org: string, tx: Tx): Promise<NewAppointmentService[]> {
  return (await servicesByUsage(org, tx)).map((s) => ({ id: s.id, code: s.code, name: s.name, durationMin: s.durationMin }));
}

/**
 * Daten für „Neuer Termin“ (Seite /kalender/neu und Fenster im Kalender). Patient:innen werden im Formular gesucht
 * (Serversuche, src/components/patient-select.tsx); hier nur die schon feststehende Person (`patientId`, aus der Akte).
 */
export async function newAppointmentData(auth: AuthContext, patientId?: string | null) {
  const org = auth.organization.id;
  const svc = await withOrg(org, (tx) => loadAppointmentServices(org, tx));
  const patient = await patientForSelect(auth, patientId);
  const team = (await therapists(auth)).map((t) => ({ id: t.id, name: t.name }));
  return {
    /** vorausgewählte Person (sonst null) */
    patient,
    services: svc,
    team,
    todayIso: berlinDateIso(),
    /** eigene Spalte, sonst erste Behandler:in */
    defaultTherapistId: team.some((t) => t.id === auth.user.id) ? auth.user.id : (team[0]?.id ?? ""),
    blocksTab: canCreateBlocks(auth),
    canCreatePatients: auth.can("patients.write"),
    /** Verordnung zum Termin wählbar (Kassen-Themen aktiv) */
    gkv: feature(auth.organization, "verordnungen"),
  };
}
export type NewAppointmentData = Awaited<ReturnType<typeof newAppointmentData>>;
