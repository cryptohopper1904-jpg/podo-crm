/**
 * Support-Zugang (Plattform-Admin mit Freigabe, Scope „write“) und Schnittstellen: Der Support darf Verbindungen prüfen
 * und Einstellungen korrigieren, aber NICHT bestimmen, wohin Daten der Praxis fließen bzw. wer Ereignisse einliefern darf
 * (AppSec, niedrig). Gesperrt sind daher im Support-Modus:
 *  - Ziel-Adressen (baseUrl, SMTP-/IMAP-/POP3-Server und -Ports),
 *  - das Webhook-Token (neu erzeugen).
 * Die Inhaber:in ändert beides selbst.
 */
export const TARGET_CONFIG_KEYS = ["baseUrl", "smtpHost", "imapHost", "pop3Host", "smtpPort", "pop3Port"] as const;

export const SUPPORT_TARGET_MESSAGE =
  "Im Support-Zugang können Ziel-Adressen (Server, Basis-URL) und das Webhook-Token nicht geändert werden. Bitte die Inhaberin bzw. den Inhaber diese Änderung selbst vornehmen lassen.";

export function targetChanged(oldConfig: Record<string, unknown>, config: Record<string, unknown>): boolean {
  return TARGET_CONFIG_KEYS.some((k) => (oldConfig[k] ?? null) !== (config[k] ?? null));
}

/** Meldung, wenn die Änderung im Support-Modus nicht erlaubt ist, sonst null. */
export function supportTargetProblem(input: { support: boolean; oldConfig: Record<string, unknown>; config: Record<string, unknown>; rotateWebhookToken: boolean }): string | null {
  if (!input.support) return null;
  if (targetChanged(input.oldConfig, input.config) || input.rotateWebhookToken) return SUPPORT_TARGET_MESSAGE;
  return null;
}
