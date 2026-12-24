import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db, withOrg, type Tx } from "@/db";
import { appointmentServices, appointments, consents, messages, organizations, patientLinks, patients, reminderLog, services, waitlist } from "@/db/schema";
import { audit } from "@/lib/audit";
import { log } from "@/lib/log";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { dateDe, timeDe } from "@/lib/format";
import { hashPortalToken, isPortalToken, newPortalToken } from "@/lib/portal";
import { chooseChannel, grantedConsents, noRemindersFlag, type ReminderChannel } from "@/lib/reminders";
import { isDeceased } from "@/lib/patient-deceased";
import { entitlements } from "@/lib/plans";
import { notDeceased } from "./patient-deceased";
import { type OfferPreview,
  describeWishes,
  matchWaitlist,
  OFFER_KIND,
  OFFER_PURPOSE,
  offerExpiry,
  normalizeWishes,
  offerText,
  wishesOfRow,
  type WaitlistWishes,
} from "@/lib/waitlist";
import { deliveryUnclear } from "@/integrations/delivery";
import { describeError } from "@/integrations/test-connection";
import type { MessagingPort, MessagingProvider } from "@/integrations/types";
import { isCalendarMember } from "./appointments";
import { storedPracticeHours } from "@/lib/opening-hours";
import { slotCheck, slotProblem } from "./slot-availability";
import { adapterFor } from "./integrations";
import { mailMessagingPort } from "./mail";
import { availableChannels, channelMissingReason, isNotConfigured } from "./message-channels";

const PROVIDER: Record<ReminderChannel, MessagingProvider> = { email: "email_imap", sms: "sms", whatsapp: "whatsapp" };
const REMINDER_CONSENTS = ["email_reminders", "sms_reminders", "whatsapp"] as const;
export const offerKey = (linkId: string) => `wloffer:${linkId}`;
const wlCols = { wishes: waitlist.wishes, serviceIds: waitlist.serviceIds, weekdays: waitlist.weekdays, dayparts: waitlist.dayparts, note: waitlist.note, notifyWanted: waitlist.notifyWanted };

/**
 * Basis-URL für Angebots-Links: absolut und HTTPS (Token im Link = Annahme im Namen der Person). http nur für
 * localhost (Entwicklung/E2E). null → kein Versand.
 */
