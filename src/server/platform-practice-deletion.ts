import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, withBillingWrite, type Tx } from "@/db";
import { organizations } from "@/db/schema";
import type { MailPort } from "@/integrations/mail/mail";
import { audit } from "@/lib/audit";
import { isDemoPractice } from "@/lib/demo-practice";
import { dateDe } from "@/lib/format";
import { confirmsPracticeName, deletionDueAt, EXPORT_CASH_NOTE, platformDeletion, platformDeletionReason, purgeCutoff, TEST_DELETION_MIN_HOURS } from "@/lib/org-deletion";
import type { MailOutcome } from "@/lib/readonly-expiry";
import { notifyAccountantsOfDeletionRequest, notifyAccountantsOfDeletionWithdrawal, sendOrgMail } from "./org-mail";
import { cancelSubscriptionAtPeriodEnd, resumeSubscription, type CancelOutcome, type ResumeOutcome } from "./subscription-cancel";

/**
 * Praxis aus der Plattform-Konsole löschen. Aufrufer prüft Hauptadmin und Passwort. Hier wird nur der Löschantrag gestellt;
 * endgültig löscht der Löschlauf mit der Eigentümer-Rolle (src/server/purge-organization.ts, nachts über deploy/update.sh):
 *  - „request“: Praxis hat die Löschung verlangt – 30 Tage Karenzzeit, Abo endet zum Periodenende (AGB §§ 8, 9).
 *  - „test“: Testphase ohne echte Daten und ohne Stripe-Konto – im nächsten nächtlichen Lauf, frühestens nach 6 Stunden.
 */
export class PracticeDeletionError extends Error {}

type Deps = { mail?: () => MailPort; now?: Date };

