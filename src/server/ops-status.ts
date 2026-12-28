import "server-only";
import { sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { db } from "@/db";
import { evaluateDbLog, evaluateDbRole, evaluateIntegrationsMode, evaluateMigrations, evaluateOverdueDeletions, evaluateReadonlyExpiryCron, evaluateTimestamp, MAX_AGE_SECONDS, parseEpoch, type CheckResult } from "@/lib/ops-health";
import { overdueCutoff } from "@/lib/org-deletion";
import { readonlyExpiryEnabled } from "@/lib/readonly-expiry";

/**
 * Betriebs-Zustand (Migrationsstand, Zeitstempel der Backup-/Cron-Läufe) – gemeinsam genutzt von
 * /api/health/deep und der Plattform-Konsole. Nur Zustände, Zeiten und Zähler, keine Personendaten.
 */

export function withTimeout<T>(p: Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

async function readStatus(dir: string, file: string): Promise<string | null> {
  try {
    return await readFile(path.join(dir, file), "utf8");
  } catch {
    return null;
  }
}

export async function checkMigrations(): Promise<CheckResult> {
  let journal: { count: number; latestWhen: number | null; latestTag: string | null } | null = null;
  try {
    const raw = JSON.parse(await readFile(path.join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8")) as { entries?: { when: number; tag: string }[] };
    const entries = raw.entries ?? [];
    const last = entries.at(-1);
    journal = { count: entries.length, latestWhen: last?.when ?? null, latestTag: last?.tag ?? null };
  } catch {
    journal = null;
  }
  let applied: { count: number; latestWhen: number | null } | null = null;
  try {
    const r = await withTimeout(db.execute<{ n: number; w: string | null }>(sql`select count(*)::int as n, max(created_at)::text as w from drizzle.__drizzle_migrations`));
    const row = r.rows[0];
    applied = { count: Number(row?.n ?? 0), latestWhen: row?.w ? Number(row.w) : null };
  } catch {
    applied = null;
  }
  return evaluateMigrations(applied, journal);
}

/** Eindeutiger Index je SumUp-Transaktion (Migration 0048 legt ihn bei Dubletten nicht an) – fehlt er: warn. */
export async function checkPaymentRefIndex(): Promise<CheckResult> {
  try {
    const r = await withTimeout(db.execute(sql`select 1 from pg_indexes where schemaname = 'public' and indexname = 'payments_org_sumup_ref'`));
    return r.rows.length ? { status: "ok" } : { status: "warn", hint: "Index payments_org_sumup_ref fehlt (doppelte SumUp-Referenzen, siehe Deploy-Log)" };
  } catch {
    return { status: "fail", hint: "Index-Status nicht lesbar" };
  }
}

/**
 * Eindeutiger Index je Stripe-Kunden-ID (Migration 0053 legt ihn bei Dubletten nicht an). Fehlt er: fail – teilen sich
 * zwei Praxen eine Kunden-ID, träfen Kündigung und Löschlauf auch die andere Praxis (AppSec L-1; beide brechen dann ab).
 */
export async function checkStripeCustomerIndex(): Promise<CheckResult> {
  try {
    const r = await withTimeout(db.execute(sql`select 1 from pg_indexes where schemaname = 'public' and indexname = 'organizations_stripe_customer_id'`));
    return r.rows.length ? { status: "ok" } : { status: "fail", hint: "Index organizations_stripe_customer_id fehlt (doppelte Stripe-Kunden-IDs, siehe Deploy-Log)" };
  } catch {
    return { status: "fail", hint: "Index-Status nicht lesbar" };
  }
}

/** Verbindet sich die App mit einer Rolle, die RLS umgeht (Superuser/BYPASSRLS) oder der die Tabellen gehören? Dann fail (Sicherheitsprüfung M4). */
export async function checkDbRole(): Promise<CheckResult> {
  try {
    const r = await withTimeout(
      // pg_has_role: auch die Mitgliedschaft in der Eigentümer-Rolle zählt (gleiche Prüfung wie im Trigger podo_org_billing_guard)
      db.execute<{ rolsuper: boolean; rolbypassrls: boolean; ownsorganizations: boolean }>(
        sql`select r.rolsuper, r.rolbypassrls, pg_has_role(current_user, c.relowner, 'USAGE') as ownsorganizations
              from pg_roles r cross join pg_class c
             where r.rolname = current_user and c.oid = 'public.organizations'::regclass`,
      ),
    );
    return evaluateDbRole(r.rows[0]);
  } catch {
    return { status: "fail", hint: "Datenbank-Rolle nicht lesbar" };
  }
}

/** Schreibt die Datenbank Feldinhalte ins Log? Die laufende Einstellung lesen, nicht die Konfigurationsdatei. */
export async function checkDbLog(): Promise<CheckResult> {
  try {
    const r = await withTimeout(db.execute<{ v: string }>(sql`select current_setting('log_error_verbosity') as v`));
    return evaluateDbLog(r.rows[0]?.v);
  } catch {
    return { status: "fail", hint: "Protokoll-Einstellung der Datenbank nicht lesbar" };
  }
}

/** Testmodus der Schnittstellen in Produktion → warn (Sicherheitsprüfung N3) */
export const checkIntegrationsMode = (): CheckResult => evaluateIntegrationsMode(process.env.INTEGRATIONS_MODE, process.env.NODE_ENV);

/**
 * Überfällige Löschanträge (Recht R-8): Antrag + 30 Tage Karenzzeit + 14 Tage („spätestens 14 Tage danach“, AGB § 9 Nr. 2)
 * überschritten, Praxis aber noch da – Löschlauf vergessen oder abgebrochen → warn. Nur die Anzahl, keine IDs oder Namen.
 */
export async function checkOverdueDeletions(now: Date = new Date()): Promise<CheckResult> {
  try {
    const r = await withTimeout(
      db.execute<{ n: number }>(sql`select count(*)::int as n from organizations where deletion_requested_at is not null and deletion_requested_at < ${overdueCutoff(now).toISOString()}::timestamptz`),
    );
    return evaluateOverdueDeletions(Number(r.rows[0]?.n ?? 0));
  } catch {
    return { status: "fail", hint: "Löschanträge nicht lesbar" };
  }
}

/** Alter des letzten Backups und der Cron-Läufe (Zeitstempel-Dateien in STATUS_DIR). */
export async function checkTimestamps(): Promise<Record<"backup" | "cronReminders" | "cronKim" | "cronAufbewahrung" | "cronNurLesen", CheckResult>> {
  const dir = process.env.STATUS_DIR;
  if (!dir) {
    const skipped: CheckResult = { status: "skipped", hint: "STATUS_DIR nicht gesetzt" };
    return { backup: skipped, cronReminders: skipped, cronKim: skipped, cronAufbewahrung: skipped, cronNurLesen: readonlyExpiryEnabled() ? skipped : evaluateReadonlyExpiryCron(false, null) };
  }
  const now = Date.now();
  const [backup, reminders, kim, retention, retentionFirst, nurLesen] = await Promise.all([
    readStatus(dir, "backup.last"),
    readStatus(dir, "cron-reminders.last"),
    readStatus(dir, "cron-kim.last"),
    readStatus(dir, "cron-aufbewahrung.last"),
    // vom cron-Container beim ersten Start geschrieben (deploy/docker-compose.yml)
    readStatus(dir, "cron-aufbewahrung.first"),
    readStatus(dir, "cron-nur-lesen.last"),
  ]);
  return {
    backup: evaluateTimestamp(parseEpoch(backup), MAX_AGE_SECONDS.backup, now, "noch kein Backup erfasst"),
    cronReminders: evaluateTimestamp(parseEpoch(reminders), MAX_AGE_SECONDS.cron, now),
    cronKim: evaluateTimestamp(parseEpoch(kim), MAX_AGE_SECONDS.cron, now),
    // täglicher Löschlauf Online-Anfragen (/api/cron/aufbewahrung); Fehlschlag einer Praxis → kein Zeitstempel → fail.
    // Noch nie erfolgreich: warn bis 26 h nach dem ersten Start des cron-Containers, danach fail (nicht dauerhaft warn)
    cronAufbewahrung: evaluateTimestamp(parseEpoch(retention), MAX_AGE_SECONDS.dailyCron, now, "noch kein Lauf erfasst", parseEpoch(retentionFirst)),
    // Ende des Nur-Lesen-Modus (Löschankündigung, gesetzliche Frist): Ausfall muss auffallen
    cronNurLesen: evaluateReadonlyExpiryCron(readonlyExpiryEnabled(), parseEpoch(nurLesen), now),
  };
}
