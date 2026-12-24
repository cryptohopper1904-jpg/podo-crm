import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { emailVerifications, users } from "@/db/schema";
import { MailNotConfiguredError, type MailPort } from "@/integrations/mail/mail";
import { audit } from "@/lib/audit";
import { log } from "@/lib/log";
import { createRateLimiter } from "@/lib/rate-limit";
import { platformMailPort } from "./mail";

/**
 * E-Mail-Adresse des eigenen Kontos bestätigen (users.email_verified_at) – Voraussetzung, um die Einladung einer Praxis
 * anzunehmen (src/server/invites.ts): Sonst könnte jemand ein Konto auf eine fremde Adresse registrieren und die dorthin
 * gerichteten Einladungen übernehmen.
 *
 * - Den Link fordert nur an, wer angemeldet ist, und nur für das eigene Konto – keine Auskunft über andere Konten.
 * - Token: 32 Zufallsbytes, gespeichert wird nur sha256; 30 Minuten gültig, einmalig; ein neues entwertet die alten.
 * - Bestätigen geht nur MIT Sitzung desselben Kontos: Klickt die echte Inhaberin der Adresse auf einen Link, den jemand
 *   anderes für sein Konto angefordert hat, passiert nichts. Die Person bekommt das Konto über „Passwort vergessen“
 *   (beendet alle Sitzungen, neues Passwort) – auch das bestätigt die Adresse (password-reset.ts).
 * - Solange das Startpasswort einer Praxis gilt (must_change_password), gibt es keine Bestätigung.
 * - Ohne Mailversand: Der Betreiber prüft die Person auf anderem Weg und bestätigt in der Plattform-Konsole (2FA, Protokoll).
 */
export const EMAIL_VERIFY_PATH = "/login/email-bestaetigen";
export const VERIFY_TTL_MS = 30 * 60_000;

/** Grenzen je Konto, gezählt an den Zeilen in email_verifications (übersteht Neustarts); link-retention.ts löscht erst danach */
export const VERIFY_PER_HOUR = 3;
export const VERIFY_PER_DAY = 6;
const HOUR = 60 * 60_000;
const ipLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 10 });
/** nur für Tests */
export const _resetEmailVerificationLimits = () => ipLimiter.reset();

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

export function verifyLink(token: string, publicUrl = process.env.PUBLIC_URL): string {
  const base = (publicUrl || "http://localhost:3000").replace(/\/+$/, "");
  return `${base}${EMAIL_VERIFY_PATH}?token=${encodeURIComponent(token)}`;
}

export type SendStatus = "sent" | "verified" | "limited" | "start_password" | "unconfigured" | "failed";