export function offerBaseUrl(raw: string | undefined | null): string | null {
  try {
    const u = new URL(String(raw ?? "").trim());
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
    if (u.username || u.password || u.search || u.hash) return null;
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}
const shortName = (first: string | null, last: string) => `${first ?? ""} ${last.slice(0, 1)}.`.trim();

export type OfferDeps = {
  now?: Date;
  getPort?: (org: string, provider: MessagingProvider) => Promise<MessagingPort>;
  /** eingerichtete Versandwege (Standard: aus den Schnittstellen der Praxis; mit eigenem getPort: alle) */
  available?: ReadonlySet<ReminderChannel>;
  /** Basis-URL für den Link (Standard: PUBLIC_URL) */
  baseUrl?: string;
  /**
   * Nur die erste Angebotswelle dieser Absage verschicken: gab es seit der Absage (appointments.updated_at) schon
   * ein Angebot zum Termin, nichts tun. Für den verzögerten Versand nach einer Absage (after() und Cron-Nachlauf
   * können sonst gleichzeitig je eine Welle schicken). Geprüft unter der wl:-Sperre.
   */
  onlyFirstWave?: boolean;
  /**
   * Geplant für die Absage mit diesem Zeitstempel (appointments.updated_at): wurde der Termin seither erneut
   * geändert (z. B. Rückgängig + neue Absage), gilt die Planung nicht mehr – die neue Absage hat ihre eigene Frist.
   */
  cancelledAt?: Date;
};

/**
 * Höchstens so viele Angebote je Person und Termin in OFFER_LIMIT_WINDOW_MS (zählt auch widerrufene): eine Schleife
 * aus Absage und „Rückgängig“ darf dieselbe Person nicht mit Angeboten überschütten.
 */
export const OFFER_LIMIT_PER_SLOT = 2;
export const OFFER_LIMIT_WINDOW_MS = 24 * 3600_000;

/** Praxis, wenn sie Angebote verschicken darf (pastDueSince gehört dazu: Kulanz im Zahlungsverzug) – null bei beantragter Löschung oder im Nur-Lesen-Modus (Abo/Testphase abgelaufen) */
async function offeringOrg(org: string, now: Date) {
  const [o] = await db
    .select({ name: organizations.name, phone: organizations.phone, deletionRequestedAt: organizations.deletionRequestedAt, plan: organizations.plan, subscriptionStatus: organizations.subscriptionStatus, trialEndsAt: organizations.trialEndsAt, currentPeriodEnd: organizations.currentPeriodEnd, pastDueSince: organizations.pastDueSince, seats: organizations.seats })
    .from(organizations)
    .where(eq(organizations.id, org));
  return !o || o.deletionRequestedAt || entitlements(o, now).readOnly ? null : o;
}

/** Warum keine Nachricht? kein Wunsch bzw. keine Einwilligung/Adresse („consent“) oder erlaubter Weg nicht eingerichtet */
type ManualReason = "consent" | { missing: ReminderChannel };

type Slot = { id: string; patientId: string | null; therapistId: string | null; startsAt: Date; endsAt: Date };

/**
 * Wer bekäme ein Angebot für den frei gewordenen Termin? Nur lesend – benutzt vom Versand (offerFreedSlot, dort unter
 * Sperre) und von der Vorschau nach dem Absagen (previewFreedSlot), damit Meldung und Versand dieselbe Auswahl treffen.
 */
async function selectForSlot(tx: Tx, org: string, a: Slot, now: Date, available?: ReadonlySet<ReminderChannel>) {
  const expiresAt = offerExpiry(a.startsAt, now);
  if (!expiresAt) return { skipped: "too_soon" as const };
  // Zeit bei dieser Behandler:in inzwischen belegt oder sie ist nicht da (Krankheit, Sperrzeit, Dienstplan)?
  const check = await slotCheck(tx, org, { therapistId: a.therapistId, start: a.startsAt, end: a.endsAt, excludeId: a.id });
  if (check) return { skipped: check.problem, blocked: check.problem === "unavailable" ? check.reason : undefined };
  const serviceIds = (
    await tx.select({ id: appointmentServices.serviceId }).from(appointmentServices).where(and(eq(appointmentServices.organizationId, org), eq(appointmentServices.appointmentId, a.id)))
  ).map((s) => s.id);
  const svcList = await tx.select({ id: services.id, name: services.name, code: services.code }).from(services).where(eq(services.organizationId, org));
  const entries = await tx
    .select({ id: waitlist.id, patientId: waitlist.patientId, createdAt: waitlist.createdAt, ...wlCols })
    .from(waitlist)
    .innerJoin(patients, eq(patients.id, waitlist.patientId))
    .where(and(eq(waitlist.organizationId, org), isNull(waitlist.resolvedAt), isNull(patients.archivedAt), notDeceased()));
  if (!entries.length) return { skipped: "no_entries" as const };
  // schon für diesen Termin angeboten oder anderes Angebot noch offen → nicht erneut
  // (außer das Angebot wurde durch „Rückgängig“ widerrufen – dann bei einer erneuten Absage wieder berücksichtigen,
  // aber höchstens OFFER_LIMIT_PER_SLOT Angebote je Person und Termin in 24 h, widerrufene mitgezählt)
  const already = await tx
    .select({ patientId: reminderLog.patientId })
    .from(reminderLog)
    .where(and(eq(reminderLog.organizationId, org), eq(reminderLog.kind, OFFER_KIND), eq(reminderLog.appointmentId, a.id), isNull(reminderLog.revokedAt)));
  const limited = await tx
    .select({ patientId: reminderLog.patientId })
    .from(reminderLog)
    .where(and(eq(reminderLog.organizationId, org), eq(reminderLog.kind, OFFER_KIND), eq(reminderLog.appointmentId, a.id), gt(reminderLog.at, new Date(now.getTime() - OFFER_LIMIT_WINDOW_MS))))
    .groupBy(reminderLog.patientId)
    .having(sql`count(*) >= ${OFFER_LIMIT_PER_SLOT}`);
  const activeOffers = await tx
    .select({ patientId: patientLinks.patientId })
    .from(patientLinks)
    .where(and(eq(patientLinks.organizationId, org), eq(patientLinks.purpose, OFFER_PURPOSE), isNull(patientLinks.revokedAt), isNull(patientLinks.usedAt), gt(patientLinks.expiresAt, now)));
  const exclude = [a.patientId, ...already.map((x) => x.patientId), ...limited.map((x) => x.patientId), ...activeOffers.map((x) => x.patientId)].filter((x): x is string => !!x);
  const candidates = entries.map((e) => ({ id: e.id, patientId: e.patientId, createdAt: e.createdAt, wishes: wishesOfRow(e, svcList) }));
  const picked = matchWaitlist(candidates, { startsAt: a.startsAt, endsAt: a.endsAt, serviceIds }, { excludePatientIds: exclude });
  if (!picked.length) return { skipped: "no_match" as const };
  const ids = picked.map((p) => p.patientId);
  const ps = await tx
    .select({ id: patients.id, firstName: patients.firstName, lastName: patients.lastName, email: patients.email, phoneMobile: patients.phoneMobile, phoneLandline: patients.phoneLandline, preferredChannel: patients.preferredChannel, extra: patients.extra })
    .from(patients)
    .where(and(eq(patients.organizationId, org), inArray(patients.id, ids)));
  const cons = await tx
    .select({ patientId: consents.patientId, type: consents.type, granted: consents.granted, recordedAt: consents.recordedAt })
    .from(consents)
    .where(and(eq(consents.organizationId, org), inArray(consents.patientId, ids), inArray(consents.type, [...REMINDER_CONSENTS])))
    .orderBy(desc(consents.recordedAt));
  // ausdrücklich keine Nachricht gewünscht (null = Altbestand, nicht festgehalten → wie bisher)
  const callOnly = new Set(entries.filter((e) => e.notifyWanted === false && picked.some((c) => c.id === e.id)).map((e) => e.patientId));
  /** Versandweg mit Einwilligung, der auch eingerichtet ist – sonst der Grund (→ Anruf-Vorschlag) */
  const channelOf = (p: (typeof ps)[number]): { channel: ReminderChannel; to: string } | { manual: ManualReason } => {
    if (callOnly.has(p.id)) return { manual: "consent" };
    const extra = (p.extra ?? {}) as Record<string, unknown>;
    const who = { id: p.id, firstName: p.firstName, email: p.email, phoneMobile: p.phoneMobile, preferredChannel: p.preferredChannel, noReminders: noRemindersFlag(extra), deceased: isDeceased(extra) };
    const granted = grantedConsents(cons.filter((r) => r.patientId === p.id));
    const usable = chooseChannel(who, granted, available);
    if (usable) return usable;
    const wanted = chooseChannel(who, granted);
    return { manual: wanted ? { missing: wanted.channel } : "consent" };
  };
  return { expiresAt, picked, ps, svcList, channelOf };
}

/** Ergebnis ohne Links/Tokens (die stehen nur in der versendeten Nachricht). */
export type OfferSummary = { offered: number; manual: number; skipped?: string };

/**
 * Ein Termin wurde abgesagt (Praxis, Patientenportal; beim KI-Telefon sagt die Praxis nach Prüfung ab):
 * passende Wartelisten-Einträge bekommen ein Einmal-Angebot – nur mit Einwilligung für den Kanal.
 * Personen ohne Einwilligung erscheinen im Posteingang als Vorschlag „bitte anrufen“.
 * Mehrfachaufruf für denselben Termin bietet niemandem doppelt an (Sperre je Termin + Protokoll).
 */
export async function offerFreedSlot(org: string, appointmentId: string, deps: OfferDeps = {}): Promise<OfferSummary> {
  const now = deps.now ?? new Date();
  if (!z.uuid().safeParse(appointmentId).success) return { offered: 0, manual: 0, skipped: "invalid" };
  const o = await offeringOrg(org, now);
  if (!o) return { offered: 0, manual: 0, skipped: "org" };
  const base = offerBaseUrl(deps.baseUrl ?? process.env.PUBLIC_URL);
  if (!base) return { offered: 0, manual: 0, skipped: "no_https_url" };

  const available = deps.available ?? (deps.getPort ? undefined : await availableChannels(org));

  type Planned = { linkId: string; token: string; patientId: string; firstName: string | null; label: string; channel: ReminderChannel; to: string; expiresAt: Date };
  const prepared = await withOrg(org, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wl:${org}:${appointmentId}`}, 0))`);
    // Zeilensperre: „Rückgängig“ (changeAppointmentStatus sperrt dieselbe Zeile) wartet, bis die neuen Links committet
    // sind, und widerruft sie dann mit – ohne Sperre könnte es zwischen diesem Lesen und dem Commit durchlaufen und die
    // gerade entstehenden Links nicht sehen. Reihenfolge hier: wl:-Sperre → Zeile; dort: book:-Sperre → Zeile (kein Zyklus).
    const [a] = await tx
      .select({ id: appointments.id, patientId: appointments.patientId, therapistId: appointments.therapistId, startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status, updatedAt: appointments.updatedAt })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, appointmentId)))
      .for("update");
    if (!a || a.status !== "cancelled") return { skipped: "not_cancelled" as const };
    if (deps.cancelledAt && a.updatedAt.getTime() !== deps.cancelledAt.getTime()) return { skipped: "superseded" as const };
    if (deps.onlyFirstWave) {
      const [wave] = await tx
        .select({ id: reminderLog.id })
        .from(reminderLog)
        .where(and(eq(reminderLog.organizationId, org), eq(reminderLog.kind, OFFER_KIND), eq(reminderLog.appointmentId, a.id), gte(reminderLog.at, a.updatedAt), isNull(reminderLog.revokedAt)))
        .limit(1);
      if (wave) return { skipped: "already_offered" as const };
    }
    const sel = await selectForSlot(tx, org, a, now, available);
    if ("skipped" in sel) return { skipped: sel.skipped };
    const { expiresAt, picked, ps, svcList, channelOf } = sel;
    const planned: Planned[] = [];
    const manual: { patientId: string; name: string; wishes: string; reason: ManualReason }[] = [];
    for (const c of picked) {
      const p = ps.find((x) => x.id === c.patientId);
      if (!p) continue;
      const ch = channelOf(p);
      const label = shortName(p.firstName, p.lastName);
      if ("manual" in ch) {
        const why = ch.manual === "consent" ? "keine Einwilligung/Adresse oder keine Nachricht gewünscht" : channelMissingReason(ch.manual.missing);
        manual.push({ reason: ch.manual, patientId: p.id, name: `${p.firstName ?? ""} ${p.lastName}`.trim(), wishes: describeWishes(c.wishes, svcList) });
        // auch ohne Versand protokollieren → beim nächsten Aufruf nicht erneut vorschlagen
        await tx
          .insert(reminderLog)
          .values({ organizationId: org, patientId: p.id, appointmentId: a.id, kind: OFFER_KIND, channel: "none", status: "skipped", detail: `${why} – Anruf-Vorschlag im Posteingang`, dedupeKey: `wloffer-manual:${a.id}:${p.id}` })
          .onConflictDoNothing({ target: [reminderLog.organizationId, reminderLog.dedupeKey] });
        continue;
      }
      const token = newPortalToken();
      const linkId = randomUUID();
      // Einmal-Link (höchstens ein aktives Angebot je Person – partieller Unique-Index), direkt mit dem freien Termin verknüpft
      const ins = await tx
        .insert(patientLinks)
        .values({ id: linkId, organizationId: org, patientId: p.id, purpose: OFFER_PURPOSE, tokenHash: hashPortalToken(token), expiresAt, appointmentId: a.id })
        .onConflictDoNothing()
        .returning({ id: patientLinks.id });
      if (!ins.length) continue;
      await tx.insert(reminderLog).values({ organizationId: org, patientId: p.id, appointmentId: a.id, kind: OFFER_KIND, channel: ch.channel, status: "pending", dedupeKey: offerKey(linkId) });
      planned.push({ linkId, token, patientId: p.id, firstName: p.firstName, label, channel: ch.channel, to: ch.to, expiresAt });
    }
    return { slot: a, planned, manual };
  });
  if ("skipped" in prepared) return { offered: 0, manual: 0, skipped: prepared.skipped };

  const { slot, planned, manual } = prepared;
  const getPort = deps.getPort ?? ((orgId: string, p: MessagingProvider) => (p === "email_imap" ? mailMessagingPort(orgId, { purpose: "reminder" }) : adapterFor(orgId, p)));
  const ports = new Map<MessagingProvider, MessagingPort | Error>();
  const sent: string[] = [];
  /** Testmodus (Mock-Adapter): nur protokolliert, nicht wirklich versendet */
  const testOnly: string[] = [];
  const failed: string[] = [];
  /** Gründe der Fehlschläge (ohne Zugangsdaten) – die Praxis soll wissen, warum nichts rausging */
  const failReasons = new Set<string>();
  const unclear: string[] = [];
  // Versandnachweis; ein Widerruf durch „Rückgängig“ steht davon unabhängig in revoked_at
  const setLog = (linkId: string, status: "unclear" | "sent" | "failed", detail: string) =>
    withOrg(org, (tx) => tx.update(reminderLog).set({ status, detail }).where(and(eq(reminderLog.organizationId, org), eq(reminderLog.dedupeKey, offerKey(linkId)))));
  const problem = (step: string, linkId: string, e: unknown) => log.error("waitlist.step_failed", { organizationId: org, step, linkId, error: describeError(e) });
  for (const r of planned) {
    const url = `${base}/portal/angebot/${r.token}`;
    const text = offerText(o, r.firstName, slot.startsAt, url, r.expiresAt);
    let port: MessagingPort;
    let externalId: string;
    try {
      const provider = PROVIDER[r.channel];
      if (!ports.has(provider)) ports.set(provider, await getPort(org, provider).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))));
      const p = ports.get(provider)!;
      if (p instanceof Error) throw p;
      port = p;
      // „Rückgängig“ kann nach dem Commit oben (während des Versands an andere) gelaufen sein → widerrufenen Link nicht
      // mehr verschicken. Ein Widerruf direkt nach dieser Prüfung lässt die Nachricht noch rausgehen; der Link ist dann
      // aber ungültig (Annahme prüft revoked_at unter der Buchungssperre, Seite zeigt „vergeben“).
      const [link] = await db.select({ revokedAt: patientLinks.revokedAt }).from(patientLinks).where(and(eq(patientLinks.organizationId, org), eq(patientLinks.id, r.linkId)));
      if (!link || link.revokedAt) {
        await withOrg(org, (tx) =>
          tx
            .update(reminderLog)
            .set({ status: "skipped", detail: "nicht versendet – Angebot vor dem Versand widerrufen" })
            .where(and(eq(reminderLog.organizationId, org), eq(reminderLog.dedupeKey, offerKey(r.linkId)))),
        );
        continue;
      }
      // wie bei den Erinnerungen: ab der Übergabe „unclear“, bis das Ergebnis gespeichert ist
      await setLog(r.linkId, "unclear", "an den Anbieter übergeben, Ergebnis nicht gespeichert");
      externalId = (await port.send({ to: r.to, body: text.body, subject: r.channel === "email" ? text.subject : undefined })).externalId;
    } catch (e) {
      // womöglich zugestellt → Link bleibt gültig; sicher nicht zugestellt → Link sofort ungültig
      const maybe = deliveryUnclear(e);
      (maybe ? unclear : failed).push(r.label);
      if (!maybe) failReasons.add(isNotConfigured(e) ? channelMissingReason(r.channel) : describeError(e));
      if (!maybe) await db.update(patientLinks).set({ revokedAt: new Date() }).where(and(eq(patientLinks.organizationId, org), eq(patientLinks.id, r.linkId)));
      await setLog(r.linkId, maybe ? "unclear" : "failed", `${maybe ? "Ausgang unklar: " : ""}${describeError(e)}`.slice(0, 300)).catch((err: unknown) => problem("status", r.linkId, err));
      continue;
    }
    // ab hier gilt: gesendet – ein Fehler beim Speichern macht den zugestellten Link nicht mehr ungültig
    (port.isMock ? testOnly : sent).push(`${r.label} (${r.channel === "email" ? "E-Mail" : r.channel === "sms" ? "SMS" : "WhatsApp"})`);
    await setLog(r.linkId, "sent", port.isMock ? "Testmodus – nicht wirklich versendet" : `versendet (${externalId})`.slice(0, 200)).catch((e: unknown) => problem("status", r.linkId, e));
    try {
      // Im Verlauf ohne Link (nur der Hash ist gespeichert)
      await withOrg(org, (tx) =>
        tx.insert(messages).values({
          organizationId: org,
          patientId: r.patientId,
          channel: r.channel,
          direction: "outbound",
          toAddress: r.to,
          subject: r.channel === "email" ? text.subject : null,
          body: text.body.replace(url, "[persönlicher Link]"),
          status: "answered",
          externalId,
          threadKey: r.to,
        }),
      );
    } catch (e) {
      problem("verlauf", r.linkId, e);
    }
  }

  const notSetUp = manual.filter((m) => m.reason !== "consent");
  const noConsent = manual.length - notSetUp.length;
  if (sent.length || testOnly.length || failed.length || unclear.length || manual.length) {
    const when = `${dateDe(slot.startsAt)} um ${timeDe(slot.startsAt)} Uhr`;
    await withOrg(org, (tx) =>
      tx.insert(messages).values({
        organizationId: org,
        patientId: null,
        channel: "none",
        direction: "inbound",
        subject: `Warteliste: freier Termin ${when}`,
        body: [
          sent.length || unclear.length
            ? `Der abgesagte Termin am ${when} wurde der Warteliste angeboten. Wer zuerst annimmt, bekommt ihn automatisch (Status „geplant“).`
            : `Der abgesagte Termin am ${when} ist wieder frei.`,
          sent.length ? `Angebot verschickt an: ${sent.join(", ")}.` : null,
          unclear.length ? `Versand unklar, womöglich zugestellt (der Link gilt): ${unclear.join(", ")}.` : null,
          testOnly.length ? `Testmodus, nicht versendet: ${testOnly.join(", ")}.` : null,
          failed.length ? `Versand fehlgeschlagen: ${failed.join(", ")}. Grund: ${[...failReasons].join("; ")} Bitte ruf diese Personen an.` : null,
          notSetUp.length ? `${notSetUp.length} passende Person(en) konnten keine Nachricht bekommen: ${[...new Set(notSetUp.map((m) => channelMissingReason((m.reason as { missing: ReminderChannel }).missing)))].join(" ")} Bitte ruf an – die Vorschläge stehen als eigene Nachrichten bei der jeweiligen Akte.` : null,
          noConsent ? `${noConsent} passende Person(en) ohne Einwilligung für Nachrichten oder ohne Wunsch danach – Anruf-Vorschläge stehen als eigene Nachrichten bei der jeweiligen Akte.` : null,
        ]
          .filter(Boolean)
          .join("\n"),
        status: "new",
        threadKey: `waitlist:${slot.id}`,
      }),
    );
  }
  // Anruf-Vorschläge je Person an der Akte (keine Telefonnummer/Wünsche als Kopie in einer allgemeinen Nachricht)
  if (manual.length) {
    const when = `${dateDe(slot.startsAt)} um ${timeDe(slot.startsAt)} Uhr`;
    await withOrg(org, (tx) =>
      tx.insert(messages).values(
        manual.map((m) => ({
          organizationId: org,
          patientId: m.patientId,
          channel: "none" as const,
          direction: "inbound" as const,
          subject: `Warteliste: bitte anrufen – freier Termin ${when}`,
          body: `Der freie Termin am ${when} passt zum Wartelisten-Wunsch (${m.wishes}) von ${m.name}. ${m.reason === "consent" ? "Eine Nachricht ist nicht gewünscht oder nicht erlaubt (keine Einwilligung)." : `Eine Nachricht konnte nicht raus: ${channelMissingReason(m.reason.missing)}`} Bitte ggf. anrufen (Telefon in der Akte).`,
          status: "suggested" as const,
          aiSuggestion: "Vorschlag: Person anrufen und den freien Termin anbieten.",
          threadKey: `waitlist:${slot.id}:${m.patientId}`,
        })),
      ),
    );
  }
  await audit({ organizationId: org, action: "waitlist.offer", entity: "appointment", entityId: slot.id, meta: { offered: sent.length + testOnly.length, failed: failed.length, unclear: unclear.length, manual: manual.length } });
  return { offered: sent.length + testOnly.length, manual: manual.length };
}

