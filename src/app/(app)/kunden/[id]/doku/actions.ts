"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { withOrg } from "@/db";
import { braceEpisodes, media, recordAddenda, treatmentRecords, type FootPoint } from "@/db/schema";
import { audit } from "@/lib/audit";
import { readPrivateAck } from "@/lib/private-ack";
import { requireAuth } from "@/lib/auth/session";
import { gkvGuard } from "@/lib/features";
import { parseFootPoints } from "@/lib/foot3d-schema";
import { chainHash, formInputHash } from "@/lib/records";
import { BRACE_RULES_VERSION, braceEndProblem, checkBracePhotos, type BraceAction } from "@/lib/rules/brace";
import { RecordInputError, checkTreatmentRefs, insertTreatmentRecord, lockPatientChain, recordAuditMeta, savedAttempt, type SavedTreatment } from "@/server/records";
import type { ConfirmDocument } from "@/components/private-documents-confirm";
import { linkRecordToPrescription } from "@/server/record-prescription";
import { SignatureError, auditSignature, cleanupSignatureFiles, insertSignature, prepareSignature, signatureFields, type PendingSignatureFiles } from "@/server/signatures";
import { berlinDateIso } from "@/lib/format";
import { isIsoDay } from "@/lib/treatment-date";

/** `deviationText`: Frequenzabweichung ohne Begründung → Formular zeigt das Begründungsfeld (PR #111 C5) */
export type DokuFormState = { error?: string; deviationText?: string | null } | undefined;

const text = z.string().trim().max(5000).optional().transform((v) => (v ? v : null));

const schema = z.object({
  /** Kennung je geöffnetem Formular = ID des Eintrags: erneutes Senden nach einem Verbindungsabbruch legt nichts doppelt an */
  recordId: z.string().uuid().optional(),
  patientId: z.string().uuid(),
  appointmentId: z.string().uuid().optional(),
  /** „– ohne Termin –“ ausdrücklich gewählt */
  withoutAppointment: z.literal("1").optional(),
  prescriptionId: z.string().uuid().optional(),
  /** Behandlungstag (JJJJ-MM-TT); Grenzen prüft insertTreatmentRecord (src/lib/treatment-date.ts) */
  treatedOn: z.string().refine(isIsoDay, "Bitte ein gültiges Behandlungsdatum angeben.").optional(),
  frequencyDeviationNote: z.string().trim().max(500).optional().transform((v) => v || null),
  findings: text,
  servicesText: text,
  material: text,
  reaction: text,
  recommendation: text,
  sterileBatchCode: z.string().trim().max(80).optional().transform((v) => v || null),
  missingPhotoReason: text,
  braceAction: z.enum(["none", "set", "check", "complication", "remove"]).default("none"),
  braceEpisodeId: z.string().uuid().optional(),
  braceSide: z.enum(["left", "right"]).optional(),
  braceToe: z.coerce.number().int().min(1).max(5).optional(),
  braceStage: z.string().optional(),
  braceType: z.string().trim().max(200).optional(),
  braceChange: z.string().trim().max(500).optional(),
  aiAssisted: z.string().optional(),
  confirm: z.literal("on", { message: "Bitte die Prüfung bestätigen." }),
});

