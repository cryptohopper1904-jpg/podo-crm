import "server-only";
import { and, desc, eq, exists, gt, gte, inArray, isNull, lt, max, ne, or, sql, type SQLWrapper } from "drizzle-orm";
import { db, withOrg, type Tx } from "@/db";
import { appointments, braceEpisodes, consents, messages, organizations, patients, reminderLog, treatmentRecords } from "@/db/schema";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { CONSENT_LABELS, declinedConsents, silentWithdrawals } from "@/lib/consents";
import {
  BRACE_CHECK_DAYS,
  chooseChannel,
  grantedConsents,
  parseReminderSettings,
  planReminders,
  R24_DEFERRED_MIN_HOURS,
  R24_WINDOW,
  RECALL_CONSENT,
  r24LegacyKey,
  type PlannedReminder,
  type ReminderCandidates,
  type ReminderChannel,
  type ReminderPatient,
  type ReminderSettings,
  noRemindersFlag,
} from "@/lib/reminders";
import { patientStatus } from "@/lib/patient-status";
import { entitlements } from "@/lib/plans";
import { deliveryUnclear } from "@/integrations/delivery";
import { log } from "@/lib/log";
import { describeError } from "@/integrations/test-connection";
import type { MessagingPort, MessagingProvider } from "@/integrations/types";
import { adapterFor, logSync } from "./integrations";
import { availableChannels, channelMissingReason, isNotConfigured } from "./message-channels";
import { isDeceased, notDeceased } from "./patient-deceased";
import { isMailQuotaError, mailMessagingPort, MailRecipientLimitError, type MailQuota } from "./mail";

export * from "@/lib/reminders";

const PROVIDER: Record<ReminderChannel, MessagingProvider> = { email: "email_imap", sms: "sms", whatsapp: "whatsapp" };
const REMINDER_CONSENTS = ["email_reminders", "sms_reminders", "whatsapp", RECALL_CONSENT] as const;

/**
 * Letzter Besuch je Person (nicht archiviert, nicht verstorben), optional nur für `only`. Auch dokumentierte Behandlungen
 * ohne Kalendertermin sind ein Besuch (Doku ohne Terminbezug ist möglich) – sonst käme die Rückholung kurz nach einer
 * Behandlung. Es zählt das spätere Datum; nur das Datum, keine Inhalte (L-8).
 */
async function lastVisits(tx: Tx, org: string, only?: SQLWrapper) {
  const out = new Map<string, { patientId: string; last: Date; interval: number | null }>();
  const visits = await tx
    .select({ patientId: appointments.patientId, last: max(appointments.startsAt), interval: patients.visitIntervalWeeks })
    .from(appointments)
    .innerJoin(patients, eq(patients.id, appointments.patientId))
    .where(and(eq(appointments.organizationId, org), eq(appointments.status, "done"), isNull(patients.archivedAt), notDeceased(), only ? inArray(appointments.patientId, only) : undefined))
    .groupBy(appointments.patientId, patients.visitIntervalWeeks);
  const treated = await tx
    .select({ patientId: treatmentRecords.patientId, last: max(treatmentRecords.treatedAt), interval: patients.visitIntervalWeeks })
    .from(treatmentRecords)
    .innerJoin(patients, eq(patients.id, treatmentRecords.patientId))
    .where(and(eq(treatmentRecords.organizationId, org), eq(patients.organizationId, org), isNull(patients.archivedAt), notDeceased(), only ? inArray(treatmentRecords.patientId, only) : undefined))
    .groupBy(treatmentRecords.patientId, patients.visitIntervalWeeks);
  for (const r of [...visits, ...treated]) {
    if (!r.patientId || !r.last) continue;
    const last = new Date(r.last);
    const prev = out.get(r.patientId);
    if (!prev || last > prev.last) out.set(r.patientId, { patientId: r.patientId, last, interval: r.interval });
  }
  return [...out.values()];
}

/** Laufende Spangen-Episoden mit dem Datum der letzten Doku (keine Inhalte) */
async function activeBraceEpisodes(tx: Tx, org: string) {
  const eps = await tx
    .select({ id: braceEpisodes.id, patientId: braceEpisodes.patientId, startedAt: braceEpisodes.startedAt })
    .from(braceEpisodes)
    .where(and(eq(braceEpisodes.organizationId, org), eq(braceEpisodes.status, "active"), isNull(braceEpisodes.endedAt)));
  if (!eps.length) return [];
  const last = await tx
    .select({ patientId: treatmentRecords.patientId, at: max(treatmentRecords.treatedAt) })
    .from(treatmentRecords)
    .where(and(eq(treatmentRecords.organizationId, org), inArray(treatmentRecords.patientId, [...new Set(eps.map((e) => e.patientId))])))
    .groupBy(treatmentRecords.patientId);
  const lastBy = new Map(last.map((l) => [l.patientId, l.at ? new Date(l.at) : null]));
  return eps.map((e) => ({ ...e, lastRecordAt: lastBy.get(e.patientId) ?? null }));
}