/**
 * Was passiert mit der Warteliste, wenn dieser (gerade abgesagte) Termin frei bleibt? Liest nur, verschickt nichts.
 * Wird die Zeit nicht angeboten (Abwesenheit, Feiertag, Sperrzeit, außerhalb der Zeiten), steht der Grund dabei.
 * null = keine Aussage (Termin nicht abgesagt, Warteliste leer, zu kurzfristig, Zeit schon belegt, Versand nicht möglich).
 */
export async function previewFreedSlot(auth: AuthContext, appointmentId: string, { now = new Date(), baseUrl = process.env.PUBLIC_URL }: { now?: Date; baseUrl?: string } = {}): Promise<OfferPreview | null> {
  assertCan(auth, "appointments.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(appointmentId).success) return null;
  // dieselben Bedingungen wie offerFreedSlot – was nicht verschickt wird, wird auch nicht angekündigt
  if (!offerBaseUrl(baseUrl) || !(await offeringOrg(org, now))) return null;
  const available = await availableChannels(org);
  return withOrg(org, async (tx) => {
    const [a] = await tx
      .select({ id: appointments.id, patientId: appointments.patientId, therapistId: appointments.therapistId, startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, appointmentId)));
    if (!a || a.status !== "cancelled") return null;
    const sel = await selectForSlot(tx, org, a, now, available);
    if ("skipped" in sel) {
      if (sel.skipped === "no_match") return { offers: 0, calls: 0 };
      if (!("blocked" in sel) || !sel.blocked) return null;
      // nur sagen, wenn überhaupt jemand wartet
      const [waiting] = await tx
        .select({ id: waitlist.id })
        .from(waitlist)
        .innerJoin(patients, eq(patients.id, waitlist.patientId))
        .where(and(eq(waitlist.organizationId, org), isNull(waitlist.resolvedAt), isNull(patients.archivedAt), notDeceased()))
        .limit(1);
      if (!waiting) return null;
      const [o] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org));
      const hoursMissing = sel.blocked === "hours" && !storedPracticeHours(o?.settings) && auth.can("settings.manage");
      return { offers: 0, calls: 0, blocked: sel.blocked, ...(hoursMissing ? { hoursMissing } : {}) };
    }
    const offers = sel.ps.filter((p) => !("manual" in sel.channelOf(p))).length;
    return { offers, calls: sel.ps.length - offers };
  });
}

