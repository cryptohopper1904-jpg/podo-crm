/**
 * Ausgang eines fehlgeschlagenen Versands (Erinnerungen): Wurde die Nachricht sicher nicht übergeben – dann darf der
 * nächste Lauf es erneut versuchen – oder ist unklar, ob der Anbieter sie schon angenommen hat (Zeitüberschreitung oder
 * Verbindungsabbruch nach der Übergabe)? Unklar heißt: nicht wiederholen, sonst bekäme die Person sie womöglich zweimal.
 */
import { DeliveryUnclearError, IntegrationHttpError } from "./errors";
import { MailSendError } from "./mail/mail";

/** Abbruch nach dem Verbindungsaufbau; Fehler beim Aufbau (ECONNREFUSED, ENOTFOUND, UND_ERR_CONNECT_TIMEOUT …) gehören nicht dazu */
const AFTER_CONNECT = new Set(["ECONNRESET", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_ABORTED"]);

export function deliveryUnclear(e: unknown): boolean {
  if (e instanceof DeliveryUnclearError) return true;
  if (e instanceof MailSendError) return e.unclear;
  // 502/504: Der Vermittler hat keine (rechtzeitige) Antwort bekommen – der Dienst dahinter kann angenommen haben
  if (e instanceof IntegrationHttpError) return e.status === 502 || e.status === 504;
  if (!(e instanceof Error)) return false;
  // SyntaxError: Anfrage angenommen (2xx), Antwort nicht lesbar
  if (e.name === "TimeoutError" || e.name === "AbortError" || e instanceof SyntaxError) return true;
  const code = (e as { cause?: { code?: unknown } }).cause?.code ?? (e as { code?: unknown }).code;
  return typeof code === "string" && AFTER_CONNECT.has(code);
}