/** Personen mit künftigem Termin (geplant/bestätigt) */
async function withUpcoming(tx: Tx, org: string, now: Date) {
  const rows = await tx
    .selectDistinct({ patientId: appointments.patientId })
    .from(appointments)
    .where(and(eq(appointments.organizationId, org), gte(appointments.startsAt, now), inArray(appointments.status, ["planned", "confirmed"])));
  return new Set(rows.flatMap((r) => (r.patientId ? [r.patientId] : [])));
}

/** Lädt alle Kandidaten einer Praxis (innerhalb von withOrg; Abfragen nacheinander – eine Verbindung pro Transaktion). */
export async function loadReminderCandidates(tx: Tx, org: string, settings: ReminderSettings, practice: { name: string; phone: string | null }, now = new Date()): Promise<ReminderCandidates> {
  const c: ReminderCandidates = {
    now,
    practice,
    settings,
    patients: new Map(),
    consents: new Map(),
    appointments: [],
    lastVisit: new Map(),
    visitIntervalWeeks: new Map(),
    hasUpcoming: new Set(),
    lastRecallAt: new Map(),
    lastBraceCheckAt: new Map(),
    braceEpisodes: [],
  };
  const ids = new Set<string>();

  if (settings.r24) {
    const regularFrom = new Date(now.getTime() + R24_WINDOW.fromHours * 3600_000);
    const from = new Date(now.getTime() + R24_DEFERRED_MIN_HOURS * 3600_000);
    const to = new Date(now.getTime() + R24_WINDOW.toHours * 3600_000);
    // außerhalb des normalen Fensters nur Angefangenes mit Restversuchen: am Tageslimit hängen geblieben („deferred“) oder
    // danach an einem anderen Fehler gescheitert („failed“, „pending“ nach Absturz vor der Übergabe) – nie „sent“/„unclear“.
    // Wartezeit und Reservierung prüft claimReminder.
    const retryable = and(eq(reminderLog.kind, "reminder_24h"), inArray(reminderLog.status, ["deferred", "failed", "pending"]), lt(reminderLog.attempts, REMINDER_MAX_ATTEMPTS));
    const isRetryable = exists(
      tx.select({ one: sql`1` }).from(reminderLog).where(and(eq(reminderLog.organizationId, org), eq(reminderLog.appointmentId, appointments.id), retryable)),
    );
    const rows = await tx
      .select({ id: appointments.id, patientId: appointments.patientId, startsAt: appointments.startsAt, status: appointments.status })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), gte(appointments.startsAt, from), lt(appointments.startsAt, to), inArray(appointments.status, ["planned", "confirmed"]), or(gte(appointments.startsAt, regularFrom), isRetryable)))
      // reicht das Tageslimit nicht für alle, gehen die nächsten Termine vor
      .orderBy(appointments.startsAt, appointments.id);
    const late = rows.filter((r) => r.startsAt < regularFrom).map((r) => r.id);
    if (late.length) {
      const keys = await tx
        .select({ key: reminderLog.dedupeKey })
        .from(reminderLog)
        .where(and(eq(reminderLog.organizationId, org), retryable, inArray(reminderLog.appointmentId, late)));
      c.retryable = new Set(keys.map((k) => k.key));
    }
    if (rows.length) {
      const others = await tx
        .select({ key: reminderLog.dedupeKey })
        .from(reminderLog)
        .innerJoin(appointments, eq(appointments.id, reminderLog.appointmentId))
        .where(and(eq(reminderLog.organizationId, org), eq(reminderLog.kind, "reminder_24h"), inArray(reminderLog.appointmentId, rows.map((r) => r.id)), ne(reminderLog.patientId, appointments.patientId)));
      c.otherPerson = new Set(others.map((k) => k.key));
    }
    for (const r of rows) {
      if (!r.patientId) continue;
      c.appointments.push({ id: r.id, patientId: r.patientId, startsAt: r.startsAt, status: r.status });
      ids.add(r.patientId);
    }
  }

  if (settings.recall || settings.braceCheck) {
    c.hasUpcoming = await withUpcoming(tx, org, now);
    // „unklar“ zählt wie gesendet; „in Versand“ nur, solange der Versuch noch laufen kann (danach gilt er als gescheitert)
    const contacted = or(
      inArray(reminderLog.status, ["sent", "unclear"]),
      and(eq(reminderLog.status, "pending"), sql`${reminderLog.at} > now() - make_interval(mins => ${REMINDER_STALE_PENDING_MINUTES})`),
    );
    const logs = await tx
      .select({ patientId: reminderLog.patientId, kind: reminderLog.kind, at: max(reminderLog.at) })
      .from(reminderLog)
      .where(and(eq(reminderLog.organizationId, org), inArray(reminderLog.kind, ["recall", "brace_check"]), contacted))
      .groupBy(reminderLog.patientId, reminderLog.kind);
    for (const l of logs) {
      if (!l.patientId || !l.at) continue;
      (l.kind === "recall" ? c.lastRecallAt : c.lastBraceCheckAt).set(l.patientId, new Date(l.at));
    }
  }

  if (settings.recall) {
    // nur Personen laden, die Hinweisen auf Folgetermine (irgendwann) zugestimmt haben – den aktuellen Stand prüft
    // planReminders; wem die Einwilligung fehlt, zeigt recallGaps (Einstellungen → Erinnerungen)
    const consenting = tx
      .selectDistinct({ patientId: consents.patientId })
      .from(consents)
      .where(and(eq(consents.organizationId, org), eq(consents.type, RECALL_CONSENT), eq(consents.granted, true)));
    for (const v of await lastVisits(tx, org, consenting)) {
      c.lastVisit.set(v.patientId, v.last);
      c.visitIntervalWeeks.set(v.patientId, v.interval);
      ids.add(v.patientId);
    }
  }

  if (settings.braceCheck) {
    for (const e of await activeBraceEpisodes(tx, org)) {
      c.braceEpisodes.push(e);
      ids.add(e.patientId);
    }
  }

  if (ids.size) {
    const list = [...ids];
    const ps = await tx
      .select({ id: patients.id, firstName: patients.firstName, email: patients.email, phoneMobile: patients.phoneMobile, preferredChannel: patients.preferredChannel, extra: patients.extra, archivedAt: patients.archivedAt })
      .from(patients)
      .where(and(eq(patients.organizationId, org), inArray(patients.id, list)));
    for (const p of ps) {
      if (p.archivedAt) continue;
      const extra = (p.extra ?? {}) as Record<string, unknown>;
      const rp: ReminderPatient = {
        id: p.id,
        firstName: p.firstName,
        email: p.email,
        phoneMobile: p.phoneMobile,
        preferredChannel: p.preferredChannel,
        noReminders: noRemindersFlag(extra),
        // verstorben → keine Erinnerung, keine Rückholung, keine Spangen-Kontrolle (chooseChannel liefert null)
        deceased: isDeceased(p.extra),
      };
      c.patients.set(p.id, rp);
    }
    const cons = await tx
      .select({ patientId: consents.patientId, type: consents.type, granted: consents.granted, recordedAt: consents.recordedAt })
      .from(consents)
      .where(and(eq(consents.organizationId, org), inArray(consents.patientId, list), inArray(consents.type, [...REMINDER_CONSENTS])))
      .orderBy(desc(consents.recordedAt));
    const byPatient = new Map<string, typeof cons>();
    for (const r of cons) byPatient.set(r.patientId, [...(byPatient.get(r.patientId) ?? []), r]);
    for (const [pid, rows] of byPatient) c.consents.set(pid, grantedConsents(rows));
  }
  return c;
}