/** Für Aufrufer nach einer Absage: Fehler im Angebot dürfen die Absage nie scheitern lassen. */
export async function offerFreedSlotSafe(org: string, appointmentId: string) {
  try {
    return await offerFreedSlot(org, appointmentId);
  } catch (e) {
    await audit({ organizationId: org, action: "waitlist.offer_failed", entity: "appointment", entityId: appointmentId, meta: { error: describeError(e).slice(0, 200) } }).catch(() => undefined);
    return null;
  }
}

// ───────────── Angebot annehmen (öffentlich, Einmal-Link) ─────────────

export type OfferView =
  | { state: "valid"; organizationId: string; startsAt: Date; endsAt: Date; practice: { name: string; phone: string | null }; firstName: string | null }
  | { state: "taken" | "expired" | "accepted"; /** persönlicher Link noch nicht abgelaufen (für Impressum/Datenschutz) */ linkValid: boolean; organizationId: string; practice: { name: string; phone: string | null }; startsAt?: Date }
  | { state: "invalid" };

async function findOffer(token: string, now: Date) {
  if (!isPortalToken(token)) return null;
  // patient_links hat bewusst keine RLS (Lookup nur über den Token-Hash, wie sessions; drizzle/0007) – danach wird
  // ausschließlich im Mandantenkontext der gefundenen Praxis gelesen.
  const [l] = await db
    .select({ id: patientLinks.id, organizationId: patientLinks.organizationId, patientId: patientLinks.patientId, purpose: patientLinks.purpose, expiresAt: patientLinks.expiresAt, usedAt: patientLinks.usedAt, revokedAt: patientLinks.revokedAt, appointmentId: patientLinks.appointmentId })
    .from(patientLinks)
    .where(eq(patientLinks.tokenHash, hashPortalToken(token)))
    .limit(1);
  if (!l || l.purpose !== OFFER_PURPOSE || !l.appointmentId) return null;
  const [row] = await db
    .select({ name: organizations.name, phone: organizations.phone, deletionRequestedAt: organizations.deletionRequestedAt, plan: organizations.plan, subscriptionStatus: organizations.subscriptionStatus, trialEndsAt: organizations.trialEndsAt, currentPeriodEnd: organizations.currentPeriodEnd, pastDueSince: organizations.pastDueSince, seats: organizations.seats })
    .from(organizations)
    .where(eq(organizations.id, l.organizationId));
  if (!row) return null;
  const o = { name: row.name, phone: row.phone };
  // Löschung beantragt oder Praxis im Nur-Lesen-Modus (Abo/Testphase abgelaufen): Angebot nicht mehr annehmbar
  const blocked = !!row.deletionRequestedAt || entitlements(row, now).readOnly;
  const slot = await withOrg(l.organizationId, async (tx) => {
    const [a] = await tx
      .select({ id: appointments.id, startsAt: appointments.startsAt, endsAt: appointments.endsAt, therapistId: appointments.therapistId, locationId: appointments.locationId, title: appointments.title })
      .from(appointments)
      .where(and(eq(appointments.organizationId, l.organizationId), eq(appointments.id, l.appointmentId!)));
    return a ?? null;
  });
  if (!slot) return null;
  return { link: l, practice: o, slot, blocked };
}

