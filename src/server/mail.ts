import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import {
  describeMailSettings,
  isEmail,
  mailAdapterFor,
  MailNotConfiguredError,
  MailSendError,
  resolveMailSettings,
  toMailError,
  type MailMessage,
  type MailPort,
  type MailSettings,
  type TransportFactory,
} from "@/integrations/mail/mail";
import { resolvePublicAddress, UnsafeTargetError } from "@/integrations/net-guard";
import type { MessagingPort, OutboundMessage } from "@/integrations/types";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { brandedMailHtml, LOGO_CID } from "@/lib/mail-html";
import { createRateLimiter } from "@/lib/rate-limit";
import { decryptSecret } from "@/lib/secrets";
import { loadConnection, logSync } from "./integrations";
import { ownerAddressVerified, takeDailyQuota } from "./mail-quota";
import { loadLogo } from "./practice-logos";

/**
 * E-Mail-Versand der Praxis über den MailPort (src/integrations/mail/mail.ts):
 *  - Drosselung je Praxis (MAIL_RATE_PER_HOUR, Standard 300/h) gegen Missbrauch und Spam-Einstufung
 *  - Fehler: Audit „mail.failed“ + Synchronisationsprotokoll, sichere Meldung ohne Zugangsdaten
 *  - Testmodus: nichts wird versendet, Audit „mail.mock“ (ohne Adressen/Inhalte)
 * Rechnungsversand, Erinnerungen und Antworten aus dem Posteingang laufen über `mailMessagingPort`
 * (gleiche Schnittstelle wie bisher: MessagingPort „email_imap“).
 */

export const MAIL_RATE_PER_HOUR = Math.max(1, Number(process.env.MAIL_RATE_PER_HOUR) || 300);
const limiter = createRateLimiter({ windowMs: 3600_000, max: MAIL_RATE_PER_HOUR });

export class MailRateLimitError extends MailSendError {
  constructor() {
    super(`Zu viele E-Mails in der letzten Stunde (max. ${MAIL_RATE_PER_HOUR} je Praxis). Bitte später erneut versuchen.`, "RATE_LIMIT");
    this.name = "MailRateLimitError";
  }
}

/**
 * Plattform-Server als Relay (Praxis ohne eigenen SMTP-Zugang): Praxen in der Testphase und im Kostenlos-Tarif dürfen
 * darüber nur wenige E-Mails je Tag senden (Standard 20, MAIL_RELAY_TRIAL_PER_DAY) – sonst ließe sich mit einer frisch
 * registrierten Praxis über die Plattform-Adresse Spam versenden (AppSec). Mit eigenem SMTP-Zugang oder bezahltem Tarif
 * gilt nur die allgemeine Drosselung. Konto-Mails der Plattform (Passwort vergessen …) sind nicht betroffen.
 */
export const MAIL_RELAY_TRIAL_PER_DAY = Math.max(1, Number(process.env.MAIL_RELAY_TRIAL_PER_DAY) || 20);
export const relayRestricted = (o: { plan: string; subscriptionStatus: string }) => o.plan === "trial" || o.plan === "free" || o.subscriptionStatus === "trialing";

/**
 * Eigenes Tageskontingent für Terminerinnerungen (Standard 100, MAIL_RELAY_TRIAL_REMINDERS_PER_DAY) – sonst gingen in einer
 * normal ausgelasteten Praxis Erinnerungen verloren, sobald 20 andere E-Mails verschickt sind. Kein Schlupfloch für Spam:
 *  - Nur `quota: "appointment_reminder"` nutzt es; das setzt allein src/server/reminders.ts für die 24-h-Erinnerung (fester
 *    Text, echter Termin, Person mit Einwilligung, je Termin eine). Rückholung, Warteliste, Belege … zählen zu den 20.
 *  - Enthält der Text einen Link oder eine Web-Adresse (über Praxisname/Telefon eingeschleust), gilt das kleine Kontingent.
 *  - Höchstens REMINDERS_PER_RECIPIENT Erinnerungen je Empfängeradresse und Tag.
 */
export const MAIL_RELAY_TRIAL_REMINDERS_PER_DAY = Math.max(1, Number(process.env.MAIL_RELAY_TRIAL_REMINDERS_PER_DAY) || 100);
export const REMINDERS_PER_RECIPIENT = 20;
/**
 * Strengeres Limit, solange keine Inhaber:in ihre E-Mail-Adresse bestätigt hat (nur selbst registrierte Praxen): Sonst
 * bekäme eine mit einer erfundenen Adresse angelegte Praxis sofort das große Kontingent. Nie höher als das normale Limit.
 */