export type ReminderRunSummary = {
  organizationId: string;
  planned: number;
  sent: number;
  failed: number;
  /** an den Anbieter übergeben, Ausgang unbekannt – womöglich zugestellt, wird nicht wiederholt */
  unclear: number;
  /** Tageslimit erreicht oder kein erlaubter Versandweg eingerichtet: nicht versendet, wird erneut versucht (kein Fehlversuch) */
  deferred: number;
  duplicates: number;
  skipped: number;
  mock: boolean;
  /** "org": Praxis im Nur-Lesen-Modus oder Löschung beantragt → nichts geplant, nichts versendet */
  blocked?: "org";
};

/** Höchstzahl der Versandversuche je Erinnerung (erster Versuch + Wiederholungen nach Fehlern) */
export const REMINDER_MAX_ATTEMPTS = 3;
/** Wartezeit nach einem Fehlversuch – der nächste Lauf (alle 15 Minuten) versucht es erneut, ein paralleler nicht */
export const REMINDER_RETRY_MINUTES = 10;
/** „in Versand“ ohne Ergebnis (Absturz zwischen Reservierung und Versand): danach gilt der Versuch als gescheitert */
export const REMINDER_STALE_PENDING_MINUTES = 30;

/**
 * Reserviert eine Erinnerung (Dedupe über reminder_log). null = schon vorhanden → nicht senden.
 *
 * Ein Fehlversuch belegt den Schlüssel nicht endgültig (Logik-Review L-3): Eine fehlgeschlagene Zeile – oder eine, die
 * seit REMINDER_STALE_PENDING_MINUTES „in Versand“ hängt – wird nach der Wartezeit erneut beansprucht, höchstens
 * REMINDER_MAX_ATTEMPTS Versuche. „Gesendet“ bleibt gesendet, „Versand unklar“ wird nie wiederholt. Nach Terminbeginn gibt es keinen Versuch mehr: Geplant
 * wird die 24-h-Erinnerung nur im Fenster R24_WINDOW vor dem Termin (planReminders).
 * „deferred“ (Mail-Kontingent erreicht oder Versandweg nicht eingerichtet, nichts übergeben) wird ebenso erneut beansprucht, verbraucht aber keinen Versuch:
 * deferReminder nimmt die Zählung zurück. Solche Erinnerungen gehen noch bis R24_DEFERRED_MIN_HOURS vor dem Termin raus.
 */
