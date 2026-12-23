import "server-only";
import { futureAppointmentsBlock, resolveWaitlistEntries } from "./patient-archive";
import { lockBooking } from "./portal-booking";
import { and, count, desc, eq, inArray, isNotNull, isNull, max, sql } from "drizzle-orm";
import { withOrg } from "@/db";
import { anamneses, consents, gkvDeductions, invoices, media, patientLinks, patients, paymentReceipts, payments, prescriptionCorrections, prescriptions, therapyReports, treatmentRecords, waitlist } from "@/db/schema";
import { audit } from "@/lib/audit";
import type { AuthContext } from "@/lib/auth/session";
import { ERASABLE_CONSENTS, retentionDecision, type RetentionDecision, type RetentionFacts } from "@/lib/patient-retention";
import { discardStored } from "@/lib/storage";

/**
 * „Patient:in löschen“ (Gesamt-Review H3, Art. 17 DSGVO) – nur Inhaber:in, nie im Support-Modus.
 * - Ohne aufbewahrungspflichtige Daten: vollständige Löschung über die DB-Funktion podo_delete_patient
 *   (prüft die Fristen-Daten selbst noch einmal, löscht Einwilligungen/Medien ohne Behandlungsbezug mit).
 * - Mit Dokumentation/Rechnungen: Löschung gesperrt; angeboten wird das Löschen der Kontaktdaten,
 *   Widerruf aller Marketing-/Kanal-Einwilligungen, Löschen der Marketing-Fotos und Archivierung.
 */
export class PatientDeletionError extends Error {}

function assertOwner(auth: AuthContext) {
  if (auth.support || auth.role !== "owner") throw new PatientDeletionError("Nur Inhaber:innen können Patient:innen löschen.");
}

