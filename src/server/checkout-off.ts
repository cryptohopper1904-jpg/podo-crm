import "server-only";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { archiveCatchupAttempts, invoices, organizations, syncLog } from "@/db/schema";
import { IntegrationHttpError } from "@/integrations/errors";
import type { PaymentPort } from "@/integrations/types";
import { log } from "@/lib/log";
import { reportToInbox } from "./document-archive";

/**
 * Zahlungslinks bei SumUp abschalten: nach einem Storno, nach einer Zahlung auf anderem Weg (der Link trägt noch den alten
 * Betrag) und wenn ein neuer Link den alten ersetzt. Der Link wird in derselben
 * Transaktion vorgemerkt (invoices.checkout_off_refs, Migration 0083) und erst nach Erfolg ausgetragen. Stürzt der Server
 * dazwischen ab oder antwortet SumUp nicht, holt der Cron (/api/cron/reminders) es nach: Abstand 2^Versuche Minuten, nach
 * 3 Fehlversuchen eine Meldung im Posteingang, nach 10 (rund 17 Stunden) ist mit einer zweiten Meldung Schluss.
 */
const KIND = "sumup_checkout";
const REPORT_AFTER = 3;
const GIVE_UP_AFTER = 10;
const LINK = "checkout:";

/** Nur Zahlungslinks („checkout:<id>“) lassen sich abschalten; ein Terminal-Start („reader:<id>“) nicht. */
export const isCheckoutLink = (ref: string | null): ref is string => !!ref && ref.startsWith(LINK) && ref.length > LINK.length;

/** SET-Wert für invoices.checkout_off_refs: Link zusätzlich vormerken */
export const markCheckoutOff = (ref: string | null): SQL => (isCheckoutLink(ref) ? sql`array_append(${invoices.checkoutOffRefs}, ${ref})` : sql`${invoices.checkoutOffRefs}`);

/** SET-Werte: Link von der Rechnung nehmen (Portal, Mail und PDF zeigen ihn nicht mehr) und zum Abschalten vormerken */
export const retireCheckout = (ref: string) => ({ paymentLinkUrl: null, checkoutRef: null, checkoutOffRefs: markCheckoutOff(ref) });

type Port = Pick<PaymentPort, "deactivateCheckout" | "getTransaction">;
type Outcome = { ref: string; error?: string; note?: "missing" | "closed" };

/** Einen Link abschalten. Wirft nie; `error` = später noch einmal versuchen. */
async function switchOff(org: string, port: Port, ref: string): Promise<Outcome> {
  const id = ref.slice(LINK.length);
  try {
    if (port.deactivateCheckout) await port.deactivateCheckout(id);
    return { ref };
  } catch (e) {
    const status = e instanceof IntegrationHttpError ? e.status : 0;
    if (status === 404) return { ref, note: "missing" };
    if (status !== 409) return { ref, error: e instanceof Error ? e.message : "unbekannt" };
  }
  // 409: schon abgeschlossen – womöglich bezahlt. Nachsehen und wie einen Webhook verarbeiten: Bezahltes wird gebucht oder, bei
  // stornierter Rechnung, im Posteingang gemeldet (einmal je Zahlung).
  try {
    const { processSumupEvent } = await import("./webhooks");
    const res = await processSumupEvent(org, { provider: "sumup", externalId: `off:${id}`, type: "CHECKOUT_STATUS_CHANGED", objectId: id, status: null, needsFetch: true, raw: null }, { port: port as PaymentPort });
    return res === "Status pending" || res === "Status unknown" ? { ref, error: "SumUp nennt keinen Abschluss für den Link" } : { ref, note: "closed" };
  } catch (e) {
    return { ref, error: e instanceof Error ? e.message : "unbekannt" };
  }
}

const NOTE = { missing: "Zahlungslink bei SumUp nicht gefunden", closed: "Zahlungslink war bei SumUp schon abgeschlossen" };

/**
 * Vorgemerkte Links einer Rechnung abschalten. false = mindestens einer bleibt vorgemerkt (Fehler werden nie geworfen).
 * `retry` (Cron): Versuche weiterzählen. Sonst kam gerade ein Link dazu, und die Zählung beginnt neu – der Zähler gilt je
 * Rechnung, der neue Link soll nicht mit den Fehlversuchen eines älteren aufgegeben werden.
 */