export async function claimReminder(org: string, r: PlannedReminder): Promise<{ id: string; attempts: number } | null> {
  return withOrg(org, async (tx) => {
    if (r.kind === "reminder_24h" && r.appointmentId) {
      // Übergang: Bis zur Umstellung hieß der Schlüssel r24:<Termin> (ohne Tag). Eine damit in den letzten Stunden
      // versendete Erinnerung gilt weiter – sonst bekämen beim Rollout alle Termine im Fenster eine zweite. Ältere
      // Zeilen (Termin inzwischen verschoben) sperren nicht. Kann einige Tage nach dem Rollout entfallen.
      const since = new Date(Date.now() - (R24_WINDOW.toHours - R24_WINDOW.fromHours + 1) * 3600_000);
      const [legacy] = await tx
        .select({ id: reminderLog.id })
        .from(reminderLog)
        .where(and(eq(reminderLog.organizationId, org), eq(reminderLog.dedupeKey, r24LegacyKey(r.appointmentId)), inArray(reminderLog.status, ["sent", "pending"]), gt(reminderLog.at, since)))
        .limit(1);
      if (legacy) return null;
    }
    const rows = await tx
      .insert(reminderLog)
      .values({ organizationId: org, patientId: r.patientId, appointmentId: r.appointmentId, kind: r.kind, channel: r.channel, status: "pending", dedupeKey: r.dedupeKey })
      .onConflictDoUpdate({
        target: [reminderLog.organizationId, reminderLog.dedupeKey],
        set: { status: "pending", detail: null, channel: r.channel, attempts: sql`${reminderLog.attempts} + 1`, at: sql`now()` },
        setWhere: sql`${reminderLog.attempts} < ${REMINDER_MAX_ATTEMPTS} and (
          (${reminderLog.status} in ('failed', 'deferred') and ${reminderLog.at} < now() - make_interval(mins => ${REMINDER_RETRY_MINUTES}))
          or (${reminderLog.status} = 'pending' and ${reminderLog.at} < now() - make_interval(mins => ${REMINDER_STALE_PENDING_MINUTES})))`,
      })
      .returning({ id: reminderLog.id, attempts: reminderLog.attempts });
    return rows[0] ?? null;
  });
}

type SendDeps = {
  /** eingerichtete Versandwege (Standard: aus den Schnittstellen der Praxis; mit eigenem getPort: alle) */
  available?: ReadonlySet<ReminderChannel>;
  getPort?: (org: string, provider: MessagingProvider, quota: MailQuota) => Promise<MessagingPort>;
};

