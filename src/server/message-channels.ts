import "server-only";
import { MailNotConfiguredError, OWN_MAILBOX_REASON } from "@/integrations/mail/mail";
import { IntegrationNotConfiguredError } from "@/integrations/errors";
import type { ReminderChannel } from "@/lib/reminders";
import { adapterFor } from "./integrations";
import { mailSettingsFor } from "./mail";

/** Der Versandweg ist gar nicht eingerichtet – kein Fehlversuch, sondern später bzw. auf anderem Weg versuchen. */
export const isNotConfigured = (e: unknown) => e instanceof MailNotConfiguredError || e instanceof IntegrationNotConfiguredError;

/**
 * Eingerichtete Versandwege der Praxis (E-Mail-Konto bzw. freigegebener Plattform-Server, SMS, WhatsApp). Nur „nicht
 * eingerichtet“ und der Testmodus einer einzelnen Schnittstelle schließen einen Weg aus (sonst gälte eine nie versendete
 * Nachricht als gesendet); andere Fehler zeigt der Versand selbst. Ist die ganze Installation im Testmodus
 * (INTEGRATIONS_MODE=mock), zählen alle Wege.
 */
export async function availableChannels(org: string): Promise<Set<ReminderChannel>> {
  const out = new Set<ReminderChannel>();
  const allMock = process.env.INTEGRATIONS_MODE === "mock";
  const mail = await mailSettingsFor(org);
  if (mail.kind !== "unconfigured" && !(mail.kind === "mock" && mail.reason === "connection_mock")) out.add("email");
  for (const c of ["sms", "whatsapp"] as const) {
    try {
      if (allMock || !(await adapterFor(org, c)).isMock) out.add(c);
    } catch (e) {
      if (!isNotConfigured(e)) out.add(c);
    }
  }
  return out;
}

/** Was fehlt? (für Protokoll und Posteingang) */
export const channelMissingReason = (c: ReminderChannel) =>
  c === "email" ? OWN_MAILBOX_REASON : `${c === "sms" ? "SMS" : "WhatsApp"} ist nicht eingerichtet oder nur im Testmodus (Einstellungen → Schnittstellen).`;
