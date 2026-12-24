import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import { prescriptions, recordPrescriptionLinks, treatmentRecords, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import type { AuthContext } from "@/lib/auth/session";
import { gkvGuard } from "@/lib/features";
import { berlinDateIso, dateDe } from "@/lib/format";
import { bookability, prescriptionLabel } from "@/lib/rules/prescription-bookable";
import { assertCan } from "./authz";
import { lockInvoiceRecords } from "./invoices";
import { PRIVATE_DOCUMENTS_NEUTRAL_LINK, privateDocumentsFor, privateDocumentsQuestion, type PrivateDocument } from "./private-insurance-overlap";
import { backdatablePrescriptions } from "./prescriptions";
import { recordPrescriptionId } from "./record-prescription-sql";
import { checkTreatmentRefs, countPrescriptionUnit, lockPatientChain, prescriptionGate } from "./records";

export const linkInput = z.object({
  recordId: z.string().uuid(),
  patientId: z.string().uuid(),
  prescriptionId: z.string().uuid({ message: "Bitte eine Verordnung wählen." }),
  note: z.string().trim().min(5, "Bitte begründen, warum die Verordnung erst jetzt zugeordnet wird (mind. 5 Zeichen).").max(500),
  frequencyDeviationNote: z.string().trim().max(500).nullish(),
  /** als zusätzliche Leistung bestätigte private Belege („Verordnung:Beleg“) */
  privateAck: z.array(z.string()).optional(),
});

/** zurückrollen und Meldung ausgeben */
class LinkError extends Error {
  constructor(
    message: string,
    readonly deviationText: string | null = null,
    readonly confirm: PrivateDocument[] | null = null,
  ) {
    super(message);
  }
}

/**
 * Eine ohne Verordnung gespeicherte Behandlung nachträglich auf eine Verordnung buchen. Der Eintrag selbst (und seine
 * Hash-Kette) bleibt unverändert; die Zuordnung steht mit Begründung daneben und ist endgültig. Es gelten dieselben
 * Prüfungen wie beim Buchen in der Doku, mit dem Stand am Behandlungstag. Gibt es schon
 * einen privaten Beleg, ist wie bei „abrechnungsreif“ bewusst zu bestätigen, dass es eine zusätzliche Leistung war.
 */
export async function linkRecordToPrescription(auth: AuthContext, raw: z.input<typeof linkInput>): Promise<{ ok: true } | { error: string; deviationText?: string | null; confirm?: PrivateDocument[] }> {
  assertCan(auth, "medical.write");
  const blocked = gkvGuard(auth.organization, "verordnungen");
  if (blocked) return blocked;
  const parsed = linkInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const d = parsed.data;
  const org = auth.organization.id;
  let deviation = false;
  let confirmed: PrivateDocument[] = [];
  try {
    await withOrg(org, async (tx) => {
      await lockPatientChain(tx, d.patientId);
      // gegen gleichzeitig entstehende private Belege (gleiche Sperre wie createInvoice, vor der Zeilensperre)
      await lockInvoiceRecords(tx, org);
      const [rec] = await tx
        .select({ treatedAt: treatmentRecords.treatedAt, prescriptionId: recordPrescriptionId })
        .from(treatmentRecords)
        .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.id, d.recordId), eq(treatmentRecords.patientId, d.patientId)));
      if (!rec) throw new LinkError("Behandlungseintrag nicht gefunden.");
      if (rec.prescriptionId) throw new LinkError("Die Behandlung ist schon auf eine Verordnung gebucht.");
      const day = berlinDateIso(rec.treatedAt);
      await tx.select({ id: prescriptions.id }).from(prescriptions).where(and(eq(prescriptions.organizationId, org), eq(prescriptions.id, d.prescriptionId))).for("update");
      const refError = await checkTreatmentRefs(tx, { org, userId: auth.user.id, role: auth.role }, { patientId: d.patientId, prescriptionId: d.prescriptionId, treatedOn: day });
      if (refError) throw new LinkError(refError);
      const gate = await prescriptionGate(tx, org, { prescriptionId: d.prescriptionId, date: day, frequencyDeviationNote: d.frequencyDeviationNote });
      if ("error" in gate) throw new LinkError(gate.error, gate.deviationText ?? null);
      deviation = !!gate.deviation;
      await tx.insert(recordPrescriptionLinks).values({
        organizationId: org,
        recordId: d.recordId,
        patientId: d.patientId,
        prescriptionId: d.prescriptionId,
        note: d.note,
        frequencyDeviation: gate.deviation ? { ...gate.deviation, note: d.frequencyDeviationNote!.trim() } : null,
        createdBy: auth.user.id,
      });
      const docs = await privateDocumentsFor(tx, org, [d.prescriptionId], d.recordId);
      if (docs.length) {
        if (!auth.can("invoices.read")) throw new LinkError(PRIVATE_DOCUMENTS_NEUTRAL_LINK);
        const ask = docs.filter((x) => !d.privateAck?.includes(x.key));
        if (ask.length) throw new LinkError(privateDocumentsQuestion(ask), null, ask);
        confirmed = docs;
      }
      await countPrescriptionUnit(tx, org, d.prescriptionId);
    });
  } catch (e) {
    if (e instanceof LinkError) return { error: e.message, deviationText: e.deviationText, ...(e.confirm ? { confirm: e.confirm } : {}) };
    throw e;
  }
  await audit({ organizationId: org, userId: auth.user.id, action: "record.prescription_link", entity: "treatment_record", entityId: d.recordId, meta: { patientId: d.patientId, prescriptionId: d.prescriptionId, ...(deviation ? { frequencyDeviation: true } : {}), ...(confirmed.length ? { confirmedPrivateDocuments: confirmed.map((x) => x.number ?? x.id) } : {}) } });
  return { ok: true };
}

/** nachträgliche Zuordnung eines Eintrags für die Anzeige */
export async function recordLink(tx: Tx, org: string, recordId: string) {
  const [l] = await tx
    .select({ note: recordPrescriptionLinks.note, frequencyDeviation: recordPrescriptionLinks.frequencyDeviation, createdAt: recordPrescriptionLinks.createdAt, by: users.name, issuedAt: prescriptions.issuedAt, prescriptionId: recordPrescriptionLinks.prescriptionId })
    .from(recordPrescriptionLinks)
    .innerJoin(prescriptions, eq(prescriptions.id, recordPrescriptionLinks.prescriptionId))
    .leftJoin(users, eq(users.id, recordPrescriptionLinks.createdBy))
    .where(and(eq(recordPrescriptionLinks.organizationId, org), eq(recordPrescriptionLinks.recordId, recordId)));
  return l ?? null;
}

/** Verordnungen für die nachträgliche Zuordnung am Behandlungstag; nicht mögliche mit Grund */
export async function linkablePrescriptions(tx: Tx, org: string, patientId: string, day: string): Promise<{ id: string; label: string; reason: string | null }[]> {
  const today = berlinDateIso();
  return (await backdatablePrescriptions(tx, org, patientId)).map((vo) => {
    const b = bookability(vo, day, today);
    return "reason" in b ? { id: vo.id, label: `${vo.diagnosisGroup} vom ${dateDe(vo.issuedAt)}`, reason: b.reason } : { id: vo.id, label: prescriptionLabel(vo, b.remaining), reason: null };
  });
}