/**
 * Versendet geplante Erinnerungen einer Praxis: erst Log-Zeile (Dedupe), dann Versand, dann Status, zuletzt der Verlauf.
 *
 * Direkt vor der Übergabe an den Anbieter steht die Zeile auf „unclear“: Bricht danach irgendetwas ab (Absturz,
 * Datenbank nicht erreichbar, Zeitüberschreitung), wird nicht noch einmal gesendet. „failed“ – und damit eine
 * Wiederholung – gibt es nur, wenn die Nachricht sicher nicht übergeben wurde (deliveryUnclear). Fehler bei einer Person
 * halten den Lauf für die übrigen nicht auf. Protokolliert wird ohne personenbezogene Daten.
 */
export async function sendPlannedReminders(org: string, list: PlannedReminder[], deps: SendDeps = {}) {
  // E-Mail über den MailPort (Drosselung, Fehler-Audit), SMS/WhatsApp über die Registry. Nur die 24-h-Erinnerung zu einem
  // Termin nutzt das eigene Kontingent für Terminerinnerungen (mail.ts).
  const getPort =
    deps.getPort ?? ((o, p, quota) => (p === "email_imap" ? mailMessagingPort(o, { purpose: quota === "appointment_reminder" ? "appointment_reminder" : "reminder", quota, retried: true }) : adapterFor(o, p)));
  const out = { sent: 0, failed: 0, unclear: 0, deferred: 0, duplicates: 0, mock: false };
  const ports = new Map<string, MessagingPort | Error>();
  /** Kontingent in diesem Lauf erreicht (Tages- oder Stundengrenze): die übrigen E-Mails dieser Art ohne weiteren Versuch (und Protokolleintrag) zurückstellen */
  const limitDetail = new Map<MailQuota, string>();
  const deferReminder = async (id: string, detail: string, r: PlannedReminder) => {
    out.deferred++;
    await withOrg(org, (tx) =>
      tx.update(reminderLog).set({ status: "deferred", detail, attempts: sql`greatest(${reminderLog.attempts} - 1, 0)` }).where(and(eq(reminderLog.organizationId, org), eq(reminderLog.id, id))),
    ).catch((e: unknown) => problem("status", r, id, e));
  };
  const setLog = (id: string, status: "unclear" | "sent" | "failed", detail: string) =>
    withOrg(org, (tx) => tx.update(reminderLog).set({ status, detail }).where(and(eq(reminderLog.organizationId, org), eq(reminderLog.id, id))));
  const problem = (step: string, r: PlannedReminder, reminderId: string | null, e: unknown) => log.error("reminders.step_failed", { organizationId: org, step, kind: r.kind, reminderId, error: describeError(e) });

  for (const r of list) {
    let claim: { id: string; attempts: number } | null;
    try {
      claim = await claimReminder(org, r);
    } catch (e) {
      problem("claim", r, null, e);
      out.failed++;
      continue;
    }
    if (!claim) {
      out.duplicates++;
      continue;
    }
    const id = claim.id;
    const provider = PROVIDER[r.channel];
    const quota: MailQuota = r.kind === "reminder_24h" && r.appointmentId ? "appointment_reminder" : "default";
    const limited = r.channel === "email" ? limitDetail.get(quota) : undefined;
    if (limited) {
      await deferReminder(id, limited, r);
      continue;
    }
    const retryNote = r.kind === "reminder_24h" ? `Wird bis ${R24_DEFERRED_MIN_HOURS} Stunden vor dem Termin automatisch erneut versucht.` : "Wird automatisch erneut versucht.";
    // Weg nicht eingerichtet: kein Fehlversuch – sobald er eingerichtet ist, geht die Nachricht im nächsten Lauf raus
    const deferMissing = () => deferReminder(id, `${channelMissingReason(r.channel)} ${retryNote}`, r);
    if (r.blocked) {
      await deferMissing();
      continue;
    }
    const portKey = `${provider}:${quota}`;
    let port: MessagingPort;
    let externalId: string;
    try {
      if (!ports.has(portKey)) ports.set(portKey, await getPort(org, provider, quota).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))));
      const p = ports.get(portKey)!;
      if (p instanceof Error) throw p;
      port = p;
      await setLog(id, "unclear", "an den Anbieter übergeben, Ergebnis nicht gespeichert – wird nicht wiederholt");
      externalId = (await port.send({ to: r.to, body: r.body, subject: r.channel === "email" ? r.subject : undefined })).externalId;
    } catch (e) {
      if (isNotConfigured(e)) {
        await deferMissing();
        continue;
      }
      // Grenze erreicht: nichts übergeben, kein Fehlversuch – auch Rückholungen holt ein späterer Lauf nach
      if (isMailQuotaError(e)) {
        const detail = `${e.message} ${retryNote}`.slice(0, 500);
        // nur das Kontingent der Praxis betrifft auch die übrigen – das je Empfängeradresse nicht
        if (!(e instanceof MailRecipientLimitError)) limitDetail.set(quota, detail);
        await deferReminder(id, detail, r);
        continue;
      }
      const unclear = deliveryUnclear(e);
      out[unclear ? "unclear" : "failed"]++;
      const attempt = claim.attempts > 1 ? ` (Versuch ${claim.attempts} von ${REMINDER_MAX_ATTEMPTS})` : "";
      const detail = unclear ? `Ausgang unklar: ${describeError(e)} – womöglich zugestellt, wird nicht wiederholt` : `${describeError(e)}${attempt}`;
      await setLog(id, unclear ? "unclear" : "failed", detail.slice(0, 300)).catch((err: unknown) => problem("status", r, id, err));
      continue;
    }
    // ab hier gilt: gesendet – nichts darf mehr zu einer Wiederholung führen
    out.sent++;
    out.mock ||= port.isMock;
    await setLog(id, "sent", port.isMock ? "Testmodus – nicht wirklich versendet" : `versendet (${externalId})`.slice(0, 200)).catch((e: unknown) => problem("status", r, id, e));
    try {
      await withOrg(org, (tx) =>
        tx.insert(messages).values({
          organizationId: org,
          patientId: r.patientId,
          channel: r.channel,
          direction: "outbound",
          toAddress: r.to,
          subject: r.channel === "email" ? r.subject : null,
          body: r.body,
          status: "answered",
          externalId,
          threadKey: r.to,
        }),
      );
    } catch (e) {
      problem("messages", r, id, e);
    }
  }
  return out;
}