export const MAIL_RELAY_UNVERIFIED_REMINDERS_PER_DAY = Math.min(MAIL_RELAY_TRIAL_REMINDERS_PER_DAY, Math.max(1, Number(process.env.MAIL_RELAY_UNVERIFIED_REMINDERS_PER_DAY) || 20));
const reminderRecipientLimiter = createRateLimiter({ windowMs: 24 * 3600_000, max: REMINDERS_PER_RECIPIENT, maxKeys: 50_000 });
const LINK_RE = /https?:|www\.|[a-z0-9-]\.[a-z]{2,}\/\S|[a-z0-9-]\.(?:com|net|org|info|biz|io|de|eu|at|ch|ru|xyz|top|shop|site|online|app|link|me|co)\b/i;
export type MailQuota = "default" | "appointment_reminder";

export class MailRelayLimitError extends MailSendError {
  constructor(quota: MailQuota = "default", unverified = false) {
    super(
      quota === "appointment_reminder" && unverified
        ? `Solange die E-Mail-Adresse der Inhaberin oder des Inhabers nicht bestätigt ist, sind über den PodoHero-Mailserver höchstens ${MAIL_RELAY_UNVERIFIED_REMINDERS_PER_DAY} Terminerinnerungen je Tag möglich. Bestätigen: Einstellungen → Sicherheit.`
        : quota === "appointment_reminder"
        ? `In der Testphase und im Kostenlos-Tarif sind über den PodoHero-Mailserver höchstens ${MAIL_RELAY_TRIAL_REMINDERS_PER_DAY} Terminerinnerungen je Tag möglich. Für mehr bitte einen eigenen E-Mail-Zugang hinterlegen (Einstellungen → Schnittstellen → E-Mail) oder einen Tarif buchen.`
        : `In der Testphase und im Kostenlos-Tarif sind über den PodoHero-Mailserver höchstens ${MAIL_RELAY_TRIAL_PER_DAY} E-Mails je Tag möglich. Für mehr bitte einen eigenen E-Mail-Zugang hinterlegen (Einstellungen → Schnittstellen → E-Mail) oder einen Tarif buchen.`,
      "RELAY_LIMIT",
    );
    this.name = "MailRelayLimitError";
  }
}

/** Zu viele Terminerinnerungen an dieselbe Adresse (Schutz vor Missbrauch des größeren Kontingents) */
export class MailRecipientLimitError extends MailSendError {
  constructor() {
    super(`Höchstens ${REMINDERS_PER_RECIPIENT} Terminerinnerungen je Tag an dieselbe E-Mail-Adresse.`, "RECIPIENT_LIMIT");
    this.name = "MailRecipientLimitError";
  }
}

/** nur für Tests: belegte Plätze der Stundengrenze */
export const _hourlyCount = (org: string) => limiter.stored(org);
/** nur für Tests */
export const _resetMailRateLimit = () => {
  limiter.reset();
  reminderRecipientLimiter.reset();
};
/** Versand nur wegen eines Kontingents abgelehnt (nichts übergeben) – später erneut versuchen, kein Fehlversuch */
export const isMailQuotaError = (e: unknown): e is MailSendError => e instanceof MailRelayLimitError || e instanceof MailRecipientLimitError || e instanceof MailRateLimitError;
let factoryOverride: TransportFactory | undefined;
/** nur für Tests: nodemailer-Transport ersetzen */
export const _setTransportFactory = (f: TransportFactory | undefined) => {
  factoryOverride = f;
};

async function practiceOf(org: string) {
  const [o] = await db
    .select({ name: organizations.name, email: organizations.email, plan: organizations.plan, subscriptionStatus: organizations.subscriptionStatus })
    .from(organizations)
    .where(eq(organizations.id, org));
  return o ?? { name: "Praxis", email: null, plan: "trial", subscriptionStatus: "trialing" };
}

async function resolveFor(org: string) {
  const conn = await loadConnection(org, "email_imap");
  let secret: Record<string, string> = {};
  if (conn?.secretEnc) {
    try {
      secret = JSON.parse(decryptSecret(conn.secretEnc, org));
    } catch {
      secret = {};
    }
  }
  const practice = await practiceOf(org);
  const settings = resolveMailSettings({
    connection: conn ? { status: conn.status, config: (conn.config ?? {}) as Record<string, unknown>, secret } : null,
    env: process.env,
    practice,
  });
  return { settings, practice };
}

