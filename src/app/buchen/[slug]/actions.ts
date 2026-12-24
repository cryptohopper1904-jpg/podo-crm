"use server";

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, withOrg } from "@/db";
import { appointmentServices, appointments, messages, organizations } from "@/db/schema";
import { audit } from "@/lib/audit";
import { berlinToUtc } from "@/lib/format";
import { requestMeta } from "@/lib/auth/session";
import { isMobileNumber } from "@/integrations/doctolib/csv";
import { isPlausiblePhone, ONLINE_REQUEST_SUBJECT, onlineRequestKey, PHONE_MSG, singleLine } from "@/lib/online-request";
import { clientKey, createRateLimiter } from "@/lib/rate-limit";
import { checkPublicSlot, publicBookingAvailable, lockBooking, overDayLimit } from "@/server/portal-booking";
import { isValidIsoDate } from "@/lib/iso-date";
import { slotProblem } from "@/server/slot-availability";

/** `fieldErrors`: Meldung je Feldname (Anzeige am Feld mit aria-invalid) – zusätzlich zur Sammelmeldung `error` */
export type BookingState = { error?: string; ok?: string; fieldErrors?: Record<string, string> } | undefined;

const phoneInput = z.string().trim().max(40, PHONE_MSG).refine(isPlausiblePhone, PHONE_MSG);

/**
 * Drosselung (öffentliche Aktion ohne Anmeldung): je Anschluss 5 Anfragen pro Stunde (clientKey: IPv6 je /64, ohne
 * verlässliche IP eigener, strengerer Eimer je User-Agent – kein gemeinsamer „unbekannt“-Eimer) und je Praxis
 * 30 Buchungen pro Stunde über alle Anschlüsse (verteilte Flut auf Posteingang und Kalender einer Praxis). Das
 * Praxislimit zählt erst nach bestandener Terminprüfung – sonst könnten Anfragen mit erfundenen Zeiten die
 * Online-Buchung einer Praxis für alle sperren.
 */
const ipLimiter = createRateLimiter({ windowMs: 3600_000, max: 5 });
const orgLimiter = createRateLimiter({ windowMs: 3600_000, max: 30 });
const TOO_MANY = "Zu viele Anfragen. Bitte später erneut versuchen oder anrufen.";

const schema = z.object({
  slug: z.string().min(1),
  serviceId: z.string().uuid("Bitte eine Leistung wählen."),
  date: z.string().refine((v) => isValidIsoDate(v), "Bitte einen Tag wählen."),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Bitte eine Uhrzeit wählen."),
  // eine Zeile (der Name steht in einer eigenen Zeile der Posteingangs-Nachricht und in messages.meta)
  firstName: z.string().transform(singleLine).pipe(z.string().min(1, "Bitte Ihren Vornamen angeben.").max(80)),
  lastName: z.string().transform(singleLine).pipe(z.string().min(1, "Bitte Ihren Nachnamen angeben.").max(80)),
  phone: phoneInput,
  email: z.string().trim().email("Bitte die E-Mail-Adresse prüfen (oder das Feld leer lassen).").max(200).optional().or(z.literal("")),
  note: z.string().trim().max(500).optional(),
  noShow: z.literal("on", { message: "Bitte die Ausfallregelung bestätigen." }),
  website: z.string().max(0).optional(), // Honeypot
});