/** Eine Praxis abarbeiten. */
export async function runRemindersForOrg(org: { id: string; name: string; phone: string | null; settings: unknown }, now = new Date(), deps: SendDeps = {}): Promise<ReminderRunSummary> {
  const settings = parseReminderSettings((org.settings as Record<string, unknown> | null)?.reminders);
  const empty = { organizationId: org.id, planned: 0, sent: 0, failed: 0, unclear: 0, deferred: 0, duplicates: 0, skipped: 0, mock: false };
  if (!settings.r24 && !settings.recall && !settings.braceCheck) return empty;
  // Löschung beantragt oder Nur-Lesen-Modus (Abo/Testphase abgelaufen): im Namen der Praxis niemanden mehr anschreiben –
  // weder Terminerinnerung noch Rückholung oder Spangen-Kontrolle (wie die Warteliste, src/server/waitlist.ts; L-2)
  const [state] = await db
    .select({ deletionRequestedAt: organizations.deletionRequestedAt, plan: organizations.plan, subscriptionStatus: organizations.subscriptionStatus, trialEndsAt: organizations.trialEndsAt, currentPeriodEnd: organizations.currentPeriodEnd, pastDueSince: organizations.pastDueSince, seats: organizations.seats })
    .from(organizations)
    .where(eq(organizations.id, org.id));
  if (!state || state.deletionRequestedAt || entitlements(state, now).readOnly) return { ...empty, blocked: "org" };
  const candidates = await withOrg(org.id, (tx) => loadReminderCandidates(tx, org.id, settings, { name: org.name, phone: org.phone }, now));
  const available = deps.available ?? (deps.getPort ? undefined : await availableChannels(org.id));
  const plan = planReminders({ ...candidates, available });
  if (!plan.planned.length) return { ...empty, skipped: plan.skipped.length };
  const res = await sendPlannedReminders(org.id, plan.planned, deps);
  const summary = { organizationId: org.id, planned: plan.planned.length, skipped: plan.skipped.length, ...res };
  if (res.sent || res.failed || res.unclear) {
    await audit({ organizationId: org.id, action: "reminders.run", meta: { sent: res.sent, failed: res.failed, unclear: res.unclear, deferred: res.deferred, duplicates: res.duplicates, mock: res.mock } });
    if (res.failed || res.unclear) await logSync(org.id, "sms", { direction: "out", ok: false, message: `Erinnerungen: ${res.failed} fehlgeschlagen${res.unclear ? `, ${res.unclear} mit unklarem Versand` : ""} (Details unter Einstellungen → Erinnerungen)` }).catch(() => undefined);
  }
  return summary;
}