export async function retentionFacts(org: string, patientId: string): Promise<(RetentionFacts & { number: number; contactErasedAt: Date | null }) | null> {
  return withOrg(org, async (tx) => {
    const [p] = await tx.select({ number: patients.number, contactErasedAt: patients.contactErasedAt }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
    if (!p) return null;
    const [r] = await tx.select({ at: max(treatmentRecords.treatedAt) }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.patientId, patientId)));
    // Therapiebericht (GKV Paket B) = medizinische Dokumentation wie ein Behandlungseintrag – dieselbe Prüfung in podo_delete_patient (0065)
    const [tr] = await tx.select({ at: max(therapyReports.createdAt) }).from(therapyReports).where(and(eq(therapyReports.organizationId, org), eq(therapyReports.patientId, patientId)));
    const [a] = await tx.select({ at: max(anamneses.createdAt) }).from(anamneses).where(and(eq(anamneses.organizationId, org), eq(anamneses.patientId, patientId)));
    const [m] = await tx.select({ n: count() }).from(media).where(and(eq(media.organizationId, org), eq(media.patientId, patientId), isNotNull(media.recordId)));
    const [i] = await tx
      .select({ at: sql<string | null>`max(coalesce(${invoices.issuedAt}::timestamptz, ${invoices.createdAt}))` })
      .from(invoices)
      .where(and(eq(invoices.organizationId, org), eq(invoices.patientId, patientId)));
    // Zahlungsbelege (Kassenbelege nach Ausstellung) sind eigene Buchungsbelege: ihre Frist läuft ab ihrem Jahr
    const [pr] = await tx
      .select({ at: max(paymentReceipts.issuedAt) })
      .from(paymentReceipts)
      .innerJoin(invoices, eq(invoices.id, paymentReceipts.invoiceId))
      .where(and(eq(paymentReceipts.organizationId, org), eq(invoices.patientId, patientId)));
    const lastDocs = [i?.at ? new Date(i.at) : null, pr?.at ? new Date(pr.at) : null].filter((d): d is Date => !!d);
    // Kassenvorgänge (Bar/Karte/Gutschein) sind Kassen-Einzelaufzeichnungen (10 Jahre)
    const [rp] = await tx
      .select({ at: max(payments.paidAt) })
      .from(payments)
      .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
      .where(and(eq(payments.organizationId, org), eq(invoices.patientId, patientId), inArray(payments.method, ["cash", "card", "voucher"])));
    // GKV: abgerechnete Verordnung / erhaltene Zuzahlung (AppSec N1) – dieselbe Prüfung in podo_delete_patient (0062)
    const [gkv] = await tx
      .select({ at: sql<string | null>`max(greatest(${prescriptions.billedAt}, ${prescriptions.copaymentPaidAt}))` })
      .from(prescriptions)
      .where(and(eq(prescriptions.organizationId, org), eq(prescriptions.patientId, patientId)));
    // Absetzungen/Korrekturvermerke (GKV Paket C) = Rückmeldungen der Kasse zur Abrechnung – dieselbe Prüfung in podo_delete_patient (0066)
    const [ded] = await tx.select({ at: max(gkvDeductions.createdAt) }).from(gkvDeductions).where(and(eq(gkvDeductions.organizationId, org), eq(gkvDeductions.patientId, patientId)));
    const [cor] = await tx.select({ at: max(prescriptionCorrections.createdAt) }).from(prescriptionCorrections).where(and(eq(prescriptionCorrections.organizationId, org), eq(prescriptionCorrections.patientId, patientId)));
    const gkvDates = [gkv?.at ? new Date(gkv.at) : null, ded?.at ?? null, cor?.at ?? null].filter((d): d is Date => !!d);
    return {
      number: p.number,
      contactErasedAt: p.contactErasedAt,
      lastTreatmentAt: [r?.at, tr?.at].filter((d): d is Date => !!d).sort((x, y) => y.getTime() - x.getTime())[0] ?? null,
      lastAnamnesisAt: a?.at ?? null,
      recordMediaCount: Number(m?.n ?? 0),
      lastInvoiceAt: lastDocs.length ? new Date(Math.max(...lastDocs.map((d) => d.getTime()))) : null,
      lastRegisterPaymentAt: rp?.at ? new Date(rp.at) : null,
      lastPrescriptionBillingAt: gkvDates.length ? new Date(Math.max(...gkvDates.map((d) => d.getTime()))) : null,
    };
  });
}

export async function deletionStatus(auth: AuthContext, patientId: string): Promise<(RetentionDecision & { contactErasedAt: Date | null }) | null> {
  const f = await retentionFacts(auth.organization.id, patientId);
  return f ? { ...retentionDecision(f), contactErasedAt: f.contactErasedAt } : null;
}

/** Vollständige Löschung – nur ohne aufbewahrungspflichtige Daten. */
export async function deletePatient(auth: AuthContext, patientId: string): Promise<void> {
  assertOwner(auth);
  const org = auth.organization.id;
  const facts = await retentionFacts(org, patientId);
  if (!facts) throw new PatientDeletionError("Patient:in nicht gefunden.");
  if (retentionDecision(facts).mode !== "delete") throw new PatientDeletionError("Es gibt aufbewahrungspflichtige Unterlagen – nur die Kontaktdaten können gelöscht werden.");
  const keys = await withOrg(org, async (tx) => {
    const files = await tx.select({ key: media.storageKey }).from(media).where(and(eq(media.organizationId, org), eq(media.patientId, patientId)));
    // Die DB-Funktion prüft die Aufbewahrung im selben Snapshot erneut (keine Lücke zwischen Prüfung und Löschung)
    const r = await tx.execute(sql`select podo_delete_patient(${patientId}::uuid) as ok`);
    if (!(r.rows[0] as { ok?: boolean } | undefined)?.ok) throw new PatientDeletionError("Patient:in nicht gefunden.");
    return files.map((f) => f.key);
  });
  for (const k of keys) await discardStored(k).catch(() => undefined);
  await audit({ organizationId: org, userId: auth.user.id, action: "patient.deleted", entity: "patient", entityId: patientId, meta: { number: facts.number, files: keys.length } });
}