/** Link an die Adresse des eigenen Kontos schicken. `userId` stammt aus der bestätigten Sitzung. */
export async function sendEmailVerification(
  userId: string,
  meta: { ip: string | null; key: string },
  deps: { port?: MailPort; platformPort?: () => MailPort; now?: Date } = {},
): Promise<{ status: SendStatus }> {
  const now = deps.now ?? new Date();
  const [user] = await db.select({ email: users.email, verifiedAt: users.emailVerifiedAt, startPassword: users.mustChangePassword }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return { status: "failed" };
  if (user.verifiedAt) return { status: "verified" };
  if (user.startPassword) return { status: "start_password" };
  let mail: MailPort;
  try {
    mail = deps.port ?? (deps.platformPort ?? platformMailPort)();
  } catch (e) {
    if (!(e instanceof MailNotConfiguredError)) throw e;
    log.warn("email_verification.no_mail_transport", { hint: "SMTP_URL/SMTP_FROM setzen oder die Adresse in der Plattform-Konsole bestätigen" });
    return { status: "unconfigured" };
  }
  // Testmodus auf einem echten Server: es ginge nichts raus – ehrlich sagen statt „verschickt“
  if (mail.isMock && process.env.NODE_ENV === "production") return { status: "unconfigured" };
  if (ipLimiter.limited(meta.key)) return { status: "limited" };
  const token = randomBytes(32).toString("base64url");
  const refused = await db.transaction(async (tx): Promise<SendStatus | null> => {
    // Zeilensperre am Konto: gleichzeitige Anforderungen laufen nacheinander und sehen die Zeilen der vorigen
    const [locked] = await tx.select({ verifiedAt: users.emailVerifiedAt, startPassword: users.mustChangePassword }).from(users).where(eq(users.id, userId)).for("update");
    if (!locked) return "failed";
    if (locked.verifiedAt) return "verified";
    if (locked.startPassword) return "start_password";
    const [n] = await tx
      .select({ day: count(), hour: sql<number>`count(*) filter (where ${emailVerifications.createdAt} > ${new Date(now.getTime() - HOUR).toISOString()}::timestamptz)`.mapWith(Number) })
      .from(emailVerifications)
      .where(and(eq(emailVerifications.userId, userId), gt(emailVerifications.createdAt, new Date(now.getTime() - 24 * HOUR))));
    if (n.hour >= VERIFY_PER_HOUR || n.day >= VERIFY_PER_DAY) return "limited";
    await tx.update(emailVerifications).set({ usedAt: now }).where(and(eq(emailVerifications.userId, userId), isNull(emailVerifications.usedAt)));
    await tx.insert(emailVerifications).values({ userId, tokenHash: sha256(token), expiresAt: new Date(now.getTime() + VERIFY_TTL_MS), createdIp: meta.ip?.slice(0, 64) ?? null, createdAt: now });
    return null;
  });
  if (refused) return { status: refused };
  try {
    await mail.send({
      to: user.email,
      subject: "E-Mail-Adresse bestätigen – PodoHero",
      text: [
        "Hallo,",
        "",
        "mit diesem Link bestätigst du die E-Mail-Adresse deines PodoHero-Kontos (30 Minuten gültig, nur einmal verwendbar).",
        "Öffne ihn in dem Browser, in dem du angemeldet bist:",
        "",
        verifyLink(token),
        "",
        "Wenn du das nicht angefordert hast, ignoriere diese E-Mail – ohne Anmeldung passiert nichts.",
      ].join("\n"),
    });
  } catch (e) {
    log.warn("email_verification.mail_failed", { error: e });
    // nichts verschickt: Link wieder entfernen, sonst zählte der Versuch für Stunden- und Tageslimit (Bremse je IP bleibt)
    await db.delete(emailVerifications).where(eq(emailVerifications.tokenHash, sha256(token)));
    return { status: "failed" };
  }
  await audit({ userId, action: "email.verification_requested" }).catch(() => undefined);
  return { status: "sent" };
}

/** Link einlösen: nur für das angemeldete Konto, zu dem er gehört. false = ungültig, abgelaufen, verbraucht oder fremd. */
export async function confirmEmail(token: string, userId: string, now = new Date()): Promise<boolean> {
  if (!token || token.length > 200) return false;
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ startPassword: users.mustChangePassword }).from(users).where(eq(users.id, userId)).for("update");
    if (!user || user.startPassword) return false;
    // atomar verbrauchen; ein fremdes Token wird dabei weder verbraucht noch verraten
    const [r] = await tx
      .update(emailVerifications)
      .set({ usedAt: now })
      .where(and(eq(emailVerifications.tokenHash, sha256(token)), eq(emailVerifications.userId, userId), isNull(emailVerifications.usedAt), gt(emailVerifications.expiresAt, now)))
      .returning({ id: emailVerifications.id });
    if (!r) return false;
    await tx.update(users).set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` }).where(eq(users.id, userId));
    await audit({ userId, action: "email.verified" }, tx);
    return true;
  });
}

/** Plattform-Admin (mit 2FA) bestätigt eine Adresse von Hand, nachdem er die Person auf anderem Weg geprüft hat. */
export async function platformConfirmEmail(admin: { id: string; isPlatformAdmin: boolean; totpEnabled: boolean }, rawEmail: string): Promise<"confirmed" | "already" | "start_password" | "not_found"> {
  if (!admin.isPlatformAdmin || !admin.totpEnabled) throw new Error("Nur Plattform-Admins mit aktiver Zwei-Faktor-Anmeldung.");
  const email = rawEmail.trim().toLowerCase().slice(0, 254);
  return db.transaction(async (tx) => {
    const [u] = await tx.select({ id: users.id, verifiedAt: users.emailVerifiedAt, startPassword: users.mustChangePassword }).from(users).where(eq(users.email, email)).for("update");
    if (!u) return "not_found";
    if (u.verifiedAt) return "already";
    if (u.startPassword) return "start_password";
    await tx.update(users).set({ emailVerifiedAt: sql`now()` }).where(eq(users.id, u.id));
    await audit({ userId: admin.id, action: "platform.email_confirmed", entity: "user", entityId: u.id }, tx);
    return "confirmed";
  });
}
