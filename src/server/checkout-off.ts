import "server-only";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { archiveCatchupAttempts, invoices, organizations, syncLog } from "@/db/schema";
import { IntegrationHttpError } from "@/integrations/errors";
import type { PaymentPort } from "@/integrations/types";
import { log } from "@/lib/log";
import { reportToInbox } from "./document-archive";

/**
 * Zahlungslink einer stornierten Rechnung bei SumUp abschalten. Der Storno merkt den Link in derselben Transaktion vor
 * (invoices.checkout_off_ref, Migration 0083); erst nach Erfolg wird der Vermerk gelöscht. Stürzt der Server zwischen
 * Storno und Abschalten ab oder antwortet SumUp nicht, holt der Cron (/api/cron/reminders) es nach: Abstand 2^Versuche
 * Minuten, nach 3 Fehlversuchen eine Meldung im Posteingang, nach 10 (rund 17 Stunden) ist Schluss.
 */
const KIND = "sumup_checkout";
const REPORT_AFTER = 3;
const GIVE_UP_AFTER = 10;

/** Nur Zahlungslinks („checkout:<id>“) lassen sich abschalten; ein Terminal-Start („reader:<id>“) nicht. */
export const checkoutOffRef = (checkoutRef: string | null) => (checkoutRef && /^checkout:./.test(checkoutRef) ? checkoutRef : null);

/** Schon weg oder schon abgeschlossen: Es gibt nichts mehr abzuschalten */
const alreadyOff = (e: unknown) => e instanceof IntegrationHttpError && (e.status === 404 || e.status === 409);

type Port = Pick<PaymentPort, "deactivateCheckout">;

/** Vorgemerkten Link einer Rechnung abschalten. false = fehlgeschlagen, bleibt vorgemerkt (Fehler werden nie geworfen). */
export async function switchOffCheckout(org: string, invoiceId: string, deps: { port?: Port } = {}): Promise<boolean> {
  try {
    const [inv] = await withOrg(org, (tx) => tx.select({ ref: invoices.checkoutOffRef, number: invoices.number }).from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId))));
    if (!inv?.ref) return true;
    const ref = inv.ref;
    let error: unknown = null;
    try {
      const port = deps.port ?? (await (await import("./integrations")).adapterFor(org, "sumup"));
      if (port.deactivateCheckout) await port.deactivateCheckout(ref.slice("checkout:".length));
    } catch (e) {
      if (!alreadyOff(e)) error = e;
    }
    const attempt = and(eq(archiveCatchupAttempts.organizationId, org), eq(archiveCatchupAttempts.targetKind, KIND), eq(archiveCatchupAttempts.targetId, invoiceId));
    const message = error instanceof Error ? error.message : "unbekannt";
    const tries = await withOrg(org, async (tx) => {
      let n = 0;
      if (error) {
        const [r] = await tx
          .insert(archiveCatchupAttempts)
          .values({ organizationId: org, targetKind: KIND, targetId: invoiceId, attempts: 1, lastAttemptAt: new Date(), lastError: message.slice(0, 300) })
          .onConflictDoUpdate({
            target: [archiveCatchupAttempts.organizationId, archiveCatchupAttempts.targetKind, archiveCatchupAttempts.targetId],
            set: { attempts: sql`${archiveCatchupAttempts.attempts} + 1`, lastAttemptAt: new Date(), lastError: message.slice(0, 300) },
          })
          .returning({ n: archiveCatchupAttempts.attempts });
        n = r.n;
      }
      if (!error || n >= GIVE_UP_AFTER) {
        await tx.update(invoices).set({ checkoutOffRef: null }).where(and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId), eq(invoices.checkoutOffRef, ref)));
        await tx.delete(archiveCatchupAttempts).where(attempt);
      }
      await tx.insert(syncLog).values({
        organizationId: org,
        provider: "sumup",
        direction: "out",
        ok: !error,
        message: (error ? `Zahlungslink konnte nach Storno nicht deaktiviert werden: ${message}` : "Zahlungslink nach Storno deaktiviert").slice(0, 500),
      });
      return n;
    });
    if (error && tries >= REPORT_AFTER) {
      await reportToInbox(
        org,
        `sumup-link:${invoiceId}`,
        `Zahlungslink zu ${inv.number ?? "einer stornierten Rechnung"} ist noch aktiv`,
        `Die Rechnung ${inv.number ?? ""} ist storniert, der Zahlungslink ließ sich bei SumUp aber noch nicht abschalten. PodoHero versucht es noch einige Stunden weiter. Bitte prüfe den Link in deinem SumUp-Konto und schalte ihn dort ab, falls er noch offen ist. Zahlt trotzdem jemand darüber, meldet PodoHero die Zahlung im Posteingang, statt sie zu buchen.`.replace(/\s+/g, " "),
      );
    }
    return !error;
  } catch (e) {
    log.error("sumup.checkout_off_failed", { error: e, organizationId: org });
    return false;
  }
}

/** Cron: vorgemerkte Links aller Praxen nachholen, die fällig sind (nur Zähler in der Antwort). */
export async function switchOffPendingCheckouts(opts: { organizationIds?: string[]; budgetMs?: number; port?: Port } = {}): Promise<{ ok: number; failed: number }> {
  const out = { ok: 0, failed: 0 };
  const started = Date.now();
  const orgs = opts.organizationIds?.map((id) => ({ id })) ?? (await db.select({ id: organizations.id }).from(organizations).orderBy(sql`random()`));
  for (const { id: org } of orgs) {
    // Fehler einer Praxis hält die übrigen nicht auf
    const due = await withOrg(org, (tx) =>
      tx
        .select({ id: invoices.id })
        .from(invoices)
        .leftJoin(archiveCatchupAttempts, and(eq(archiveCatchupAttempts.organizationId, org), eq(archiveCatchupAttempts.targetKind, KIND), eq(archiveCatchupAttempts.targetId, invoices.id)))
        .where(and(eq(invoices.organizationId, org), isNotNull(invoices.checkoutOffRef), sql`(${archiveCatchupAttempts.lastAttemptAt} is null or ${archiveCatchupAttempts.lastAttemptAt} + interval '1 minute' * power(2, ${archiveCatchupAttempts.attempts}) <= now())`))
        .limit(20),
    ).catch((e) => {
      log.error("sumup.checkout_off_query_failed", { error: e, organizationId: org });
      out.failed++;
      return [];
    });
    for (const { id } of due) {
      if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) return out;
      if (await switchOffCheckout(org, id, { port: opts.port })) out.ok++;
      else out.failed++;
    }
  }
  return out;
}