/** Ermittelt die Versandart einer Praxis (ohne Zugangsdaten nach außen zu geben). */
export async function mailSettingsFor(org: string): Promise<MailSettings> {
  return (await resolveFor(org)).settings;
}

/**
 * MailPort der Praxis. Der SMTP-Host der Praxis wird vor jeder Verbindung EINMAL aufgelöst und gegen
 * interne Netze geprüft (SSRF); nodemailer verbindet danach genau mit dieser geprüften IP (kein
 * DNS-Rebinding), das TLS-Zertifikat wird weiterhin gegen den Hostnamen geprüft.
 */
export async function mailPortFor(org: string): Promise<MailPort> {
  return (await mailPortWithPractice(org)).port;
}

async function mailPortWithPractice(org: string): Promise<{ port: MailPort; practice: Awaited<ReturnType<typeof practiceOf>> }> {
  const { settings, practice } = await resolveFor(org);
  return { port: await portFor(settings), practice };
}

async function portFor(settings: MailSettings): Promise<MailPort> {
  if (settings.kind === "smtp" && settings.source === "org") {
    let connectAddress: string;
    try {
      connectAddress = await resolvePublicAddress(settings.target.host);
    } catch (e) {
      throw new MailSendError(e instanceof UnsafeTargetError ? e.message : "SMTP-Server nicht erlaubt.", "EUNSAFE");
    }
    return mailAdapterFor(settings, factoryOverride, { connectAddress });
  }
  return mailAdapterFor(settings, factoryOverride);
}

/**
 * Plattform-Versand (SMTP_URL/SMTP_FROM) für Konto-E-Mails ohne Praxis-Bezug, z. B. „Passwort vergessen“.
 * Wirft MailNotConfiguredError, wenn in Produktion kein Plattform-SMTP gesetzt ist (Entwicklung: Testmodus).
 */
export function platformMailPort(env: Record<string, string | undefined> = process.env): MailPort {
  const settings = resolveMailSettings({ connection: null, env, practice: { name: "PodoHero", email: null }, platform: true });
  return mailAdapterFor(settings, factoryOverride);
}

export type MailContext = {
  purpose: string;
  /** Kontingent auf dem Plattform-Server (nur Terminerinnerungen haben ein eigenes) */
  quota?: MailQuota;
  /** Der Aufrufer versucht es bei erreichter Grenze selbst erneut (Erinnerungslauf) – dann kein Protokolleintrag je Versuch */
  retried?: boolean;
  userId?: string | null;
  entity?: string;
  entityId?: string;
};

/**
 * Kontingente für genau eine Mail belegen: Stundengrenze der Praxis, auf dem Plattform-Server (`relay`) dazu Grenze je
 * Empfänger (nur Erinnerungen) und Tageskontingent (dauerhaft gezählt). Lehnt eine Grenze ab, zählt keine: Die beiden im
 * Arbeitsspeicher werden zusammen ohne Unterbrechung geprüft und belegt und bei erreichtem Tageskontingent zurückgegeben.
 */
async function takeLimits(org: string, relay: boolean, quota: MailQuota, to?: string): Promise<void> {
  const reminder = relay && quota === "appointment_reminder";
  const recipient = reminder ? `${org}:${(to ?? "").trim().toLowerCase()}` : null;
  const verified = reminder ? await ownerAddressVerified(org) : true;
  // ab hier bis zum Tageskontingent kein await – parallele Mails können sich nicht dazwischenschieben
  if (limiter.exceeded(org)) throw new MailRateLimitError();
  if (recipient && !reminderRecipientLimiter.take(recipient)) throw new MailRecipientLimitError();
  limiter.take(org);
  if (!relay) return;
  const max = !reminder ? MAIL_RELAY_TRIAL_PER_DAY : verified ? MAIL_RELAY_TRIAL_REMINDERS_PER_DAY : MAIL_RELAY_UNVERIFIED_REMINDERS_PER_DAY;
  let taken = false;
  try {
    taken = await takeDailyQuota(org, reminder ? quota : "default", max);
  } finally {
    if (!taken) {
      limiter.giveBack(org);
      if (recipient) reminderRecipientLimiter.giveBack(recipient);
    }
  }
  if (!taken) throw reminder ? new MailRelayLimitError(quota, !verified) : new MailRelayLimitError();
}

