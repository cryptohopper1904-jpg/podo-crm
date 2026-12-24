"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSession, requestMeta } from "@/lib/auth/session";
import { clientKey } from "@/lib/rate-limit";
import { confirmEmail, EMAIL_VERIFY_PATH, platformConfirmEmail, sendEmailVerification, type SendStatus } from "@/server/email-verification";
import { pendingInvites } from "@/server/invites";

export type EmailState = { error?: string; ok?: string } | undefined;

const SEND_MESSAGES: Record<SendStatus, NonNullable<EmailState>> = {
  sent: { ok: "E-Mail verschickt. Öffne den Link darin in diesem Browser (30 Minuten gültig)." },
  verified: { ok: "Deine E-Mail-Adresse ist bereits bestätigt." },
  limited: { error: "Zu viele Anfragen. Bitte versuche es später noch einmal, spätestens morgen geht es wieder." },
  start_password: { error: "Lege zuerst ein eigenes Passwort fest." },
  unconfigured: { error: "Auf diesem Server ist kein E-Mail-Versand eingerichtet. Bitte wende dich an den Betreiber von PodoHero – er kann deine Adresse nach einer Rückfrage bei dir freischalten." },
  failed: { error: "Die E-Mail konnte nicht verschickt werden. Bitte versuche es später noch einmal." },
};

/** Bestätigungslink an die Adresse des angemeldeten Kontos schicken (nie an eine eingegebene Adresse). */
export async function sendEmailVerificationAction(): Promise<EmailState> {
  const row = await getSession();
  if (!row || !row.session.verified) return { error: "Bitte melde dich neu an." };
  const meta = await requestMeta();
  const r = await sendEmailVerification(row.user.id, { ip: meta.ip, key: clientKey(meta) });
  return SEND_MESSAGES[r.status];
}

/** Link aus der E-Mail einlösen – nur für das angemeldete Konto. */
export async function confirmEmailAction(_: EmailState, form: FormData): Promise<EmailState> {
  const row = await getSession();
  if (!row || !row.session.verified) return { error: "Bitte melde dich neu an und öffne den Link dann noch einmal." };
  if (!(await confirmEmail(String(form.get("token") ?? ""), row.user.id))) {
    return { error: "Der Link ist ungültig, abgelaufen, schon verwendet oder gehört zu einem anderen Konto." };
  }
  redirect((await pendingInvites(row.user.id)).length ? "/login/einladungen" : EMAIL_VERIFY_PATH);
}

/** Plattform-Konsole: Adresse von Hand bestätigen (Plattform-Admin mit 2FA). Formularfeld `email`. */
export async function platformConfirmEmailAction(_: EmailState, form: FormData): Promise<EmailState> {
  const row = await getSession();
  if (!row || !row.session.verified || !row.user.isPlatformAdmin || !row.user.totpEnabled) return { error: "Nur Plattform-Admins mit aktiver Zwei-Faktor-Anmeldung." };
  if (form.get("checked") !== "on") return { error: "Bitte bestätige, dass du die Person geprüft hast." };
  const r = await platformConfirmEmail(row.user, String(form.get("email") ?? ""));
  revalidatePath("/plattform");
  if (r === "confirmed") return { ok: "E-Mail-Adresse bestätigt." };
  if (r === "already") return { ok: "Die Adresse war schon bestätigt." };
  if (r === "start_password") return { error: "Dieses Konto hat noch das Startpasswort einer Praxis. Die Person muss zuerst ein eigenes Passwort festlegen." };
  return { error: "Zu dieser Adresse gibt es kein Konto." };
}
