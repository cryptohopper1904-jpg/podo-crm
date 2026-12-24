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
 * eingerichtet“ schließt einen Weg aus; andere Fehler zeigt der Versand selbst.
 */
export async function availableChannels(org: string): Promise<Set<ReminderChannel>> {
  const out = new Set<ReminderChannel>();
  if ((await mailSettingsFor(org)).kind !== "unconfigured") out.add("email");
  for (const c of ["sms", "whatsapp"] as const) {
    try {
      await adapterFor(org, c);
      out.add(c);
    } catch (e) {
      if (!isNotConfigured(e)) out.add(c);
    }
  }
  return out;
}

/** Was fehlt? (für Protokoll und Posteingang) */
export const channelMissingReason = (c: ReminderChannel) =>
  c === "email" ? OWN_MAILBOX_REASON : `${c === "sms" ? "SMS" : "WhatsApp"} ist nicht eingerichtet (Einstellungen → Schnittstellen).`;