/**
 * Bereitet einen Versand vor: Drosselung, Versandweg (Verbindung/Zugangsdaten) und – mit `branded` – Logo/Praxisname
 * werden JETZT aus der DB geladen. `send` greift danach nicht mehr auf die DB zu (nur Netzwerk) und kann daher
 * innerhalb einer offenen Transaktion laufen, ohne eine weitere Pool-Verbindung zu belegen. Das Protokoll
 * (`failed`/`succeeded`: Audit + Sync-Protokoll) schreibt der Aufrufer danach, außerhalb der Transaktion.
 * Wirft (bei Drosselung/fehlender Einrichtung) MailSendError/MailNotConfiguredError – bereits protokolliert.
 * Verbraucht ein Drossel-Kontingent: erst aufrufen, wenn die Nachricht fertig ist. Genau EIN `send` pro Vorbereitung
 * (ein zweiter Aufruf wirft), danach genau einmal `failed` oder `succeeded`.
 */
export async function prepareMail(org: string, ctx: MailContext, opts: { branded?: boolean; to?: string } = {}) {
  const fail = async (err: Error) => {
    // Erinnerung nur zurückgestellt: steht sichtbar im Erinnerungs-Protokoll; der Lauf versucht es alle 15 Minuten
    // erneut – ohne jedes Mal einen Eintrag im Protokoll der Praxis zu hinterlassen
    if ((ctx.retried || ctx.quota === "appointment_reminder") && isMailQuotaError(err)) return err;
    const message = err.message.slice(0, 300);
    await audit({ organizationId: org, userId: ctx.userId ?? null, action: "mail.failed", entity: ctx.entity, entityId: ctx.entityId, meta: { purpose: ctx.purpose, error: message, code: (err as MailSendError).code ?? null } }).catch(() => undefined);
    await logSync(org, "email_imap", { direction: "out", ok: false, message: `E-Mail (${ctx.purpose}): ${message}`, entity: ctx.entity, entityId: ctx.entityId }).catch(() => undefined);
    return err;
  };
  // Nur zugelassene Mails zählen (take) – sonst würden abgelehnte Versuche (z. B. Cron) das Fenster immer weiter füllen
  // und die Praxis bliebe dauerhaft gesperrt
  if (limiter.exceeded(org)) throw await fail(new MailRateLimitError());
  let port: MailPort;
  try {
    const r = await mailPortWithPractice(org);
    port = r.port;
    await takeLimits(org, !port.isMock && port.source === "platform" && relayRestricted(r.practice), ctx.quota ?? "default", opts.to);
  } catch (e) {
    throw await fail(e instanceof MailNotConfiguredError || e instanceof MailSendError ? e : toMailError(e));
  }
  const brand = opts.branded ? await brandingOf(org) : null;
  let used = false;
  let sentAttachments = 0;
  return {
    isMock: port.isMock,
    /** Nur Netzwerk (keine DB). Fehler kommen als MailSendError ohne Geheimnisse. */
    async send(msg: MailMessage): Promise<{ messageId: string }> {
      if (used) throw new Error("prepareMail: send darf nur einmal aufgerufen werden – für jede Nachricht neu vorbereiten.");
      used = true;
      const m = brand ? { ...msg, html: brandedMailHtml(msg.text, { practiceName: brand.name, logo: brand.logo }), attachments: [...(msg.attachments ?? []), brand.attachment] } : msg;
      sentAttachments = m.attachments?.length ?? 0;
      try {
        return { messageId: (await port.send(m)).messageId };
      } catch (e) {
        throw toMailError(e);
      }
    },
    /** Fehlschlag protokollieren (Audit „mail.failed“ + Sync-Protokoll) */
    failed: (err: Error) => fail(err),
    /** Erfolg protokollieren: Testmodus im Audit, echter Versand als Zähler im Sync-Protokoll (nur Zweck) */
    async succeeded(attachments = sentAttachments) {
      if (port.isMock) {
        await audit({ organizationId: org, userId: ctx.userId ?? null, action: "mail.mock", entity: ctx.entity, entityId: ctx.entityId, meta: { purpose: ctx.purpose, attachments } }).catch(() => undefined);
      } else {
        await logSync(org, "email_imap", { direction: "out", ok: true, message: `E-Mail (${ctx.purpose}) versendet` }).catch(() => undefined);
      }
    },
  };
}
/** Vorbereiteter Versand: genau ein `send`, danach `failed` oder `succeeded` (Anhangszahl inkl. Logo wird mitgezählt). */
export type PreparedMail = Awaited<ReturnType<typeof prepareMail>>;

/**
 * Sendet eine E-Mail für eine Praxis. Wirft MailSendError/MailNotConfiguredError (sichere Meldung).
 * Fehler werden immer protokolliert (Audit + Sync-Protokoll), nie mit Passwort oder Server-Antwort.
 */
