"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { withOrg } from "@/db";
import { services } from "@/db/schema";
import { audit } from "@/lib/audit";
import { hasOwnCalendar } from "@/lib/auth/permissions";
import { requireAuth } from "@/lib/auth/session";
import { berlinToUtc } from "@/lib/format";
import { isValidIsoDate } from "@/lib/iso-date";
import { conflictMessage, createInternalAppointments, moveAppointment, rescheduleAppointment, STALE_APPOINTMENT_MSG, type MoveInput } from "@/server/appointments";
import { canSetCalendarSlot, saveCalendarMode, saveCalendarOptions, saveCalendarSlot } from "@/server/calendar-board";
import { calendarBackTarget, isSlotStep, type SlotStep } from "@/lib/calendar-grid";
import { DECEASED_BLOCKED_MSG } from "@/lib/patient-deceased";
import { keepOptionParams, parseOptionParams, resolveCalendarOptions, sanitizeIdList, toStoredOptions } from "@/lib/calendar-options";
import { assignAppointmentPatient } from "@/server/appointment-assign";
import { seriesStarts } from "@/lib/appointment-series";
import { CREATE_REQUEST_ID, findDuplicates, insertPatient, parseBirthDate, patientCreatedByRequest, patientInput, toPatientValues } from "@/server/patients";
import { changeAppointmentStatus, confirmContact, offerAfterCancel, UNDO_GRACE_MS, type StatusResult } from "@/server/calendar-status";
import type { ConfirmContact } from "@/lib/appointment-confirm";
import type { OfferPreview } from "@/lib/waitlist";
import { previewFreedSlot } from "@/server/waitlist";
import { durationFromServices } from "@/lib/appointment-duration";
import { feature } from "@/lib/features";

/** `fieldErrors`: Meldung je Feldname – das Formular zeigt sie am Feld (aria-invalid, aria-describedby), zusätzlich zur Sammelmeldung */
export type ApptFormState = { error?: string; conflict?: boolean; fieldErrors?: Record<string, string> } | undefined;

/** Datum/Uhrzeit, die es gibt: „30.02.“ würde sonst still zum 02.03., „25:70“ zu einer anderen Uhrzeit am Folgetag */
const apptDate = (missing: string) => z.string({ error: missing }).min(1, missing).refine((v) => isValidIsoDate(v), "Dieses Datum gibt es nicht. Bitte prüfen.");
const apptTime = (missing: string) => z.string({ error: missing }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, missing);

/** erste Meldung je Feld aus den zod-Fehlern */
function fieldErrorsOf(issues: readonly { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) {
    const k = typeof i.path[0] === "string" ? i.path[0] : null;
    if (k && !(k in out)) out[k] = i.message;
  }
  return out;
}

// Meldungen auf Deutsch: das Formular prüft nicht im Browser (noValidate – dessen Blasen sind in der Systemsprache,
// verschwinden wieder und erscheinen auf dem Handy oft außerhalb des Sichtfelds), sondern hier.
const schema = z.object({
  patientId: z.uuid("Bitte eine Patient:in aus der Liste wählen.").optional(),
  title: z.string().trim().max(200, "Titel höchstens 200 Zeichen.").optional(),
  date: apptDate("Bitte ein Datum angeben."),
  time: apptTime("Bitte eine Uhrzeit angeben."),
  durationMin: z.coerce.number({ error: "Dauer bitte als Zahl (Minuten) angeben." }).int("Dauer bitte in ganzen Minuten.").min(5, "Dauer mindestens 5 Minuten.").max(480, "Dauer höchstens 480 Minuten.").optional(),
  therapistId: z.uuid("Bitte eine Behandler:in wählen.").optional(),
  source: z.enum(["manual", "doctolib", "online", "phone", "whatsapp", "email", "voice_agent"], { error: "Bitte eine Quelle wählen." }).default("phone"),
  homeVisit: z.literal("on").optional(),
  notes: z.string().trim().max(2000, "Notiz höchstens 2000 Zeichen.").optional(),
  repeatWeeks: z.coerce.number({ error: "Wiederholung bitte als Zahl angeben." }).int("Wiederholung bitte in ganzen Wochen.").min(0, "Wiederholung: 0 bis 26 Wochen.").max(26, "Wiederholung: 0 bis 26 Wochen.").default(0),
  repeatCount: z.coerce.number({ error: "Anzahl bitte als Zahl angeben." }).int("Anzahl bitte als ganze Zahl.").min(1, "Anzahl Termine: 1 bis 12.").max(12, "Anzahl Termine: 1 bis 12.").default(1),
  allowConflict: z.literal("1").optional(),
  prescriptionId: z.uuid("Verordnung ungültig.").optional(),
});

