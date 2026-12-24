"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { withOrg } from "@/db";
import { patients } from "@/db/schema";
import { audit } from "@/lib/audit";
import { archivePatient } from "@/server/patient-archive";
import { requireAuth } from "@/lib/auth/session";
import { recordConsent } from "@/server/consents";
import { deletePatient, erasePatientContact, PatientDeletionError } from "@/server/patient-deletion";
import { findDuplicates, insertPatient, parseBirthDate, patientInput, patientUpdate, toPatientValues } from "@/server/patients";
import { markPatientDeceased, undoPatientDeceased } from "@/server/patient-deceased";
import { offerFreedSlotSafe } from "@/server/waitlist";
import { UUID } from "@/server/patient-route";
import { fieldErrorsOf } from "@/lib/form-fields";

export type PatientFormState = { error?: string; /** Meldung je Feld (Anzeige direkt am Feld) */ fieldErrors?: Record<string, string>; duplicates?: { id: string; number: number; name: string }[] } | undefined;

const NOT_FOUND = "Patient:in nicht gefunden.";

export async function savePatientAction(_: PatientFormState, form: FormData): Promise<PatientFormState> {
  const auth = await requireAuth("patients.write");
  const raw = Object.fromEntries(form);
  raw.birthDate = parseBirthDate(form.get("birthDate"));
  const parsed = patientInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen.", fieldErrors: fieldErrorsOf(parsed.error) };
  const id = String(form.get("id") ?? "") || null;
  const org = auth.organization.id;
  const values = toPatientValues(parsed.data);
  // Gesundheitsangaben nur mit medizinischem Schreibrecht und nur, wenn das Formular den Risiko-Teil hatte
  const risks = auth.can("medical.write") && form.get("risks") === "1";

  if (!id && form.get("ignoreDuplicates") !== "1") {
    const dups = await findDuplicates(org, values);
    if (dups.length) {
      return {
        error: "Möglicherweise gibt es diese Person schon. Bitte prüfen oder trotzdem anlegen.",
        duplicates: dups.map((d) => ({ id: d.id, number: d.number, name: [d.firstName, d.lastName].filter(Boolean).join(" ") + (d.archived ? " (archiviert)" : "") })),
      };
    }
  }

  let savedId = id;
  if (id) {
    const updated = UUID.test(id)
      ? await withOrg(org, (tx) =>
          tx.update(patients).set(patientUpdate(values, risks)).where(and(eq(patients.organizationId, org), eq(patients.id, id))).returning({ id: patients.id }),
        )
      : [];
    if (!updated.length) return { error: NOT_FOUND };
    await audit({ organizationId: org, userId: auth.user.id, action: "patient.update", entity: "patient", entityId: id });
  } else {
    // Patientennummern lückenlos und ohne Kollision vergeben (gleiche Sperre wie Import/Buchung) – siehe insertPatient
    const row = await insertPatient(org, risks ? values : { ...values, riskFlags: {} });
    if (!row.ok) return { error: row.error };
    savedId = row.id;
    await audit({ organizationId: org, userId: auth.user.id, action: "patient.create", entity: "patient", entityId: row.id });
  }
  revalidatePath("/kunden");
  redirect(`/kunden/${savedId}`);
}

export async function recordConsentAction(_: DeletionState, form: FormData): Promise<DeletionState> {
  const auth = await requireAuth("patients.write");
  const org = auth.organization.id;
  const patientId = String(form.get("patientId"));
  const type = String(form.get("type"));
  const granted = form.get("granted") === "1";
  const res = await recordConsent(org, { patientId, type, granted, via: String(form.get("via") ?? "praxis"), recordedBy: auth.user.id });
  if (!res.ok) return { error: res.error };
  await audit({ organizationId: org, userId: auth.user.id, action: "consent.record", entity: "patient", entityId: patientId, meta: { type, granted } });
  revalidatePath(`/kunden/${patientId}`);
  return undefined;
}

export async function archivePatientAction(form: FormData): Promise<DeletionState> {
  const auth = await requireAuth("patients.write");
  // Archivieren statt Löschen: Aufbewahrungspflicht 10 Jahre (§ 630f BGB). Gesperrt, solange künftige Termine
  // bestehen – die Meldung nennt sie (src/server/patient-archive.ts).
  // Als Rückgabe, nicht als Ausnahme: geworfene Meldungen zeigt Next in Produktion nur als allgemeine Fehlerseite.
  const res = await archivePatient(auth, String(form.get("id")));
  if (!res.ok) return { error: res.error };
  redirect("/kunden");
}