export async function sendMail(org: string, msg: MailMessage, ctx: MailContext): Promise<{ messageId: string; mock: boolean }> {
  const quota = ctx.quota === "appointment_reminder" && LINK_RE.test(`${msg.subject} ${msg.text}`) ? "default" : ctx.quota;
  const mail = await prepareMail(org, { ...ctx, quota }, { to: msg.to });
  try {
    const res = await mail.send(msg);
    await mail.succeeded();
    return { messageId: res.messageId, mock: mail.isMock };
  } catch (e) {
    throw await mail.failed(toMailError(e));
  }
}

/**
 * MessagingPort-Hülle (Kanal „email_imap“) für bestehende Aufrufer – Rechnungsversand, Erinnerungen,
 * Posteingang. `isMock` wird nach der ersten Auswahl gesetzt.
 */
export async function mailMessagingPort(org: string, ctx: Omit<MailContext, "purpose"> & { purpose?: string } = {}): Promise<MessagingPort> {
  const settings = await mailSettingsFor(org);
  const isMock = settings.kind === "mock";
  return {
    provider: "email_imap",
    isMock,
    async send(m: OutboundMessage) {
      const branded = await brandedMailParts(org, m.body);
      const r = await sendMail(
        org,
        { to: m.to.trim(), subject: m.subject ?? "", text: m.body, attachments: m.attachments, ...(branded ? { html: branded.html, attachments: [...(m.attachments ?? []), branded.logo] } : {}) },
        { purpose: ctx.purpose ?? "message", ...ctx },
      );
      return { externalId: r.messageId };
    },
    parseInbound: () => [],
  };
}

/**
 * HTML-Teil mit dem vollständigen Praxis-Logo (ersatzweise dem Zeichen) für E-Mails an Patient:innen
 * (Termine, Erinnerungen, Rechnungen, Antworten). Ohne Logo bleibt es bei reinem Text wie bisher.
 */
export async function brandedMailParts(org: string, text: string) {
  const brand = await brandingOf(org);
  if (!brand) return null;
  return { html: brandedMailHtml(text, { practiceName: brand.name, logo: brand.logo }), logo: brand.attachment };
}

/** Logo + Praxisname für gebrandete E-Mails (ohne Logo: null → reiner Text). */
async function brandingOf(org: string) {
  const logo = await loadLogo(org, "full", { fallback: true }).catch(() => null);
  if (!logo) return null;
  const { name } = await practiceOf(org);
  return { name, logo, attachment: { filename: logo.mime === "image/png" ? "logo.png" : "logo.jpg", contentType: logo.mime, data: logo.bytes, cid: LOGO_CID } };
}

// ───────────── Einstellungen (Schnittstellen-Seite) ─────────────

export async function mailOverview(auth: AuthContext) {
  assertCan(auth, "integrations.manage");
  const s = await mailSettingsFor(auth.organization.id);
  return { kind: s.kind, source: s.kind === "smtp" ? s.source : null, description: describeMailSettings(s), ratePerHour: MAIL_RATE_PER_HOUR };
}

/** Testmail an eine Adresse (Standard: eigene Anmeldeadresse). */
export async function sendTestMail(auth: AuthContext, to?: string | null) {
  assertCan(auth, "integrations.manage");
  const target = (to ?? "").trim() || auth.user.email;
  if (!isEmail(target)) throw new MailSendError("Bitte eine gültige E-Mail-Adresse angeben.", "EENVELOPE");
  const org = auth.organization.id;
  const r = await sendMail(
    org,
    {
      to: target,
      subject: `Testmail aus PodoHero – ${auth.organization.name}`,
      text: [
        "Guten Tag,",
        "",
        "dies ist eine Testmail aus PodoHero. Wenn Sie diese Nachricht lesen, funktioniert der E-Mail-Versand Ihrer Praxis.",
        "Bitte prüfen Sie auch, ob die Mail im Spam-Ordner gelandet ist – dann SPF/DKIM/DMARC der Absenderdomain prüfen.",
        "",
        "Mit freundlichen Grüßen",
        "PodoHero",
      ].join("\n"),
    },
    { purpose: "test", userId: auth.user.id },
  );
  await logSync(org, "email_imap", { direction: "test", ok: true, message: r.mock ? "Testmail: Testmodus – nicht wirklich versendet" : "Testmail versendet" });
  await audit({ organizationId: org, userId: auth.user.id, action: "mail.test", meta: { mock: r.mock } });
  return { to: target, mock: r.mock };
}