export async function bookAction(_: BookingState, form: FormData): Promise<BookingState> {
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) {
      const k = typeof i.path[0] === "string" ? i.path[0] : null;
      if (k && !(k in fieldErrors)) fieldErrors[k] = i.message;
    }
    const n = Object.keys(fieldErrors).length;
    return { error: n > 1 ? `Bitte ${n} Angaben prüfen: ${Object.values(fieldErrors).join(" ")}` : parsed.error.issues[0]?.message, fieldErrors };
  }
  const d = parsed.data;
  if (ipLimiter.limited(clientKey(await requestMeta()))) return { error: TOO_MANY };
  const [org] = await db.select().from(organizations).where(eq(organizations.slug, d.slug));
  // Unbekannt, Löschantrag, Online-Buchung aus oder Nur-Lesen: nach außen nicht unterscheidbar (wie die 404 der Seite)
  if (!org || !(await publicBookingAvailable(org.id))) return { error: "Praxis nicht gefunden." };
  if (orgLimiter.exceeded(org.id)) return { error: TOO_MANY };
  const start = berlinToUtc(d.date, d.time);
  // Serverseitig dieselbe Verfügbarkeit wie Portal/Telefon: Freigabe, Leistungsliste, Arbeitszeiten, Abwesenheiten,
  // Feiertage, Vorlauf und Buchungsfenster – nur exakt angebotene Startzeiten (Gesamt-Review M1)
  const check = await checkPublicSlot(org.id, d.serviceId, start);
  if (!check.ok) return { error: check.error };
  if (!orgLimiter.take(org.id)) return { error: TOO_MANY };
  const svc = check.service;
  const end = new Date(start.getTime() + svc.durationMin * 60_000);

  const result = await withOrg(org.id, async (tx) => {
    // Buchungen je Praxis serialisieren → keine Doppelbelegung bei gleichzeitigen Anfragen (gleiche Sperre wie überall)
    await lockBooking(tx, org.id);
    if (await slotProblem(tx, org.id, { therapistId: null, start, end })) return { error: "Dieser Termin wurde gerade vergeben. Bitte einen anderen wählen." };
    if (await overDayLimit(tx, org.id, check.cfg, start)) return { error: "An diesem Tag sind keine Online-Termine mehr frei. Bitte einen anderen Tag wählen." };
    // Sicherheit: Eine öffentliche Anfrage wird NIE automatisch an eine bestehende Akte gehängt
    // (sonst könnte jemand mit Name + Telefonnummer fremde Akten verändern). Die Praxis ordnet im Posteingang zu.
    const initials = `${d.firstName} ${d.lastName.slice(0, 1)}.`;
    // Kennzeichen „online-request:<id>“ an Termin (external_id) und Nachricht (thread_key): nur so markierte Anfragen
    // löscht die Aufbewahrung nach 6 Monaten (src/server/online-request-retention.ts), samt genau dieser Nachricht
    const id = randomUUID();
    const key = onlineRequestKey(id);
    const [a] = await tx
      .insert(appointments)
      .values({ id, organizationId: org.id, patientId: null, startsAt: start, endsAt: end, status: "planned", source: "online", externalId: key, title: `Online-Anfrage: ${initials} · ${svc.name}`, notes: "Unbestätigt – Patient im Posteingang zuordnen und Termin bestätigen." })
      .returning({ id: appointments.id });
    await tx.insert(appointmentServices).values({ organizationId: org.id, appointmentId: a.id, serviceId: svc.id });
    await tx.insert(messages).values({
      organizationId: org.id,
      patientId: null,
      // Kanal der Antwort: E-Mail, sonst SMS nur bei Mobilnummern – eine Festnetznummer bekommt nie eine SMS
      // (Kanal „Telefon“: im Posteingang ohne Versand, die Praxis ruft an)
      channel: d.email ? "email" : isMobileNumber(d.phone) ? "sms" : "phone",
      direction: "inbound",
      fromAddress: d.email || d.phone,
      subject: ONLINE_REQUEST_SUBJECT,
      threadKey: key,
      // Name strukturiert: wird vor einem KI-Antwortvorschlag zuverlässig entfernt (src/lib/online-request.ts)
      meta: { onlineRequest: { firstName: d.firstName, lastName: d.lastName } },
      body: [
        `Online-Anfrage: ${svc.name} am ${d.date} um ${d.time} Uhr.`,
        `Name: ${d.firstName} ${d.lastName}`,
        `Telefon: ${d.phone}${d.email ? ` · E-Mail: ${d.email}` : ""}`,
        `Ausfallregelung bei der Buchung bestätigt; Datenschutzhinweise verlinkt (${new Date().toISOString()}).`,
        d.note ? `Notiz: ${d.note}` : null,
        "Bitte Patient zuordnen (bestehend oder neu) und Termin bestätigen.",
      ].filter(Boolean).join("\n"),
      status: "new",
    });
    return { ok: true as const, appointmentId: a.id };
  });
  if ("error" in result) return { error: result.error };
  await audit({ organizationId: org.id, action: "booking.online", entity: "appointment", entityId: result.appointmentId });
  const wunsch = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${d.date}T12:00:00Z`));
  return {
    ok: `Vielen Dank! Ihre Terminanfrage ist eingegangen: ${svc.name} am ${wunsch} um ${d.time} Uhr. Das ist noch keine feste Buchung: Die Praxis prüft Ihren Wunschtermin und meldet sich so bald wie möglich unter ${d.phone}${d.email ? " oder per E-Mail" : ""}. Bitte kommen Sie erst, wenn die Praxis den Termin bestätigt hat.`,
  };
}