export async function switchOffCheckout(org: string, invoiceId: string, deps: { port?: Port; retry?: boolean } = {}): Promise<boolean> {
  try {
    const row = and(eq(invoices.organizationId, org), eq(invoices.id, invoiceId));
    const [inv] = await withOrg(org, (tx) => tx.select({ refs: invoices.checkoutOffRefs, number: invoices.number, status: invoices.status }).from(invoices).where(row));
    if (!inv?.refs.length) return true;
    let port: Port | null = deps.port ?? null;
    let portError = "";
    try {
      port ??= await (await import("./integrations")).adapterFor(org, "sumup");
    } catch (e) {
      portError = e instanceof Error ? e.message : "unbekannt";
    }
    const results: Outcome[] = [];
    for (const ref of new Set(inv.refs)) results.push(port ? await switchOff(org, port, ref) : { ref, error: portError });

    const attempt = and(eq(archiveCatchupAttempts.organizationId, org), eq(archiveCatchupAttempts.targetKind, KIND), eq(archiveCatchupAttempts.targetId, invoiceId));
    const { tries, open, missing } = await withOrg(org, async (tx) => {
      // Storno und Cron können gleichzeitig laufen: Was der andere inzwischen erledigt hat, zählt hier nicht mehr
      const [now] = await tx.select({ refs: invoices.checkoutOffRefs }).from(invoices).where(row).for("update");
      const mine = results.filter((r) => now?.refs.includes(r.ref));
      const failed = mine.filter((r) => r.error);
      let n = 0;
      if (!deps.retry) await tx.delete(archiveCatchupAttempts).where(attempt);
      if (failed.length) {
        const lastError = failed[0].error!.slice(0, 300);
        const [r] = await tx
          .insert(archiveCatchupAttempts)
          .values({ organizationId: org, targetKind: KIND, targetId: invoiceId, attempts: 1, lastAttemptAt: new Date(), lastError })
          .onConflictDoUpdate({
            target: [archiveCatchupAttempts.organizationId, archiveCatchupAttempts.targetKind, archiveCatchupAttempts.targetId],
            set: { attempts: sql`${archiveCatchupAttempts.attempts} + 1`, lastAttemptAt: new Date(), lastError },
          })
          .returning({ n: archiveCatchupAttempts.attempts });
        n = r.n;
      }
      const giveUp = n >= GIVE_UP_AFTER;
      const left = (now?.refs ?? []).filter((ref) => !mine.some((r) => r.ref === ref && (giveUp || !r.error)));
      if (mine.length) await tx.update(invoices).set({ checkoutOffRefs: left }).where(row);
      if (!failed.length || giveUp) await tx.delete(archiveCatchupAttempts).where(attempt);
      if (mine.length) {
        await tx.insert(syncLog).values(
          mine.map((r) => ({
            organizationId: org,
            provider: "sumup" as const,
            direction: "out" as const,
            ok: !r.error,
            entity: "invoice",
            entityId: invoiceId,
            message: `${r.error ? `Zahlungslink konnte nicht abgeschaltet werden: ${r.error}` : r.note ? NOTE[r.note] : "Zahlungslink abgeschaltet"}`.slice(0, 400) + ` (${r.ref.slice(0, 80)})`,
          })),
        );
      }
      return { tries: n, open: failed, missing: mine.filter((r) => r.note === "missing") };
    });

    const name = inv.number ? `Rechnung ${inv.number}` : "einer Rechnung";
    const why = inv.status === "cancelled" ? `Der Zahlungslink zur stornierten ${name} gilt nicht mehr` : `Ein Zahlungslink zu ${name} gilt nicht mehr`;
    const later = "Zahlt trotzdem jemand darüber, bucht oder meldet PodoHero die Zahlung nur, solange SumUp verbunden ist.";
    // z. B. nach einem Wechsel des SumUp-Kontos: Der Link kann im alten Konto noch offen sein. Eine Meldung je Link.
    for (const { ref } of missing)
      await reportToInbox(org, `sumup-link-fehlt:${ref}`, `Zahlungslink zu ${name} nicht gefunden`, `${why}. SumUp kennt ihn im verbundenen Konto nicht mehr. Hast du das SumUp-Konto gewechselt, prüfe bitte im früheren Konto, ob er dort noch offen ist. Sonst ist nichts zu tun.`);
    for (const { ref } of open) {
      if (tries >= GIVE_UP_AFTER)
        await reportToInbox(org, `sumup-link-ende:${ref}`, `Zahlungslink zu ${name} bitte von Hand abschalten`, `${why}, ließ sich bei SumUp aber nicht abschalten. PodoHero versucht es nicht weiter. Bitte schalte ihn in deinem SumUp-Konto ab. ${later}`);
      else if (tries >= REPORT_AFTER)
        await reportToInbox(org, `sumup-link:${ref}`, `Zahlungslink zu ${name} ist noch aktiv`, `${why}, ließ sich bei SumUp aber noch nicht abschalten. PodoHero versucht es noch einige Stunden weiter und meldet sich, falls es nicht klappt. ${later}`);
    }
    return !open.length;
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
        .where(and(eq(invoices.organizationId, org), sql`cardinality(${invoices.checkoutOffRefs}) > 0`, sql`(${archiveCatchupAttempts.lastAttemptAt} is null or ${archiveCatchupAttempts.lastAttemptAt} + interval '1 minute' * power(2, ${archiveCatchupAttempts.attempts}) <= now())`))
        .limit(20),
    ).catch((e) => {
      log.error("sumup.checkout_off_query_failed", { error: e, organizationId: org });
      out.failed++;
      return [];
    });
    for (const { id } of due) {
      if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) return out;
      if (await switchOffCheckout(org, id, { port: opts.port, retry: true })) out.ok++;
      else out.failed++;
    }
  }
  return out;
}