/** Runner für alle Praxen (organizations: RLS nur im Praxis-Kontext, Migration 0069; pro Praxis withOrg). Fehler einer Praxis stoppen nicht die anderen. */
export async function runReminders(opts: { now?: Date; organizationId?: string } = {}) {
  const orgs = await db
    .select({ id: organizations.id, name: organizations.name, phone: organizations.phone, settings: organizations.settings })
    .from(organizations)
    .where(opts.organizationId ? eq(organizations.id, opts.organizationId) : sql`(${organizations.settings} -> 'reminders') is not null`);
  const results: ReminderRunSummary[] = [];
  const errors: { organizationId: string; error: string }[] = [];
  for (const o of orgs) {
    try {
      results.push(await runRemindersForOrg(o, opts.now));
    } catch (e) {
      errors.push({ organizationId: o.id, error: describeError(e).slice(0, 200) });
    }
  }
  return {
    organizations: orgs.length,
    sent: results.reduce((s, r) => s + r.sent, 0),
    failed: results.reduce((s, r) => s + r.failed, 0),
    unclear: results.reduce((s, r) => s + r.unclear, 0),
    deferred: results.reduce((s, r) => s + r.deferred, 0),
    duplicates: results.reduce((s, r) => s + r.duplicates, 0),
    skipped: results.reduce((s, r) => s + r.skipped, 0),
    errors,
  };
}

export async function reminderLogFor(org: string, limit = 50) {
  return withOrg(org, (tx) =>
    tx
      .select({ log: reminderLog, firstName: patients.firstName, lastName: patients.lastName })
      .from(reminderLog)
      .leftJoin(patients, eq(patients.id, reminderLog.patientId))
      .where(eq(reminderLog.organizationId, org))
      .orderBy(desc(reminderLog.at))
      .limit(limit),
  );
}

// ───────────── Einstellungen (mit Rechteprüfung) ─────────────

