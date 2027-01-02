"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth/session";
import { newCalendarNonce } from "@/lib/calendar-token";
import { isSlotStep, SLOT_STEP_LABELS } from "@/lib/calendar-grid";
import { canSetCalendarSlot, saveCalendarSlot } from "@/server/calendar-board";

export type CalendarSettingsState = { error?: string; ok?: string } | undefined;

/**
 * Kalender-Abo-Link (ausgehender iCal-Feed) des eigenen Kontos erzeugen bzw. neu erzeugen: neue Zufallskomponente –
 * ein bisheriger Link ist damit sofort ungültig. `intent=off` schaltet den Feed ab.
 */
export async function calendarFeedLinkAction(_: CalendarSettingsState, form: FormData): Promise<CalendarSettingsState> {
  const auth = await requireAuth();
  // im Support-Modus handelt ein Plattform-Admin – der Link gehört zur Person, nicht zur Praxis
  if (auth.support) return { error: "Im Support-Modus nicht möglich." };
  const off = form.get("intent") === "off";
  // Abschalten darf jede Person ihren eigenen Link, auch nach einem Rollenwechsel
  if (!off && !auth.can("integrations.manage")) return { error: "Nur Inhaber:innen können einen Abo-Link erzeugen." };
  await db.update(users).set({ calendarFeedNonce: off ? null : newCalendarNonce() }).where(eq(users.id, auth.user.id));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: off ? "calendar_feed.disabled" : "calendar_feed.link_created" });
  revalidatePath("/einstellungen/kalender");
  return { ok: off ? "Kalender-Abo abgeschaltet – der bisherige Link funktioniert nicht mehr." : "Link erzeugt. Ein früherer Link funktioniert nicht mehr – bitte den Kalender mit dem neuen Link hinzufügen." };
}

/** Raster der Zeitachse – persönliche Einstellung (wer den Kalender sieht); im Support-Modus nicht speicherbar. */
export async function saveCalendarSlotAction(_: CalendarSettingsState, form: FormData): Promise<CalendarSettingsState> {
  const auth = await requireAuth("appointments.read");
  if (!canSetCalendarSlot(auth)) return { error: "Im Support-Modus nicht änderbar." };
  const step = Number(form.get("slotMin"));
  if (!isSlotStep(step)) return { error: "Bitte ein Raster wählen." };
  await saveCalendarSlot(auth.user.id, step);
  revalidatePath("/kalender");
  revalidatePath("/einstellungen/kalender");
  return { ok: `Raster „${SLOT_STEP_LABELS[step].replace(" (Standard)", "")}“ gespeichert.` };
}
