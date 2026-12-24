"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/session";
import { readPrivateAck } from "@/lib/private-ack";
import type { ConfirmDocument } from "@/components/private-documents-confirm";
import { createBillingBatch } from "@/server/prescriptions";

export type BatchState = { error?: string; /** private Belege zur selben Behandlung – Bestätigung nötig */ confirm?: ConfirmDocument[]; ok?: string; batchId?: string } | undefined;

const PARTNERS = ["manual", "opta-data", "optica", "azh", "rzh", "other"] as const;

export async function createBatchAction(_: BatchState, form: FormData): Promise<BatchState> {
  const auth = await requireAuth("invoices.write");
  if (!auth.can("medical.read")) return { error: "Keine Berechtigung." };
  const ids = z.array(z.string().uuid()).safeParse(form.getAll("prescriptionId"));
  if (!ids.success || ids.data.length === 0) return { error: "Bitte mindestens eine Verordnung auswählen." };
  const partner = z.enum(PARTNERS).catch("manual").parse(form.get("partner"));
  const noteInput = z.string().trim().max(500, "Notiz höchstens 500 Zeichen.").optional().safeParse(form.get("note") || undefined);
  if (!noteInput.success) return { error: noteInput.error.issues[0]?.message };
  const note = noteInput.data;
  const ack = readPrivateAck(form);
  if ("error" in ack) return { error: ack.error };
  const res = await createBillingBatch(auth, ids.data, { partner, note, privateAck: ack.keys });
  if ("error" in res) return { error: res.error, ...(res.confirm ? { confirm: res.confirm.map(({ key, id, number, label, prescription }) => ({ key, id, number, label, prescription })) } : {}) };
  revalidatePath("/verordnungen");
  revalidatePath("/verordnungen/abrechnung");
  return { ok: `Abrechnungslauf mit ${res.count} Verordnung(en) erstellt.`, batchId: res.id };
}