/** Einstellungen speichern (nur die eigene Praxis aus der Sitzung; RLS im Praxis-Kontext, Migration 0069). */
export async function saveReminderSettings(auth: AuthContext, settings: ReminderSettings) {
  assertCan(auth, "settings.manage");
  const clean = parseReminderSettings(settings);
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || jsonb_build_object('reminders', ${JSON.stringify(clean)}::jsonb)` })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.reminders", meta: clean });
  return clean;
}

export async function loadReminderSettings(auth: AuthContext) {
  assertCan(auth, "settings.manage");
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
  return parseReminderSettings((o?.settings as Record<string, unknown> | undefined)?.reminders);
}

export async function runRemindersForPractice(auth: AuthContext) {
  assertCan(auth, "settings.manage");
  const r = await runReminders({ organizationId: auth.organization.id });
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "reminders.run_manual", meta: { sent: r.sent, failed: r.failed, unclear: r.unclear } });
  return r;
}

export async function listReminderLog(auth: AuthContext, limit = 50) {
  assertCan(auth, "settings.manage");
  const rows = await reminderLogFor(auth.organization.id, limit);
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "reminders.log_read", meta: { n: rows.length } });
  return rows;
}

export type RecallGap = { patientId: string; name: string; last: Date; reason: "consent" | "channel" };

/**
 * Personen, die eine Rückholung bzw. Spangen-Erinnerung bekämen (je nach eingeschalteter Art), aber nicht erreichbar sind:
 * Einwilligung „Hinweise auf fällige Folgetermine“ wurde noch nicht erfragt („consent“) oder es gibt keinen erlaubten Weg
 * mit Adresse („channel“). Wer ausdrücklich abgelehnt hat, steht nicht in der Liste, nur als Anzahl (`declined`) – dort soll
 * niemand nachfragen; ebenso wenig bei „keine Erinnerungen“. Älteste zuletzt, höchstens `limit` Zeilen; `total` zählt alle.
 */
export async function recallGaps(auth: AuthContext, now = new Date(), limit = 50): Promise<{ total: number; declined: number; rows: RecallGap[] }> {
  assertCan(auth, "settings.manage");
  const org = auth.organization.id;
  let declined = 0;
  const rows = await withOrg(org, async (tx) => {
    const [o] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org));
    const s = parseReminderSettings((o?.settings as Record<string, unknown> | undefined)?.reminders);
    const upcoming = await withUpcoming(tx, org, now);
    const due = new Map<string, Date>();
    if (s.recall) {
      for (const v of await lastVisits(tx, org)) {
        if (!upcoming.has(v.patientId) && patientStatus(v.last, v.interval ?? s.recallAfterWeeks, now) === "overdue") due.set(v.patientId, v.last);
      }
    }
    if (s.braceCheck) {
      for (const e of await activeBraceEpisodes(tx, org)) {
        const ref = e.lastRecordAt ?? new Date(`${e.startedAt}T12:00:00Z`);
        if (!upcoming.has(e.patientId) && !due.has(e.patientId) && now.getTime() - ref.getTime() > BRACE_CHECK_DAYS * 86400_000) due.set(e.patientId, ref);
      }
    }
    if (!due.size) return [];
    const ids = [...due.keys()];
    const ps = await tx
      .select({ id: patients.id, firstName: patients.firstName, lastName: patients.lastName, email: patients.email, phoneMobile: patients.phoneMobile, preferredChannel: patients.preferredChannel, extra: patients.extra })
      .from(patients)
      .where(and(eq(patients.organizationId, org), inArray(patients.id, ids), isNull(patients.archivedAt), notDeceased()));
    const cons = await tx
      .select({ patientId: consents.patientId, type: consents.type, granted: consents.granted, recordedAt: consents.recordedAt, via: consents.via })
      .from(consents)
      .where(and(eq(consents.organizationId, org), inArray(consents.patientId, ids), inArray(consents.type, [...REMINDER_CONSENTS])));
    const byPatient = Map.groupBy(cons, (r) => r.patientId);
    return ps.flatMap((p): RecallGap[] => {
      if (noRemindersFlag(p.extra)) return [];
      const own = byPatient.get(p.id) ?? [];
      const granted = grantedConsents(own);
      const no = declinedConsents(own);
      const channels = REMINDER_CONSENTS.filter((t) => t !== RECALL_CONSENT);
      if (no.has(RECALL_CONSENT) || (channels.some((t) => no.has(t)) && !channels.some((t) => granted.has(t)))) {
        declined++;
        return [];
      }
      const reason = !granted.has(RECALL_CONSENT) ? "consent" : chooseChannel(p, granted) ? null : "channel";
      return reason ? [{ patientId: p.id, name: [p.firstName, p.lastName].filter(Boolean).join(" "), last: due.get(p.id)!, reason }] : [];
    });
  });
  rows.sort((a, b) => b.last.getTime() - a.last.getTime());
  await audit({ organizationId: org, userId: auth.user.id, action: "reminders.recall_gaps_read", meta: { n: Math.min(rows.length, limit) } });
  return { total: rows.length, declined, rows: rows.slice(0, limit) };
}

export type SilentWithdrawal = { patientId: string; name: string; labels: string[] };

/**
 * Altbestand: Personen, deren „ja“ nur durch ein leeres Kästchen im früheren Online-Anamnesebogen zu „nein“ wurde. Reine
 * Anzeige – die Einträge bleiben, wie sie sind; die Praxis fragt nach und trägt das Ergebnis in der Akte ein.
 */
export async function possibleSilentWithdrawals(auth: AuthContext, limit = 50): Promise<{ total: number; rows: SilentWithdrawal[] }> {
  assertCan(auth, "settings.manage");
  const org = auth.organization.id;
  const rows = await withOrg(org, async (tx) => {
    const touched = tx
      .selectDistinct({ patientId: consents.patientId })
      .from(consents)
      .where(and(eq(consents.organizationId, org), eq(consents.granted, false), eq(consents.via, "online-anamnese")));
    const list = await tx
      .select({ patientId: consents.patientId, firstName: patients.firstName, lastName: patients.lastName, type: consents.type, granted: consents.granted, recordedAt: consents.recordedAt, via: consents.via })
      .from(consents)
      .innerJoin(patients, eq(patients.id, consents.patientId))
      .where(and(eq(consents.organizationId, org), eq(patients.organizationId, org), inArray(consents.patientId, touched), isNull(patients.archivedAt), notDeceased()));
    return [...Map.groupBy(list, (r) => r.patientId)].flatMap(([patientId, own]): SilentWithdrawal[] => {
      const types = silentWithdrawals(own);
      return types.length ? [{ patientId, name: [own[0].firstName, own[0].lastName].filter(Boolean).join(" "), labels: types.map((t) => CONSENT_LABELS[t] ?? t) }] : [];
    });
  });
  rows.sort((a, b) => a.name.localeCompare(b.name, "de"));
  if (rows.length) await audit({ organizationId: org, userId: auth.user.id, action: "consents.silent_withdrawals_read", meta: { n: Math.min(rows.length, limit) } });
  return { total: rows.length, rows: rows.slice(0, limit) };
}