export async function saveTreatmentAction(_: DokuFormState, form: FormData): Promise<DokuFormState> {
  const auth = await requireAuth("medical.write");
  const org = auth.organization.id;
  const parsed = schema.safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => v !== "")));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const d = parsed.data;
  if (d.prescriptionId) {
    const blocked = gkvGuard(auth.organization, "verordnungen");
    if (blocked) return blocked;
  }
  const inputHash = formInputHash(form, ["recordId", "confirm"]);
  let footPoints: FootPoint[] = [];
  let mediaIds: string[] = [];
  try {
    footPoints = parseFootPoints(String(form.get("footPoints") ?? "[]"));
    mediaIds = z.array(z.string().uuid()).parse(JSON.parse(String(form.get("mediaIds") ?? "[]")));
  } catch {
    return { error: "Fußschema oder Fotos konnten nicht gelesen werden." };
  }
  if (!d.findings && !d.servicesText && footPoints.length === 0) {
    return { error: "Bitte mindestens Befund oder durchgeführte Behandlung eintragen." };
  }
  // Unterschrift der versicherten Person (Leistungsnachweis, nur bei Behandlung auf Verordnung) – optional
  const sigFields = signatureFields.safeParse(Object.fromEntries([...form.entries()].filter(([k, v]) => v !== "" && ["signatureData", "signerName", "signerRole", "paperSigned"].includes(k))));
  if (!sigFields.success) return { error: sigFields.error.issues[0]?.message ?? "Unterschrift prüfen." };
  const signature = d.prescriptionId ? prepareSignature(sigFields.data) : null;
  if (signature && "error" in signature) return { error: signature.error };
  const pendingFiles: PendingSignatureFiles = [];
  let savedSignature: { id: string; prescriptionId: string } | null = null;

  const ctx = { org, userId: auth.user.id, role: auth.role };
  let recordId: SavedTreatment | { error: string } | { existing: string };
  try {
    recordId = await withOrg(org, async (tx) => {
      await lockPatientChain(tx, d.patientId);
      if (d.recordId) {
        const before = await savedAttempt(tx, ctx, { recordId: d.recordId, patientId: d.patientId, inputHash, prescriptionId: d.prescriptionId });
        if (before) return before;
      }
      const refError = await checkTreatmentRefs(tx, ctx, { patientId: d.patientId, appointmentId: d.appointmentId, prescriptionId: d.prescriptionId, treatedOn: d.treatedOn });
      if (refError) return { error: refError } as const;
      if (d.braceEpisodeId) {
        const [b] = await tx.select({ startedAt: braceEpisodes.startedAt }).from(braceEpisodes).where(and(eq(braceEpisodes.organizationId, org), eq(braceEpisodes.id, d.braceEpisodeId), eq(braceEpisodes.patientId, d.patientId)));
        if (!b) return { error: "Die Spangen-Episode gehört nicht zu diesem Patienten." } as const;
        const endProblem = d.braceAction === "remove" ? braceEndProblem(b.startedAt, d.treatedOn ?? berlinDateIso()) : null;
        if (endProblem) return { error: endProblem } as const;
      }
      const photos = mediaIds.length
        ? await tx.select({ id: media.id, purpose: media.purpose }).from(media).where(and(eq(media.organizationId, org), eq(media.patientId, d.patientId), inArray(media.id, mediaIds), isNull(media.recordId), eq(media.uploadedBy, auth.user.id)))
        : [];
      const brace = checkBracePhotos(d.braceAction as BraceAction, photos.map((x) => x.purpose), d.missingPhotoReason);
      if (!brace.ok) return { error: "Für diesen Spangen-Schritt fehlt das Pflichtfoto. Bitte aufnehmen oder begründen." } as const;
      if (d.braceAction === "check" && d.braceChange && d.braceChange.length < 10) {
        return { error: "Bei einem Spangenwechsel bitte neuen Typ UND Begründung angeben." } as const;
      }

      // Spangen-Episode pflegen
      let braceEpisodeId = d.braceEpisodeId ?? null;
      if (d.braceAction === "set") {
        if (!d.braceSide || !d.braceToe || !d.braceType) return { error: "Bitte Seite, Zehe und Spangentyp angeben." } as const;
        const [ep] = await tx
          .insert(braceEpisodes)
          .values({ organizationId: org, patientId: d.patientId, side: d.braceSide, toe: d.braceToe, stage: d.braceStage, braceType: d.braceType, startedAt: d.treatedOn ?? berlinDateIso() })
          .returning({ id: braceEpisodes.id });
        braceEpisodeId = ep.id;
      } else if (braceEpisodeId && d.braceAction === "remove") {
        await tx.update(braceEpisodes).set({ status: "completed", endedAt: d.treatedOn ?? berlinDateIso() }).where(and(eq(braceEpisodes.organizationId, org), eq(braceEpisodes.id, braceEpisodeId), eq(braceEpisodes.patientId, d.patientId)));
      } else if (braceEpisodeId && d.braceChange) {
        await tx.update(braceEpisodes).set({ braceType: d.braceChange }).where(and(eq(braceEpisodes.organizationId, org), eq(braceEpisodes.id, braceEpisodeId), eq(braceEpisodes.patientId, d.patientId)));
      }

      const rec = await insertTreatmentRecord(tx, ctx, {
        id: d.recordId,
        patientId: d.patientId,
        appointmentId: d.appointmentId ?? null,
        withoutAppointment: d.withoutAppointment === "1",
        prescriptionId: d.prescriptionId ?? null,
        treatedOn: d.treatedOn ?? null,
        frequencyDeviationNote: d.frequencyDeviationNote,
        findings: d.findings,
        servicesText: d.servicesText,
        material: d.material,
        sterileBatchCode: d.sterileBatchCode,
        reaction: d.reaction,
        recommendation: d.recommendation,
        footPoints,
        structured: {
          braceAction: d.braceAction,
          braceChange: d.braceChange ?? null,
          braceRulesVersion: BRACE_RULES_VERSION,
          braceEpisodeId,
          mediaIds: photos.map((x) => x.id),
          ...(d.recordId ? { inputHash } : {}),
        },
        missingPhotoReason: brace.missing ? d.missingPhotoReason : null,
        aiAssisted: d.aiAssisted === "1",
      });
      if (photos.length) {
        await tx.update(media).set({ recordId: rec.id, braceEpisodeId }).where(and(eq(media.organizationId, org), inArray(media.id, photos.map((x) => x.id))));
      }
      if (signature) savedSignature = await insertSignature(tx, ctx, { recordId: rec.id, patientId: d.patientId }, signature, pendingFiles);
      return rec;
    });
  } catch (e) {
    await cleanupSignatureFiles(pendingFiles);
    // fachlicher Fehler → Transaktion (inkl. Spangen-Episode) wurde zurückgerollt
    if (e instanceof RecordInputError) return { error: e.message, deviationText: e.deviationText };
    if (e instanceof SignatureError) return { error: e.message };
    throw e;
  }
  if ("error" in recordId) {
    await cleanupSignatureFiles(pendingFiles);
    return { error: recordId.error };
  }
  // „replace“: „Zurück“ führt danach nicht mehrfach auf das leere Formular (zusätzlicher Verlaufseintrag, src/lib/unsaved.ts)
  if ("existing" in recordId) redirect(`/kunden/${d.patientId}/doku/${recordId.existing}?gespeichert=1`, "replace");
  await audit({ organizationId: org, userId: auth.user.id, action: "record.create", entity: "treatment_record", entityId: recordId.id, meta: { patientId: d.patientId, prescriptionId: d.prescriptionId ?? null, ...recordAuditMeta(recordId) } });
  if (savedSignature && signature) await auditSignature(org, auth.user.id, savedSignature, recordId.id, signature.kind, signature.signerRole, false);
  if (d.prescriptionId) revalidatePath(`/kunden/${d.patientId}/verordnungen`);
  revalidatePath(`/kunden/${d.patientId}`);
  redirect(`/kunden/${d.patientId}/doku/${recordId.id}?gespeichert=1${recordId.appointmentNotLinked ? `&ohneTermin=${recordId.appointmentNotLinked.id}` : ""}`, "replace");
}

