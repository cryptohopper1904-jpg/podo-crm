"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth/session";
import { parseMoney } from "@/lib/format";
import { InvoiceError, PracticeDataError } from "@/server/invoices";
import { createVoucher, voucherInput } from "@/server/vouchers";

export type VoucherFormState = { error?: string; link?: { href: string; label: string } } | undefined;

export async function createVoucherAction(_: VoucherFormState, form: FormData): Promise<VoucherFormState> {
  const auth = await requireAuth("invoices.write");
  const get = (k: string) => form.get(k) ?? undefined;
  const parsed = voucherInput.safeParse({
    origin: get("origin"),
    amountCents: parseMoney(String(form.get("amount") ?? "")) ?? 0,
    issuedAt: get("issuedAt"),
    validUntil: get("validUntil"),
    purpose: get("purpose"),
    note: get("note"),
    serviceText: get("serviceText"),
    vatRate: get("vatRate"),
    patientId: get("patientId"),
    method: get("method"),
    registerReceiptNo: get("registerReceiptNo"),
    requestId: String(form.get("requestId") ?? ""),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  let id: string;
  try {
    id = (await createVoucher(auth, parsed.data)).id;
  } catch (e) {
    if (e instanceof PracticeDataError) return { error: e.message, link: e.link };
    if (e instanceof InvoiceError) return { error: e.message };
    console.error(e);
    return { error: "Gutschein konnte nicht ausgestellt werden. Es wurde nichts gebucht." };
  }
  revalidatePath("/gutscheine");
  redirect(`/gutscheine/${id}`);
}
