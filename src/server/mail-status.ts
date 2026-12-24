import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { parseReminderSettings } from "@/lib/reminders";
import { mailSettingsFor } from "./mail";

/**
 * Automatische Nachrichten sind eingeschaltet, E-Mails können aber nicht raus (kein eigenes E-Mail-Konto verbunden und
 * Plattform-Server für Patientenmails gesperrt, PATIENT_MAIL_VIA_PLATFORM). Der Lauf passiert im Hintergrund – ohne diesen
 * Hinweis bliebe das Ausbleiben bis zum Blick ins Protokoll unbemerkt. Nur für Personen, die es beheben dürfen.
 */
export async function remindersWithoutMail(auth: AuthContext): Promise<boolean> {
  if (!auth.can("settings.manage")) return false;
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
  const s = parseReminderSettings((o?.settings as Record<string, unknown> | undefined)?.reminders);
  if (!s.r24 && !s.recall && !s.braceCheck) return false;
  return (await mailSettingsFor(auth.organization.id)).kind === "unconfigured";
}