/** Termin(e) aus dem Formular anlegen – gemeinsam für die Seite /kalender/neu und das Fenster im Kalender. */
async function createFromForm(form: FormData): Promise<{ ok: false; state: NonNullable<ApptFormState> } | { ok: true; id: string; date: string; n: number }> {
  const auth = await requireAuth("appointments.write");
  const org = auth.organization.id;
  const fail = (state: NonNullable<ApptFormState>) => ({ ok: false as const, state });
  const serviceIds = form.getAll("serviceId").map(String).filter(Boolean);
  const parsed = schema.safeParse(Object.fromEntries([...form.entries()].filter(([k, v]) => v !== "" && k !== "serviceId")));
  if (!parsed.success) return fail({ error: parsed.error.issues[0]?.message, fieldErrors: fieldErrorsOf(parsed.error.issues) });
  const d = parsed.data;
  if (!d.patientId && !d.title) {
    const error = "Bitte eine Patient:in wählen (Termin ohne Patient:in: unter „Weitere Optionen“ einen Titel angeben).";
    return fail({ error, fieldErrors: { patientId: "Bitte eine Patient:in wählen." } });
  }

  const svc = serviceIds.length
    ? await withOrg(org, (tx) => tx.select().from(services).where(and(eq(services.organizationId, org), inArray(services.id, serviceIds), eq(services.active, true))))
    : [];
  // Ohne eigene Dauer: Summe der Leistungen – über 480 Minuten nicht still kürzen, sondern melden
  let duration = d.durationMin;
  if (duration === undefined) {
    const fromSvc = durationFromServices(svc.reduce((s, x) => s + x.durationMin, 0));
    if (!fromSvc.ok) return fail({ error: fromSvc.error });
    duration = fromSvc.durationMin;
  }
  // Wanduhrzeit in Berlin bleibt über Zeitumstellungen gleich (Datum weiterzählen, dann in UTC umrechnen)
  const occurrences = seriesStarts(d.date, d.time, d.repeatWeeks, d.repeatCount);

  // Ohne Auswahl: eigene Spalte – nur wer selbst einen Kalender hat (Empfang/Azubis müssen eine Behandler:in wählen)
  const therapistId = d.therapistId ?? (hasOwnCalendar(auth.role) ? auth.user.id : null);
  if (!therapistId) return fail({ error: "Bitte eine Behandler:in wählen.", fieldErrors: { therapistId: "Bitte eine Behandler:in wählen." } });
  const res = await createInternalAppointments(org, {
    patientId: d.patientId ?? null,
    therapistId,
    occurrences,
    durationMin: duration,
    source: d.source,
    title: d.title ?? (svc.map((x) => x.name).join(", ") || "Behandlung"),
    notes: d.notes ?? null,
    homeVisit: !!d.homeVisit,
    serviceIds: svc.map((x) => x.id),
    allowConflict: !!d.allowConflict,
    // Verordnung nur mit aktiven Kassen-Themen (billingMode); sonst still ignorieren
    prescriptionId: d.prescriptionId && feature(auth.organization, "verordnungen") ? d.prescriptionId : null,
  });
  if (!res.ok && "deceased" in res) return fail({ error: DECEASED_BLOCKED_MSG });
  if (!res.ok) return fail(res.conflict ? { error: conflictMessage(res), conflict: true } : { error: res.error });
  await audit({ organizationId: org, userId: auth.user.id, action: "appointment.create", meta: { n: occurrences.length, allowConflict: !!d.allowConflict } });
  revalidatePath("/kalender");
  revalidatePath("/heute");
  return { ok: true, id: res.ids[0], date: d.date, n: res.ids.length };
}