export async function requestPracticeDeletion(
  adminId: string,
  organizationId: string,
  input: { kind: "request" | "test"; confirmName: string },
  deps: Deps = {},
): Promise<{ dueAt: Date; mail: MailOutcome; subscription: CancelOutcome["status"] }> {
  const now = deps.now ?? new Date();
  const [org] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  if (!org) throw new PracticeDeletionError("Praxis nicht gefunden.");
  if (isDemoPractice(org.settings)) throw new PracticeDeletionError("Die Demo-Praxis lässt sich nicht löschen.");
  if (!confirmsPracticeName(input.confirmName, org.name)) throw new PracticeDeletionError("Der eingegebene Praxisname stimmt nicht überein.");
  const test = input.kind === "test";
  if (test && (org.plan !== "trial" || org.stripeCustomerId || org.stripeSubscriptionId)) {
    throw new PracticeDeletionError("Ohne Wartezeit geht das nur in der Testphase und ohne Abo.");
  }
  // echte Praxis: erst „pending“, nach zugestellter E-Mail „request“ – bricht der Ablauf dazwischen ab, wird nie gelöscht
  const reason = platformDeletionReason(test ? "test" : "pending", now);
  const claimed = await withBillingWrite(db, async (tx) => {
    const rows = await tx
      .update(organizations)
      .set({ deletionRequestedAt: now, settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || jsonb_build_object('deletionReason', ${reason}::text)` })
      .where(
        and(
          eq(organizations.id, organizationId),
          isNull(organizations.deletionRequestedAt),
          test ? and(eq(organizations.plan, "trial"), isNull(organizations.stripeCustomerId), isNull(organizations.stripeSubscriptionId)) : undefined,
        ),
      )
      .returning({ id: organizations.id });
    if (rows.length) await auditTwice(tx, adminId, organizationId, "platform.practice_deletion_requested", { kind: input.kind });
    return rows.length > 0;
  });
  if (!claimed) throw new PracticeDeletionError("Für diese Praxis läuft schon ein Löschantrag, oder sie wurde gerade geändert. Bitte die Seite neu laden.");

  const dueAt = test ? new Date(now.getTime() + TEST_DELETION_MIN_HOURS * 3600_000) : deletionDueAt(now);
  const mail = await sendOrgMail(organizationId, test ? "Deine Testpraxis in PodoHero wird gelöscht" : `Löschung deiner Praxis am ${dateDe(dueAt)} – PodoHero`, requestText(org.name, test, dueAt), {
    primary: ["owner"],
    mail: deps.mail,
    logKey: "platform.practice_deletion",
  });
  // Ohne Nachricht an die Inhaber:in keine Löschung echter Daten (AGB § 9): Antrag wieder entfernen
  if (!test && mail !== "sent") {
    await clearRequest(adminId, organizationId, reason, now, "platform.practice_deletion_reverted", { mail });
    throw new PracticeDeletionError("Die Inhaber:in war per E-Mail nicht erreichbar. Es wurde nichts zur Löschung vorgemerkt.");
  }
  if (test) return { dueAt, mail, subscription: "no_subscription" };
  const confirmed = await withBillingWrite(db, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`${organizations.settings} || jsonb_build_object('deletionReason', ${platformDeletionReason("request", now)}::text)` })
      .where(and(eq(organizations.id, organizationId), eq(organizations.deletionRequestedAt, now), sql`${organizations.settings}->>'deletionReason' = ${reason}`))
      .returning({ id: organizations.id }));
  if (!confirmed.length) throw new PracticeDeletionError("Die Löschung wurde gerade wieder zurückgenommen. Bitte die Seite neu laden.");
  const c = await cancelSubscriptionAtPeriodEnd(organizationId, adminId, "deletion_request");
  await notifyAccountantsOfDeletionRequest(organizationId, org.name, now, { mail: deps.mail });
  return { dueAt, mail, subscription: c.status };
}

/** Nur Anträge aus der Konsole: Einen Antrag der Praxis (Art. 17 DSGVO) kann nur die Praxis selbst zurücknehmen. */
export async function withdrawPracticeDeletion(adminId: string, organizationId: string, deps: Deps = {}): Promise<{ mail: MailOutcome; subscription: ResumeOutcome["status"] }> {
  const now = deps.now ?? new Date();
  const [org] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  const kind = platformDeletion(org?.settings, org?.deletionRequestedAt);
  if (!org?.deletionRequestedAt || !kind) throw new PracticeDeletionError("Für diese Praxis gibt es keinen Löschantrag aus dem Backend.");
  if (kind === "request" && org.deletionRequestedAt <= purgeCutoff(now)) throw new PracticeDeletionError("Die 30 Tage sind abgelaufen. Der Antrag lässt sich nicht mehr zurücknehmen.");
  if (!(await clearRequest(adminId, organizationId, platformDeletionReason(kind, org.deletionRequestedAt), org.deletionRequestedAt, "platform.practice_deletion_withdrawn", { kind }))) {
    throw new PracticeDeletionError("Der Antrag hat sich gerade geändert. Bitte die Seite neu laden.");
  }
  const r = kind === "request" ? await resumeSubscription(organizationId, adminId, { onlyReason: "deletion_request" }) : null;
  const text = ["Hallo,", "", `die Löschung deiner Praxis „${org.name}“ in PodoHero ist zurückgenommen. Die Praxis bleibt bestehen.`, "", "Viele Grüße", "PodoHero"].join("\n");
  const mail = await sendOrgMail(organizationId, "Deine Praxis in PodoHero bleibt bestehen", text, { primary: ["owner"], mail: deps.mail, logKey: "platform.practice_deletion" });
  if (kind === "request") await notifyAccountantsOfDeletionWithdrawal(organizationId, org.name, { mail: deps.mail });
  return { mail, subscription: r?.status ?? "no_subscription" };
}

/** Zweite Zeile ohne Praxisbezug: Die der Praxis verschwindet mit ihr, und wer gelöscht hat, muss nachvollziehbar bleiben. */
async function auditTwice(tx: Tx, userId: string, organizationId: string, action: string, meta: Record<string, unknown>) {
  await audit({ organizationId, userId, action, entity: "organization", entityId: organizationId, meta }, tx);
  await audit({ userId, action, entity: "organization", entityId: organizationId, meta }, tx);
}

/** Entfernt genau diesen Antrag (Zeitpunkt und Grund); false = inzwischen geändert oder gelöscht. */
async function clearRequest(adminId: string, organizationId: string, reason: string, requestedAt: Date, action: string, meta: Record<string, unknown>): Promise<boolean> {
  return withBillingWrite(db, async (tx) => {
    const rows = await tx
      .update(organizations)
      .set({ deletionRequestedAt: null, settings: sql`${organizations.settings} - 'deletionReason'` })
      .where(
        and(
          eq(organizations.id, organizationId),
          eq(organizations.deletionRequestedAt, requestedAt),
          sql`${organizations.settings}->>'deletionReason' = ${reason}`,
          sql`not (${organizations.settings} ? 'purgeStartedAt')`,
        ),
      )
      .returning({ id: organizations.id });
    if (rows.length) await auditTwice(tx, adminId, organizationId, action, meta);
    return rows.length > 0;
  });
}

function requestText(name: string, test: boolean, dueAt: Date): string {
  const url = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
  const body = test
    ? [
        `deine Testpraxis „${name}“ in PodoHero ist zur Löschung vorgemerkt. Sie wird im nächsten nächtlichen Lauf, frühestens in ${TEST_DELETION_MIN_HOURS} Stunden, mit allen Testdaten und Zugängen endgültig gelöscht.`,
        "",
        "Enthält sie doch echte Daten, nimm die Löschung gleich unter Einstellungen → Daten & Kündigung zurück.",
      ]
    : [
        `für deine Praxis „${name}“ haben wir die Löschung eingetragen. Wir löschen sie am ${dateDe(dueAt)} endgültig (spätestens 14 Tage danach), mit allen Daten, Fotos und Zugängen.`,
        "",
        `Bitte erstelle vorher unter Einstellungen → Daten & Kündigung einen vollständigen Export. Die gesetzlichen Aufbewahrungspflichten bleiben bei dir. ${EXPORT_CASH_NOTE}`,
        "",
        "Möchtest du die Praxis behalten, kannst du die Löschung bis dahin an derselben Stelle zurücknehmen.",
      ];
  return ["Hallo,", "", ...body, ...(url ? ["", url] : []), "", "Viele Grüße", "PodoHero"].join("\n");
}
