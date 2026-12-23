/**
 * Terminzettel und Kalenderdatei (.ics) für Patient:innen.
 * Datensparsam: nur Name, Datum, Uhrzeit sowie Name, Adresse und Telefon der Praxis – KEINE Leistung, keine
 * Notiz, keine Gesundheitsangabe. Texte in der Sie-Form. Keine Server-Importe.
 */
import { buildIcs, type IcsEvent } from "./ical";

export type SlipPractice = { name: string; street?: string | null; zip?: string | null; city?: string | null; phone?: string | null };
export type SlipAppointment = { id: string; startsAt: Date; endsAt: Date; homeVisit?: boolean };

/** „Musterstraße 1, 12345 Musterstadt“ – leer, wenn nichts hinterlegt ist */
export function practiceAddress(p: SlipPractice): string {
  return [p.street?.trim(), [p.zip?.trim(), p.city?.trim()].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

/** Neutraler Titel ohne Leistung */
export const slipTitle = (p: SlipPractice) => `Termin Praxis ${p.name.trim()}`;

export const SLIP_CANCEL_HINT = "Wenn Sie den Termin nicht wahrnehmen können, sagen Sie bitte rechtzeitig ab.";

/**
 * Kalenderdatei für einen oder mehrere Termine. Zeiten als UTC-Zeitstempel (…Z): Kalender-Apps zeigen sie in der
 * Ortszeit des Geräts – in Deutschland also in Europe/Berlin, auch über die Zeitumstellung hinweg.
 * Hausbesuch: kein Ort (die Praxisadresse wäre falsch).
 */
export function slipIcs(practice: SlipPractice, appts: readonly SlipAppointment[], now = new Date()): string {
  const address = practiceAddress(practice);
  const phone = practice.phone?.trim();
  const description = [SLIP_CANCEL_HINT, phone ? `Telefon: ${phone}` : null].filter(Boolean).join("\n");
  const events: IcsEvent[] = appts.map((a) => ({
    uid: `${a.id}@podohero-termin`,
    start: a.startsAt,
    end: a.endsAt,
    summary: slipTitle(practice),
    description,
    location: a.homeVisit ? undefined : [practice.name.trim(), address].filter(Boolean).join(", "),
    status: "CONFIRMED",
  }));
  return buildIcs(slipTitle(practice), events, now);
}

/** Dateiname ohne Namen der Patient:in: „termin-2026-03-04.ics“ bzw. „termine.ics“ */
export function slipIcsFilename(dates: readonly string[]): string {
  return dates.length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(dates[0]) ? `termin-${dates[0]}.ics` : "termine.ics";
}

/** Kommender Termin, für den es einen Terminzettel gibt: geplant/bestätigt und in der Zukunft */
export function isUpcomingAppointment(a: { status: string; startsAt: Date }, now: Date = new Date()): boolean {
  return (a.status === "planned" || a.status === "confirmed") && a.startsAt.getTime() > now.getTime();
}