export type DeletionState = { error?: string; ok?: string } | undefined;

/** Patient:in vollständig löschen (Gesamt-Review H3) – nur ohne aufbewahrungspflichtige Daten, Bestätigung per Patientennummer. */
export async function deletePatientAction(_: DeletionState, form: FormData): Promise<DeletionState> {
  const auth = await requireAuth("users.manage");
  const id = String(form.get("id") ?? "");
  if (!UUID.test(id)) return { error: NOT_FOUND };
  const [p] = await withOrg(auth.organization.id, (tx) =>
    tx.select({ number: patients.number }).from(patients).where(and(eq(patients.organizationId, auth.organization.id), eq(patients.id, id))),
  );
  if (!p) return { error: NOT_FOUND };
  if (String(form.get("confirm") ?? "").trim().replace(/^#/, "") !== String(p.number)) return { error: `Zur Bestätigung bitte die Patientennummer ${p.number} eintragen.` };
  try {
    await deletePatient(auth, id);
  } catch (e) {
    if (e instanceof PatientDeletionError) return { error: e.message };
    throw e;
  }
  revalidatePath("/kunden");
  redirect("/kunden");
}

/** Kontaktdaten löschen und Marketing widerrufen, wenn die Akte aufbewahrt werden muss (Gesamt-Review H3). */
export async function erasePatientContactAction(_: DeletionState, form: FormData): Promise<DeletionState> {
  const auth = await requireAuth("users.manage");
  const id = String(form.get("id") ?? "");
  if (!UUID.test(id)) return { error: NOT_FOUND };
  if (form.get("confirm") !== "on") return { error: "Bitte bestätigen." };
  try {
    const r = await erasePatientContact(auth, id);
    revalidatePath(`/kunden/${id}`);
    return { ok: `Kontaktdaten gelöscht, ${r.revoked} Einwilligung(en) widerrufen, ${r.photos} Marketing-Foto(s) gelöscht. Die Akte bleibt bis zum Fristende archiviert.` };
  } catch (e) {
    if (e instanceof PatientDeletionError) return { error: e.message };
    throw e;
  }
}

export type DeceasedState = { error?: string; ok?: string } | undefined;

/** „Patient:in verstorben“ markieren – optional mit Sterbedatum; künftige Termine nur nach Bestätigung absagen. */
export async function markDeceasedAction(_: DeceasedState, form: FormData): Promise<DeceasedState> {
  const auth = await requireAuth("patients.write");
  const id = String(form.get("id") ?? "");
  if (form.get("confirm") !== "on") return { error: "Bitte bestätigen." };
  const res = await markPatientDeceased(auth, id, { date: String(form.get("deathDate") ?? ""), cancelFuture: form.get("cancelFuture") === "on" });
  if (!res.ok) return { error: res.error };
  // frei gewordene Termine wie bei jeder Absage der Warteliste anbieten
  for (const appointmentId of res.cancelled) after(() => offerFreedSlotSafe(auth.organization.id, appointmentId));
  revalidatePath(`/kunden/${id}`);
  revalidatePath("/kunden");
  revalidatePath("/kalender");
  revalidatePath("/heute");
  const parts = ["Als verstorben markiert."];
  if (res.cancelled.length) parts.push(`${res.cancelled.length} Termin(e) abgesagt.`);
  if (res.feedRemaining) parts.push(`${res.feedRemaining} Termin(e) aus dem Kalender-Abo bitte in der Quelle (z. B. Doctolib) absagen.`);
  return { ok: parts.join(" ") };
}

/** Markierung zurücknehmen (Fehleingabe) – protokolliert. */
export async function undoDeceasedAction(_: DeceasedState, form: FormData): Promise<DeceasedState> {
  const auth = await requireAuth("patients.write");
  const id = String(form.get("id") ?? "");
  if (form.get("confirm") !== "on") return { error: "Bitte bestätigen." };
  const res = await undoPatientDeceased(auth, id, String(form.get("reason") ?? ""));
  if (!res.ok) return { error: res.error };
  revalidatePath(`/kunden/${id}`);
  revalidatePath("/kunden");
  return { ok: "Markierung zurückgenommen." };
}