/** Seite /kalender/neu (Deep-Link, z. B. aus anderen Seiten oder in neuem Tab): nach dem Anlegen zum Kalender am Tag des Termins */
export async function createAppointmentAction(_: ApptFormState, form: FormData): Promise<ApptFormState> {
  const r = await createFromForm(form);
  if (!r.ok) return r.state;
  redirect(`/kalender?datum=${r.date}`);
}

export type DialogApptState = (NonNullable<ApptFormState> & { created?: { id: string; date: string; n: number } }) | undefined;

/** Fenster „Neuer Termin“ im Kalender: kein Seitenwechsel – das Fenster schließt sich und meldet den neuen Termin */
export async function createAppointmentInDialogAction(_: DialogApptState, form: FormData): Promise<DialogApptState> {
  const r = await createFromForm(form);
  if (!r.ok) return r.state;
  return { created: { id: r.id, date: r.date, n: r.n } };
}

export type QuickPatientDuplicate = { id: string; number: number; firstName: string | null; lastName: string; archived: boolean };
export type QuickPatientState =
  | { error?: string; duplicates?: QuickPatientDuplicate[]; patient?: { id: string; number: number; firstName: string | null; lastName: string } }
  | undefined;

/**
 * Neue Patient:in direkt aus dem Terminformular (Name, Telefon, optional Geburtsdatum/E-Mail). Gleiche Rechte
 * (patients.write), Prüfung (patientInput) und Dublettenprüfung wie /kunden/neu; „trotzdem anlegen“ mit ignoreDuplicates.
 * `requestId` (Token je geöffnetem Schnellformular) macht das Anlegen idempotent: kommt dieselbe Anfrage mehrfach an
 * (Mehrfach-Enter, Doppelklick, erneutes Senden), gibt es genau eine Patient:in – Wiederholungen liefern dieselbe.
 * Archivierte Treffer in „Meintest du …?“ sind gekennzeichnet (`archived`) und im Formular nicht auswählbar.
 */
export async function quickCreatePatientAction(_: QuickPatientState, form: FormData): Promise<QuickPatientState> {
  const auth = await requireAuth("patients.write");
  const org = auth.organization.id;
  const pick = (k: string) => String(form.get(k) ?? "").trim();
  const requestId = pick("requestId");
  if (!CREATE_REQUEST_ID.test(requestId)) return { error: "Formular abgelaufen – bitte neu öffnen." };
  const parsed = patientInput.safeParse({ firstName: pick("firstName"), lastName: pick("lastName"), phoneMobile: pick("phoneMobile"), email: pick("email"), birthDate: parseBirthDate(pick("birthDate")) });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const values = toPatientValues(parsed.data);
  // Wiederholung einer schon erfolgreichen Anfrage: dieselbe Person zurück (nicht als „Dublette“ von sich selbst melden)
  const prev = await patientCreatedByRequest(org, auth.user.id, requestId);
  if (prev) return { patient: prev };
  if (form.get("ignoreDuplicates") !== "1") {
    const dups = await findDuplicates(org, values);
    if (dups.length) {
      // Gleichzeitige Wiederholung derselben Anfrage: die „Dublette“ ist evtl. die gerade von der Schwester-Anfrage
      // angelegte Person (Patient:in und Audit werden in derselben Transaktion committet) → dieselbe Person zurück
      const raced = await patientCreatedByRequest(org, auth.user.id, requestId);
      if (raced) return { patient: raced };
      return {
        error: "Möglicherweise gibt es diese Person schon. Bitte auswählen oder trotzdem anlegen.",
        duplicates: dups.map((d) => ({ id: d.id, number: d.number, firstName: d.firstName, lastName: d.lastName, archived: d.archived })),
      };
    }
  }
  const created = await insertPatient(org, values, { requestId, userId: auth.user.id, meta: { via: "termin" } });
  if (!created.ok) return { error: created.error };
  if (!created.existing) revalidatePath("/kunden");
  return { patient: { id: created.id, number: created.number, firstName: values.firstName ?? null, lastName: values.lastName } };
}

