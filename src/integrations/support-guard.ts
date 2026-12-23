/**
 * Support-Zugang (Plattform-Admin mit Freigabe, Scope „write“) und Schnittstellen: Der Support darf Verbindungen prüfen
 * und einzelne Einstellungen korrigieren, aber NICHT bestimmen, wohin Daten oder Geld der Praxis fließen bzw. wer
 * Ereignisse einliefern darf (AppSec). Gesperrt sind daher im Support-Modus:
 *  - alle Geheimnisse (API-Schlüssel, Access-Token, Passwörter, webhookSecret, appSecret, Telefon-Geheimnis) – neu, ändern, löschen,
 *  - Ziel-Adressen und Ziel-Kennungen (Server, Basis-URL, Händlercode, Phone-Number-ID, Verify-Token, Konto-/Standort-ID …),
 *  - das Webhook-Token (neu erzeugen, ansehen) und die Adressen der Kalender-Abos,
 *  - in den Praxis-Einstellungen alles, was den Zahlungsempfänger bestimmt (SUPPORT_PAYEE_MESSAGE).
 * Die Inhaber:in ändert das selbst.
 */

/** Ziel-Adressen: Eine Änderung verwirft außerdem (für alle) die hinterlegten Zugangsdaten. */
export const TARGET_CONFIG_KEYS = ["baseUrl", "smtpHost", "imapHost", "pop3Host", "smtpPort", "pop3Port"] as const;

/** Das Einzige, was der Support in der Konfiguration ändern darf. Neue Felder sind damit automatisch gesperrt (fail closed). */
export const SUPPORT_EDITABLE_CONFIG_KEYS: readonly string[] = ["model", "sender"];

export const SUPPORT_TARGET_MESSAGE =
  "Im Support-Zugang können Zugangsdaten, Ziel-Adressen und Kennungen (z. B. Server, API-Schlüssel, Händlercode, Webhook-Token) nicht geändert werden. Bitte die Inhaberin bzw. den Inhaber diese Änderung selbst vornehmen lassen.";

/**
 * Praxis-Stammdaten, die bestimmen, an wen gezahlt wird bzw. wie versteuert wird: Bankverbindung, Steuerangaben, IK
 * (die Kassen zahlen an das zum IK gemeldete Konto), Name im GiroCode/Kontoinhaber, Kleinunternehmer-Status und die
 * Brieftexte der Mahnungen (dort ließe sich ein anderes Konto nennen). Im Support-Modus nur ansehen.
 */
export const SUPPORT_PAYEE_MESSAGE =
  "Im Support-Zugang können Bankverbindung, Steuerangaben, Institutionskennzeichen, Praxis- und Rechnungsname sowie Mahntexte nicht geändert werden. Bitte die Inhaberin bzw. den Inhaber diese Änderung selbst vornehmen lassen.";

export function targetChanged(oldConfig: Record<string, unknown>, config: Record<string, unknown>): boolean {
  return TARGET_CONFIG_KEYS.some((k) => (oldConfig[k] ?? null) !== (config[k] ?? null));
}

/** Meldung, wenn die Änderung im Support-Modus nicht erlaubt ist, sonst null. `secretChanged`: Geheimnis eingegeben oder gelöscht. */
export function supportTargetProblem(input: { support: boolean; oldConfig: Record<string, unknown>; config: Record<string, unknown>; secretChanged: boolean; rotateWebhookToken: boolean }): string | null {
  if (!input.support) return null;
  if (input.secretChanged || input.rotateWebhookToken) return SUPPORT_TARGET_MESSAGE;
  const keys = new Set([...Object.keys(input.oldConfig), ...Object.keys(input.config)]);
  for (const k of keys) {
    if (!SUPPORT_EDITABLE_CONFIG_KEYS.includes(k) && JSON.stringify(input.oldConfig[k] ?? null) !== JSON.stringify(input.config[k] ?? null)) return SUPPORT_TARGET_MESSAGE;
  }
  return null;
}