/** Anzeige der Angebotsseite (ohne Annahme – Link-Vorschauen/Scanner lösen nichts aus). */
export async function loadOffer(token: string, now = new Date()): Promise<OfferView> {
  const f = await findOffer(token, now);
  if (!f) return { state: "invalid" };
  const { link, practice, slot } = f;
  const { organizationId } = link;
  const linkValid = link.expiresAt > now;
  if (f.blocked) return { state: "expired", linkValid, organizationId, practice };
  if (link.usedAt) return { state: "accepted", linkValid, organizationId, practice, startsAt: slot.startsAt };
  if (link.revokedAt) return { state: "taken", linkValid, organizationId, practice };
  if (link.expiresAt <= now || slot.startsAt <= now) return { state: "expired", linkValid, organizationId, practice };
  const taken = await withOrg(link.organizationId, (tx) => slotProblem(tx, link.organizationId, { therapistId: slot.therapistId, start: slot.startsAt, end: slot.endsAt, excludeId: slot.id }));
  if (taken) return { state: "taken", linkValid, organizationId, practice };
  const [p] = await withOrg(link.organizationId, (tx) => tx.select({ firstName: patients.firstName }).from(patients).where(and(eq(patients.organizationId, link.organizationId), eq(patients.id, link.patientId))));
  return { state: "valid", organizationId, startsAt: slot.startsAt, endsAt: slot.endsAt, practice, firstName: p?.firstName ?? null };
}