/** Kontaktdaten löschen, Marketing widerrufen, Marketing-Fotos löschen, archivieren – Akte bleibt bis Fristende. */
export async function erasePatientContact(auth: AuthContext, patientId: string): Promise<{ revoked: number; photos: number }> {
  assertOwner(auth);
  const org = auth.organization.id;
  const res = await withOrg(org, async (tx) => {
    // Buchungssperre zuerst (wie Archivieren/„Verstorben“): parallel angelegte künftige Termine werden gesehen
    await lockBooking(tx, org);
    const [p] = await tx.select({ id: patients.id }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId))).for("update");
    if (!p) return null;
    // archiviert die Person → gleiche Sperre wie beim Archivieren: erst künftige Termine absagen/verschieben (L-10)
    const block = await futureAppointmentsBlock(tx, org, patientId);
    if (block) throw new PatientDeletionError(block.replace(/^Archivieren nicht möglich/, "Kontaktdaten löschen nicht möglich"));
    await resolveWaitlistEntries(tx, org, patientId);
    await tx
      .update(patients)
      .set({
        phoneMobile: null,
        phoneLandline: null,
        email: null,
        street: null,
        preferredChannel: "none",
        visitIntervalWeeks: null,
        notes: null,
        // Zusatzangaben löschen – nur die Markierung „verstorben“ bleibt erhalten (sonst bekäme die Akte wieder Erinnerungen o. Ä.)
        extra: sql`case when ${patients.extra} ? 'deceased' then jsonb_build_object('deceased', ${patients.extra} -> 'deceased') else '{}'::jsonb end`,
        archivedAt: sql`coalesce(${patients.archivedAt}, now())`,
        contactErasedAt: new Date(),
      })
      .where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
    // Letzter Stand je Einwilligungsart: erteilte werden widerrufen (append-only → neuer Eintrag)
    const rows = await tx
      .select({ type: consents.type, granted: consents.granted })
      .from(consents)
      .where(and(eq(consents.organizationId, org), eq(consents.patientId, patientId), inArray(consents.type, [...ERASABLE_CONSENTS])))
      .orderBy(desc(consents.recordedAt));
    const latest = new Map<string, boolean>();
    for (const r of rows) if (!latest.has(r.type)) latest.set(r.type, r.granted);
    const revoke = [...latest].filter(([, g]) => g).map(([t]) => t as (typeof ERASABLE_CONSENTS)[number]);
    if (revoke.length) {
      await tx.insert(consents).values(revoke.map((type) => ({ organizationId: org, patientId, type, granted: false, via: "loeschung", recordedBy: auth.user.id })));
    }
    // Marketing-Fotos sind keine Dokumentation → Datei löschen, Eintrag als gelöscht markieren
    const photos = await tx
      .update(media)
      .set({ deletedAt: new Date() })
      .where(and(eq(media.organizationId, org), eq(media.patientId, patientId), eq(media.purpose, "marketing"), isNull(media.recordId), isNull(media.deletedAt)))
      .returning({ key: media.storageKey });
    await tx.delete(patientLinks).where(and(eq(patientLinks.organizationId, org), eq(patientLinks.patientId, patientId)));
    await tx.delete(waitlist).where(and(eq(waitlist.organizationId, org), eq(waitlist.patientId, patientId)));
    return { revoked: revoke.length, keys: photos.map((x) => x.key) };
  });
  if (!res) throw new PatientDeletionError("Patient:in nicht gefunden.");
  for (const k of res.keys) await discardStored(k).catch(() => undefined);
  await audit({ organizationId: org, userId: auth.user.id, action: "patient.contact_erased", entity: "patient", entityId: patientId, meta: { revokedConsents: res.revoked, marketingPhotos: res.keys.length } });
  return { revoked: res.revoked, photos: res.keys.length };
}
