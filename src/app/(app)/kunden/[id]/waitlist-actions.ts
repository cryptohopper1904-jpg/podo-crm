"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/session";
import { DAYPARTS, type Daypart } from "@/lib/waitlist";
import { addWaitlistEntry, resolveWaitlistEntry, WaitlistError } from "@/server/waitlist";

export type WaitlistState = { error?: string; ok?: string } | undefined;

/** Wartelisten-Eintrag mit Wünschen (Leistung, Wochentage, Tageszeit) anlegen. */
export async function addWaitlistAction(_: WaitlistState, form: FormData): Promise<WaitlistState> {
  const auth = await requireAuth("appointments.write");
  const patientId = String(form.get("patientId") ?? "");
  try {
    await addWaitlistEntry(auth, patientId, {
      serviceIds: form.getAll("serviceId").map(String).filter((s) => z.uuid().safeParse(s).success),
      weekdays: form.getAll("weekday").map(Number),
      dayparts: form.getAll("daypart").map(String).filter((d): d is Daypart => (DAYPARTS as readonly string[]).includes(d)),
      note: String(form.get("note") ?? "").slice(0, 500),
    }, form.get("notify") === "on");
  } catch (e) {
    if (e instanceof WaitlistError) return { error: e.message };
    throw e;
  }
  revalidatePath("/kalender/warteliste");
  revalidatePath(`/kunden/${patientId}`);
  return { ok: "Eingetragen." };
}

export async function resolveWaitlistAction(form: FormData) {
  const auth = await requireAuth("appointments.write");
  await resolveWaitlistEntry(auth, String(form.get("id") ?? ""));
  revalidatePath("/kalender/warteliste");
  revalidatePath(`/kunden/${String(form.get("patientId") ?? "")}`);
}