export type AcceptResult = { ok: true; message: string; appointmentId: string } | { ok: false; state: "taken" | "expired" | "invalid" | "accepted"; error: string };

const TAKEN_MSG = "Leider schon vergeben – jemand anderes war schneller. Sie bleiben auf der Warteliste.";
const UNAVAILABLE_MSG = "Dieser Termin ist leider nicht mehr verfügbar. Sie bleiben auf der Warteliste.";

/**
 * Annahme: wer zuerst bestätigt, bekommt den Termin. Gleiche Buchungssperre wie /buchen und das Portal;
 * darin werden Link-Zustand und Überschneidung erneut geprüft. Danach werden alle anderen Angebote
 * für diesen Termin widerrufen.
 */
export async function acceptOffer(token: string, now = new Date()): Promise<AcceptResult> {
  const f = await findOffer(token, now);
  if (!f) return { ok: false, state: "invalid", error: "Der Link ist ungültig." };
  if (f.blocked) return { ok: false, state: "expired", error: "Das Angebot ist abgelaufen." };
  const { practice } = f;
  const org = f.link.organizationId;
  let slot = f.slot;
  const res = await withOrg(org, async (tx): Promise<AcceptResult> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"book:" + org}, 0))`);
    const [l] = await tx.select().from(patientLinks).where(and(eq(patientLinks.organizationId, org), eq(patientLinks.id, f.link.id))).for("update");
    if (!l) return { ok: false, state: "invalid", error: "Der Link ist ungültig." };
    if (l.usedAt) return { ok: false, state: "accepted", error: "Sie haben diesen Termin bereits angenommen." };
    if (l.revokedAt) return { ok: false, state: "taken", error: TAKEN_MSG };
    // Ursprungstermin UNTER der Sperre neu laden: nur ein weiterhin abgesagter Termin mit unveränderten Zeiten wird vergeben
    const [cur] = await tx
      .select({ id: appointments.id, status: appointments.status, startsAt: appointments.startsAt, endsAt: appointments.endsAt, therapistId: appointments.therapistId, locationId: appointments.locationId, title: appointments.title })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, slot.id)))
      .for("update");
    if (!cur || cur.status !== "cancelled" || cur.startsAt.getTime() !== slot.startsAt.getTime() || cur.endsAt.getTime() !== slot.endsAt.getTime()) {
      await tx.update(patientLinks).set({ revokedAt: now }).where(and(eq(patientLinks.organizationId, org), eq(patientLinks.id, l.id)));
      return { ok: false, state: "taken", error: TAKEN_MSG };
    }
    slot = { id: cur.id, startsAt: cur.startsAt, endsAt: cur.endsAt, therapistId: cur.therapistId, locationId: cur.locationId, title: cur.title };
    if (l.expiresAt <= now || slot.startsAt <= now) return { ok: false, state: "expired", error: "Das Angebot ist abgelaufen." };
    // kein Ausschluss des Ursprungstermins mehr nötig: er ist (geprüft) abgesagt
    const problem = await slotProblem(tx, org, { therapistId: slot.therapistId, start: slot.startsAt, end: slot.endsAt });
    if (problem) {
      await tx.update(patientLinks).set({ revokedAt: now }).where(and(eq(patientLinks.organizationId, org), eq(patientLinks.id, l.id)));
      return { ok: false, state: "taken", error: problem === "taken" ? TAKEN_MSG : UNAVAILABLE_MSG };
    }
    const [p] = await tx.select({ firstName: patients.firstName, lastName: patients.lastName, archivedAt: patients.archivedAt, extra: patients.extra }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, l.patientId)));
    if (!p || p.archivedAt || isDeceased(p.extra)) return { ok: false, state: "invalid", error: "Der Link ist ungültig." };
    // Behandler:in des Ursprungstermins nur übernehmen, wenn sie weiterhin einen eigenen Kalender hat (aktiv, Inhaber:in/Podolog:in) –
    // sonst ohne Zuordnung anlegen (wie Online-Buchungen), die Praxis ordnet zu
    const therapistId = slot.therapistId && (await isCalendarMember(tx, org, slot.therapistId)) ? slot.therapistId : null;
    const svc = await tx
      .select({ serviceId: appointmentServices.serviceId, quantity: appointmentServices.quantity })
      .from(appointmentServices)
      .where(and(eq(appointmentServices.organizationId, org), eq(appointmentServices.appointmentId, slot.id)));
    const [a] = await tx
      .insert(appointments)
      .values({
        organizationId: org,
        locationId: slot.locationId,
        patientId: l.patientId,
        therapistId,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        status: "planned",
        source: "portal",
        externalId: `waitlist:${l.id}`,
        title: slot.title,
        notes: "Von der Warteliste nachgerückt (Angebot per persönlichem Link angenommen).",
      })
      .returning({ id: appointments.id });
    if (svc.length) await tx.insert(appointmentServices).values(svc.map((s) => ({ organizationId: org, appointmentId: a.id, serviceId: s.serviceId, quantity: s.quantity })));
    await tx.update(patientLinks).set({ usedAt: now }).where(and(eq(patientLinks.organizationId, org), eq(patientLinks.id, l.id)));
    // alle anderen Angebote für diesen Termin widerrufen
    await tx
      .update(patientLinks)
      .set({ revokedAt: now })
      .where(
        and(
          eq(patientLinks.organizationId, org),
          eq(patientLinks.purpose, OFFER_PURPOSE),
          eq(patientLinks.appointmentId, slot.id),
          isNull(patientLinks.usedAt),
          isNull(patientLinks.revokedAt),
        ),
      );
    await tx.update(waitlist).set({ resolvedAt: now }).where(and(eq(waitlist.organizationId, org), eq(waitlist.patientId, l.patientId), isNull(waitlist.resolvedAt)));
    await tx.insert(messages).values({
      organizationId: org,
      patientId: l.patientId,
      channel: "none",
      direction: "inbound",
      subject: "Warteliste: Termin angenommen",
      body: `${p.firstName ?? ""} ${p.lastName}`.trim() + ` hat den freien Termin am ${dateDe(slot.startsAt)} um ${timeDe(slot.startsAt)} Uhr über das Wartelisten-Angebot angenommen. Der Termin ist der Akte zugeordnet (Status „geplant“), der Wartelisten-Eintrag erledigt.`,
      status: "new",
      threadKey: `waitlist:${slot.id}`,
    });
    return { ok: true, appointmentId: a.id, message: `Der Termin am ${dateDe(slot.startsAt)} um ${timeDe(slot.startsAt)} Uhr gehört Ihnen. Wir freuen uns auf Sie! ${practice.name}` };
  });
  await audit({ organizationId: org, action: res.ok ? "waitlist.offer_accept" : "waitlist.offer_reject", entity: "appointment", entityId: res.ok ? res.appointmentId : f.slot.id, meta: res.ok ? { from: f.slot.id } : { state: res.state } });
  return res;
}

// ───────────── Praxis: Warteliste pflegen ─────────────

export async function listWaitlist(auth: AuthContext, patientId?: string) {
  assertCan(auth, "appointments.write");
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const svc = await tx.select({ id: services.id, name: services.name, code: services.code }).from(services).where(eq(services.organizationId, org));
    const rows = await tx
      .select({ id: waitlist.id, patientId: waitlist.patientId, createdAt: waitlist.createdAt, firstName: patients.firstName, lastName: patients.lastName, ...wlCols })
      .from(waitlist)
      .innerJoin(patients, eq(patients.id, waitlist.patientId))
      .where(and(eq(waitlist.organizationId, org), isNull(waitlist.resolvedAt), patientId ? eq(waitlist.patientId, patientId) : undefined))
      .orderBy(asc(waitlist.createdAt));
    return rows.map((r) => {
      const w = wishesOfRow(r, svc);
      return { id: r.id, patientId: r.patientId, createdAt: r.createdAt, firstName: r.firstName, lastName: r.lastName, notifyWanted: r.notifyWanted, label: describeWishes(w, svc), note: r.wishes?.trim() && !r.wishes.trim().startsWith("{") ? r.wishes : w.note };
    });
  });
}

/** erwartbarer Grund, warum jemand nicht auf die Warteliste kann (Meldung für die Oberfläche) */
export class WaitlistError extends Error {}

/** `notify`: Die Person hat beim Eintragen darum gebeten, bei einem freien Termin eine Nachricht zu bekommen. */
export async function addWaitlistEntry(auth: AuthContext, patientId: string, wishes: Partial<WaitlistWishes>, notify: boolean) {
  assertCan(auth, "appointments.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(patientId).success) throw new WaitlistError("Person nicht gefunden.");
  const id = await withOrg(org, async (tx) => {
    const [p] = await tx.select({ id: patients.id, extra: patients.extra }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId), isNull(patients.archivedAt)));
    if (!p) throw new WaitlistError("Person nicht gefunden.");
    if (isDeceased(p.extra)) throw new WaitlistError("Die Patient:in ist als verstorben markiert.");
    const w = normalizeWishes(wishes);
    const [row] = await tx
      .insert(waitlist)
      .values({ organizationId: org, patientId, wishes: null, serviceIds: w.serviceIds, weekdays: w.weekdays, dayparts: w.dayparts, note: w.note, notifyWanted: notify })
      .returning({ id: waitlist.id });
    return row.id;
  });
  await audit({ organizationId: org, userId: auth.user.id, action: "waitlist.add", entity: "patient", entityId: patientId, meta: { notifyWanted: notify } });
  return id;
}

export async function resolveWaitlistEntry(auth: AuthContext, id: string) {
  assertCan(auth, "appointments.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(id).success) return;
  const [row] = await withOrg(org, (tx) =>
    tx.update(waitlist).set({ resolvedAt: new Date() }).where(and(eq(waitlist.organizationId, org), eq(waitlist.id, id), isNull(waitlist.resolvedAt))).returning({ patientId: waitlist.patientId }),
  );
  if (row) await audit({ organizationId: org, userId: auth.user.id, action: "waitlist.resolve", entity: "patient", entityId: row.patientId });
}

/**
 * Warteliste der ganzen Praxis (/kalender/warteliste), älteste Einträge zuerst – mit Telefonnummer zum Anrufen, wenn die
 * Person Patientendaten sehen darf. Archivierte und verstorbene Personen fehlen (sie bekommen auch keine Angebote).
 */
export async function waitlistOverview(auth: AuthContext) {
  assertCan(auth, "appointments.write");
  const org = auth.organization.id;
  const withPhone = auth.can("patients.read");
  return withOrg(org, async (tx) => {
    const svc = await tx.select({ id: services.id, name: services.name, code: services.code }).from(services).where(eq(services.organizationId, org));
    const rows = await tx
      .select({ id: waitlist.id, patientId: waitlist.patientId, createdAt: waitlist.createdAt, firstName: patients.firstName, lastName: patients.lastName, phoneMobile: patients.phoneMobile, phoneLandline: patients.phoneLandline, ...wlCols })
      .from(waitlist)
      .innerJoin(patients, eq(patients.id, waitlist.patientId))
      .where(and(eq(waitlist.organizationId, org), isNull(waitlist.resolvedAt), isNull(patients.archivedAt), notDeceased()))
      .orderBy(asc(waitlist.createdAt));
    return rows.map((r) => {
      const w = wishesOfRow(r, svc);
      return {
        id: r.id,
        patientId: r.patientId,
        createdAt: r.createdAt,
        notifyWanted: r.notifyWanted,
        name: [r.firstName, r.lastName].filter(Boolean).join(" "),
        wishes: describeWishes(w, svc),
        note: r.wishes?.trim() && !r.wishes.trim().startsWith("{") ? r.wishes : w.note,
        phone: withPhone ? r.phoneMobile?.trim() || r.phoneLandline?.trim() || null : null,
      };
    });
  });
}

/** Laufende Angebote (verschickt, noch nicht angenommen, widerrufen oder abgelaufen), frühester Termin zuerst. */
export async function openOffers(auth: AuthContext, now = new Date()) {
  assertCan(auth, "appointments.write");
  const org = auth.organization.id;
  return withOrg(org, (tx) =>
    tx
      .select({ id: patientLinks.id, patientId: patientLinks.patientId, expiresAt: patientLinks.expiresAt, appointmentId: appointments.id, startsAt: appointments.startsAt, channel: reminderLog.channel, status: reminderLog.status, sentAt: reminderLog.at, firstName: patients.firstName, lastName: patients.lastName })
      .from(patientLinks)
      .innerJoin(appointments, and(eq(appointments.organizationId, org), eq(appointments.id, patientLinks.appointmentId), eq(appointments.status, "cancelled")))
      .innerJoin(patients, and(eq(patients.organizationId, org), eq(patients.id, patientLinks.patientId)))
      .leftJoin(reminderLog, and(eq(reminderLog.organizationId, org), sql`${reminderLog.dedupeKey} = ${offerKey("")} || ${patientLinks.id}::text`))
      .where(and(eq(patientLinks.organizationId, org), eq(patientLinks.purpose, OFFER_PURPOSE), isNull(patientLinks.usedAt), isNull(patientLinks.revokedAt), gt(patientLinks.expiresAt, now)))
      .orderBy(asc(appointments.startsAt), asc(patients.lastName)),
  );
}