export type { AppointmentStatus, StatusResult } from "@/server/calendar-status";

/**
 * Status eines Termins setzen (Terminzeile/Terminseite: „Nicht da“, „Absagen“ und deren „Rückgängig“).
 * Regeln (erlaubte Übergänge, Abrechnung, Doctolib/Kalender-Abo, Zeit inzwischen vergeben) in changeAppointmentStatus.
 * Gibt den vorherigen Status zurück, damit die Oberfläche die Änderung rückgängig machen kann.
 */
export async function changeAppointmentStatusAction(input: { id: string; status: string; expected?: string }): Promise<StatusResult & { waitlist?: OfferPreview | null; contact?: ConfirmContact | null }> {
  const auth = await requireAuth("appointments.write");
  const org = auth.organization.id;
  const res = await changeAppointmentStatus(auth, input);
  if (!res.ok) return res;
  // Absage → frei gewordenen Termin der Warteliste anbieten, erst nach der Frist für „Rückgängig“ (offerFreedSlot
  // prüft dann, ob der Termin noch abgesagt ist). Läuft dieser Nachlauf nicht (Neustart), übernimmt der Cron.
  if (input.status === "cancelled") {
    const cancelledAt = res.changedAt;
    after(async () => {
      await new Promise((r) => setTimeout(r, UNDO_GRACE_MS));
      // nur, wenn diese Absage noch die aktuelle ist (sonst hat eine neuere ihre eigene Frist)
      await offerAfterCancel(org, input.id, { cancelledAt });
    });
  }
  revalidatePath("/kalender");
  revalidatePath("/heute");
  revalidatePath(`/kalender/termin/${input.id}`);
  // Bestätigt: es geht keine Nachricht raus – Kontakt für „selbst Bescheid geben“ mitgeben (Fehler hier ändert nichts)
  if (input.status === "confirmed" && !input.expected) return { ...res, contact: await confirmContact(auth, input.id).catch(() => null) };
  if (input.status !== "cancelled") return res;
  // Meldung: passt jemand von der Warteliste? Nur Anzahlen; ein Fehler hier darf die Absage nie scheitern lassen
  const waitlist = await previewFreedSlot(auth, input.id).catch(() => {
    console.error("[warteliste] Vorschau nach Absage fehlgeschlagen");
    return null;
  });
  return { ...res, waitlist };
}

export type AssignState = { error?: string; ok?: string } | undefined;

/** Termin (Kalender-Abo, Online-Buchung, KI-Telefon, eigener) manuell einer Patient:in zuordnen – nie automatisch. */
export async function assignPatientAction(_: AssignState, form: FormData): Promise<AssignState> {
  const auth = await requireAuth("appointments.write");
  const id = z.string().uuid().safeParse(form.get("appointmentId"));
  const patient = z.string().uuid().safeParse(form.get("patientId"));
  if (!id.success) return { error: "Termin fehlt." };
  if (!patient.success) return { error: "Bitte eine Patient:in wählen." };
  // Stand beim Öffnen der Seite (leer = noch niemand zugeordnet)
  const expected = z.union([z.literal(""), z.uuid()]).safeParse(form.get("expectedPatientId"));
  if (!expected.success) return { error: "Bitte die Seite neu laden und erneut zuordnen." };
  const res = await assignAppointmentPatient(auth, id.data, patient.data, { expectedPatientId: expected.data || null });
  if (!res.ok) return { error: res.error };
  revalidatePath("/kalender");
  revalidatePath("/heute");
  revalidatePath("/posteingang");
  revalidatePath(`/kalender/termin/${id.data}`);
  revalidatePath(`/kalender/zuordnen/${id.data}`);
  return { ok: res.prescriptionCleared ? "Termin zugeordnet. Die Verordnung der bisherigen Person wurde vom Termin gelöst." : "Termin zugeordnet." };
}

