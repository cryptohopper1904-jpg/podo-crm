import "server-only";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { organizations, waitlist } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { parseReminderSettings } from "@/lib/reminders";
import { mailSettingsFor } from "./mail";

/**
 * Automatische Erinnerungen sind eingeschaltet oder jemand wartet auf ein Wartelisten-Angebot, E-Mails können aber nicht raus (E-Mail-Schnittstelle im Testmodus oder kein eigenes E-Mail-Konto verbunden und
 * Plattform-Server für Patientenmails gesperrt, PATIENT_MAIL_VIA_PLATFORM). Der Lauf passiert im Hintergrund – ohne diesen
 * Hinweis bliebe das Ausbleiben bis zum Blick ins Protokoll unbemerkt. Nur für Personen, die es beheben dürfen.
 */
export async function remindersWithoutMail(auth: AuthContext): Promise<boolean> {
  if (!auth.can("settings.manage")) return false;
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
  const s = parseReminderSettings((o?.settings as Record<string, unknown> | undefined)?.reminders);
  if (!s.r24 && !s.recall && !s.braceCheck && !(await waitlistInUse(auth.organization.id))) return false;
  const mail = await mailSettingsFor(auth.organization.id);
  // Schnittstelle der Praxis im Testmodus: es geht ebenso nichts raus (INTEGRATIONS_MODE=mock meldet dagegen „env_mock“)
  return mail.kind === "unconfigured" || (mail.kind === "mock" && mail.reason === "connection_mock");
}

/** offene Einträge, die eine Nachricht bekommen können (Alteinträge ohne festgehaltenen Wunsch zählen mit) */
async function waitlistInUse(org: string): Promise<boolean> {
  const rows = await withOrg(org, (tx) =>
    tx
      .select({ id: waitlist.id })
      .from(waitlist)
      .where(and(eq(waitlist.organizationId, org), isNull(waitlist.resolvedAt), or(isNull(waitlist.notifyWanted), ne(waitlist.notifyWanted, false))))
      .limit(1),
  );
  return rows.length > 0;
}