export type AddendumState = { error?: string; ok?: string } | undefined;

/** Nachtrag bzw. Gegenzeichnung zu einem Eintrag */
export async function addAddendumAction(_: AddendumState, form: FormData): Promise<AddendumState> {
  const auth = await requireAuth("medical.write");
  const org = auth.organization.id;
  const ids = z.object({ recordId: z.uuid(), patientId: z.uuid() }).safeParse({ recordId: form.get("recordId"), patientId: form.get("patientId") });
  if (!ids.success) return { error: "Eintrag nicht gefunden." };
  const { recordId, patientId } = ids.data;
  const text = z.string().trim().min(3, "Bitte einen Text mit mindestens 3 Zeichen eingeben.").max(5000, "Text zu lang (höchstens 5.000 Zeichen).").safeParse(form.get("text") ?? "");
  if (!text.success) return { error: text.error.issues[0]?.message };
  const body = text.data;
  const kind = form.get("kind") === "countersign" ? "countersign" : "addendum";
  const problem = await withOrg(org, async (tx): Promise<string | null> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"add:" + recordId}))`);
    const [rec] = await tx
      .select({ hash: treatmentRecords.hash, authorId: treatmentRecords.authorId, countersignRequired: treatmentRecords.countersignRequired })
      .from(treatmentRecords)
      .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.id, recordId), eq(treatmentRecords.patientId, patientId)));
    if (!rec) return "Eintrag nicht gefunden.";
    if (kind === "countersign") {
      // Gegenzeichnung nur durch Inhaber:in/Podolog:in, nicht durch die Autorin/den Autor selbst
      if (!(auth.role === "owner" || auth.role === "therapist")) return "Keine Berechtigung zur Gegenzeichnung.";
      if (rec.authorId === auth.user.id) return "Eigene Einträge können nicht gegengezeichnet werden.";
      if (!rec.countersignRequired) return "Dieser Eintrag braucht keine Gegenzeichnung.";
    }
    const [prev] = await tx.select({ hash: recordAddenda.hash }).from(recordAddenda).where(and(eq(recordAddenda.organizationId, org), eq(recordAddenda.recordId, recordId))).orderBy(desc(recordAddenda.createdAt)).limit(1);
    const prevHash = prev?.hash ?? rec.hash;
    const createdAt = new Date();
    // gehasht wird exakt der gespeicherte Zeitstempel → später reproduzierbar
    const content = { recordId, authorId: auth.user.id, kind, text: body, at: createdAt.toISOString() };
    await tx.insert(recordAddenda).values({ organizationId: org, recordId, authorId: auth.user.id, kind, text: body, createdAt, prevHash, hash: chainHash(prevHash, content) });
    return null;
  });
  if (problem) return { error: problem };
  await audit({ organizationId: org, userId: auth.user.id, action: `record.${kind}`, entity: "treatment_record", entityId: recordId });
  revalidatePath(`/kunden/${patientId}/doku/${recordId}`);
  return { ok: kind === "countersign" ? "Gegengezeichnet." : "Nachtrag gespeichert." };
}

export type LinkState = { error?: string; deviationText?: string | null; confirm?: ConfirmDocument[] } | undefined;

/** Behandlung ohne Verordnung nachträglich zuordnen (src/server/record-prescription.ts) */
export async function linkPrescriptionAction(_: LinkState, form: FormData): Promise<LinkState> {
  const auth = await requireAuth("medical.write");
  const text = (k: string) => String(form.get(k) ?? "");
  const ack = readPrivateAck(form);
  if ("error" in ack) return { error: ack.error };
  const input = { recordId: text("recordId"), patientId: text("patientId"), prescriptionId: text("prescriptionId"), note: text("note"), frequencyDeviationNote: text("frequencyDeviationNote") || null, privateAck: ack.keys };
  const res = await linkRecordToPrescription(auth, input);
  if ("error" in res) return { error: res.error, deviationText: res.deviationText, confirm: res.confirm };
  revalidatePath(`/kunden/${input.patientId}/verordnungen`);
  revalidatePath(`/kunden/${input.patientId}/doku/${input.recordId}`);
  return undefined;
}