export type RescheduleState = { error?: string; conflict?: boolean; ok?: string } | undefined;

const rescheduleSchema = z.object({
  id: z.uuid("Termin nicht gefunden."),
  date: apptDate("Datum fehlt"),
  time: apptTime("Uhrzeit fehlt"),
  durationMin: z.coerce.number({ error: "Dauer bitte als Zahl (Minuten) angeben." }).int("Dauer bitte in ganzen Minuten.").min(5, "Dauer mindestens 5 Minuten").max(480, "Dauer höchstens 480 Minuten"),
  therapistId: z.uuid("Bitte Behandler:in wählen"),
  allowConflict: z.literal("1").optional(),
  // Stand beim Öffnen des Formulars: hat inzwischen jemand anders verschoben, gewinnt nicht still das letzte Fenster
  expectedStartsAt: z.iso.datetime(STALE_APPOINTMENT_MSG),
  expectedDurationMin: z.coerce.number({ error: STALE_APPOINTMENT_MSG }).int(STALE_APPOINTMENT_MSG),
  expectedTherapistId: z.uuid(STALE_APPOINTMENT_MSG).optional(),
});

/** Termin verschieben (nur in PodoHero geführte Termine – Doctolib/Kalender-Abo werden in der Quelle geändert). */
export async function rescheduleAppointmentAction(_: RescheduleState, form: FormData): Promise<RescheduleState> {
  const auth = await requireAuth("appointments.write");
  const parsed = rescheduleSchema.safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => v !== "")));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const d = parsed.data;
  const res = await rescheduleAppointment(auth, d.id, { startsAt: berlinToUtc(d.date, d.time), durationMin: d.durationMin, therapistId: d.therapistId, allowConflict: !!d.allowConflict, expected: { startsAt: new Date(d.expectedStartsAt), durationMin: d.expectedDurationMin, therapistId: d.expectedTherapistId ?? null } });
  if (!res.ok) return { error: res.error, conflict: res.conflict };
  revalidatePath("/kalender");
  revalidatePath("/heute");
  revalidatePath(`/kalender/termin/${d.id}`);
  redirect(`/kalender?datum=${d.date}`);
}

export type MoveResult = { ok: true } | { ok: false; error: string; conflict?: true };

/**
 * Kalender: Termin per Ziehen verschieben bzw. „Rückgängig“ (alte Zeit wiederherstellen). Gleiche Logik wie das
 * Formular „Datum und Uhrzeit ändern“ (rescheduleAppointment) – bei Überschneidung/Abwesenheit erst nach Bestätigung.
 */
export async function moveAppointmentAction(input: MoveInput): Promise<MoveResult> {
  const auth = await requireAuth("appointments.write");
  const res = await moveAppointment(auth, input);
  if (!res.ok) return res.conflict ? { ok: false, error: res.error, conflict: true } : { ok: false, error: res.error };
  revalidatePath("/kalender");
  revalidatePath("/heute");
  if (typeof input?.id === "string") revalidatePath(`/kalender/termin/${input.id}`);
  return { ok: true };
}

const modeSchema = z.object({
  mode: z.enum(["simple", "full"]),
  datum: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  ansicht: z.enum(["tag", "woche", "monat"]).optional(),
});

/** Kalenderansicht umschalten („Einfach“/„Vollständig“) und je Person merken (users.prefs.calendar). */
export async function setCalendarModeAction(form: FormData) {
  const auth = await requireAuth("appointments.read");
  const parsed = modeSchema.safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => v !== "")));
  if (!parsed.success) redirect("/kalender");
  const d = parsed.data;
  await saveCalendarMode(auth.user.id, d.mode);
  // Die einfache Ansicht kennt nur Tag/Woche – aus „Monat“ wird „Woche“
  const ansicht = d.mode === "simple" ? (d.ansicht === "woche" || d.ansicht === "monat" ? "woche" : undefined) : d.ansicht;
  const p = new URLSearchParams();
  if (d.datum) p.set("datum", d.datum);
  if (ansicht) p.set("ansicht", ansicht);
  revalidatePath("/kalender");
  redirect(`/kalender${p.size ? `?${p}` : ""}`);
}

const optionsNavSchema = z.object({
  mode: z.enum(["simple", "full"]),
  datum: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  ansicht: z.enum(["tag", "woche", "monat"]).optional(),
  modus: z.enum(["einfach", "voll"]).optional(),
});

/**
 * Anzeige-Optionen des Kalenders (Feiertage, Schulferien, Wochenende …) je Person merken.
 * Nur Anzeige – keine Auswirkung auf Buchung oder Verfügbarkeit. Im Support-Modus wird nichts gespeichert:
 * die Auswahl wird dann nur als URL-Parameter weitergegeben.
 */
export async function saveCalendarOptionsAction(form: FormData) {
  const auth = await requireAuth("appointments.read");
  const entries: Record<string, string | string[]> = {};
  for (const k of new Set(form.keys())) {
    const all = form.getAll(k).filter((v): v is string => typeof v === "string");
    entries[k] = all.length > 1 ? all : (all[0] ?? "");
  }
  const one = (k: string) => (Array.isArray(entries[k]) ? (entries[k] as string[]).at(-1) : (entries[k] as string | undefined)) || undefined;
  const nav = optionsNavSchema.safeParse({ mode: one("mode"), datum: one("datum"), ansicht: one("ansicht"), modus: one("modus") });
  if (!nav.success) redirect("/kalender");
  const { mode, datum, ansicht, modus } = nav.data;
  const p = new URLSearchParams();
  if (datum) p.set("datum", datum);
  if (ansicht) p.set("ansicht", ansicht);
  if (modus) p.set("modus", modus);
  if (auth.support) {
    // Support-Modus: nichts speichern, Auswahl nur in der Adresse
    redirect(`/kalender?${p}${one("reset") ? "" : keepOptionParams(entries)}`);
  }
  const submitted = parseOptionParams(entries);
  // Behandler:innen-Filter: „beh_alle“ = im Formular angebotene Personen, „beh“ = davon angezeigte
  const list = (k: string) => sanitizeIdList(Array.isArray(entries[k]) ? entries[k] : entries[k] ? [entries[k]] : []);
  const offered = list("beh_alle");
  const shown = new Set(list("beh"));
  await saveCalendarOptions(auth.user.id, (prev) => {
    if (one("reset")) return null;
    const overrides = offered.length
      ? { ...submitted, hiddenTherapists: [...(prev.hiddenTherapists ?? []).filter((id) => !offered.includes(id)), ...offered.filter((id) => !shown.has(id))] }
      : submitted;
    return toStoredOptions(mode, resolveCalendarOptions(mode, prev, overrides), prev);
  });
  revalidatePath("/kalender");
  redirect(`/kalender${p.size ? `?${p}` : ""}`);
}

const slotSchema = z.object({
  slotMin: z.coerce.number().refine(isSlotStep),
  // aus der einfachen Ansicht: zugleich in die vollständige Ansicht (Zeitachse) wechseln
  mode: z.literal("full").optional(),
});

/**
 * Raster der Zeitachse aus der Kalender-Werkzeugleiste (Auswahl „Raster“) – dieselbe persönliche Einstellung wie unter
 * Einstellungen → Kalender, dieselbe Rechteprüfung (canSetCalendarSlot: nicht im Support-Modus).
 */
export async function setCalendarSlotAction(form: FormData) {
  const auth = await requireAuth("appointments.read");
  const parsed = slotSchema.safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => v !== "")));
  // zurück zur aktuellen Kalenderansicht – nur /kalender samt Query (kein offener Redirect), sonst /kalender
  const back = calendarBackTarget(form.get("back"));
  if (parsed.success && canSetCalendarSlot(auth)) {
    await saveCalendarSlot(auth.user.id, parsed.data.slotMin as SlotStep);
    if (parsed.data.mode) await saveCalendarMode(auth.user.id, "full");
    revalidatePath("/kalender");
    revalidatePath("/einstellungen/kalender");
  }
  redirect(back);
}
