/** Führt alle Migrationen aus (als DB-Eigentümer, nicht als App-Rolle). */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { appRoleProblem } from "../src/lib/app-role";
import { appliedMigrations, missing, readJournal, skippedError, willBeSkipped } from "../src/db/migration-check";
import { scrubDbError } from "../src/db/scrub-errors";

/**
 * Migration 0048 legt den eindeutigen Index je SumUp-Transaktion nur an, wenn es keine doppelten Referenzen gibt.
 * Fehlt er, laut warnen (Deploy läuft weiter) – die Dubletten müssen fachlich geklärt werden.
 */
async function warnMissingPaymentRefIndex(pool: Pool) {
  const r = await pool.query("select 1 from pg_indexes where schemaname = 'public' and indexname = 'payments_org_sumup_ref'");
  if (r.rowCount) return;
  console.error(
    [
      "",
      "WARNUNG: Index payments_org_sumup_ref fehlt – doppelte SumUp-Referenzen in payments vorhanden (Migration 0048).",
      "SumUp-Zahlungen sind dann nur über die Zeilensperre gegen Doppelbuchung geschützt. Dubletten prüfen",
      "(als Superuser bzw. Rolle mit BYPASSRLS, RLS ist erzwungen):",
      "  select organization_id, external_ref, count(*), array_agg(invoice_id) from payments",
      "  where external_ref like 'sumup:%' group by 1, 2 having count(*) > 1;",
      "Nach der Klärung (Storno/Gegenbuchung, Steuerberatung) Migration erneut ausführen oder den Index anlegen:",
      "  create unique index payments_org_sumup_ref on payments (organization_id, external_ref) where external_ref like 'sumup:%';",
      "",
    ].join("\n"),
  );
}

/** Migration 0053 legt den Index bei doppelten Stripe-Kunden-IDs nicht an – dann laut warnen. */
async function warnMissingStripeCustomerIndex(pool: Pool) {
  const r = await pool.query("select 1 from pg_indexes where schemaname = 'public' and indexname = 'organizations_stripe_customer_id'");
  if (r.rowCount) return;
  console.error(
    [
      "",
      "WARNUNG: Index organizations_stripe_customer_id fehlt – eine Stripe-Kunden-ID ist mehreren Praxen zugeordnet (Migration 0053).",
      "Webhooks werden dann womöglich der falschen Praxis zugeordnet. Dubletten prüfen:",
      "  select stripe_customer_id, array_agg(id) from organizations where stripe_customer_id is not null group by 1 having count(*) > 1;",
      "Nach der Klärung den Index anlegen:",
      "  create unique index organizations_stripe_customer_id on organizations (stripe_customer_id) where stripe_customer_id is not null;",
      "",
    ].join("\n"),
  );
}

async function main() {
  const url = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_MIGRATION_URL fehlt");
  const pool = new Pool({ connectionString: url });
  // NOTICEs aus Migrationen (z. B. 0048: Index wegen Dubletten nicht angelegt) im Deploy-Log ausgeben
  pool.on("connect", (client) => {
    client.on("notice", (n) => {
      // harmlose Meldungen idempotenter DDL („… does not exist, skipping“ / „already exists, skipping“) auslassen
      if (/, skipping$/.test(n.message ?? "")) return;
      console.warn(`[migrate] NOTICE: ${n.message}`);
    });
  });
  // drizzle überspringt Migrationen mit zu kleinem `when` still → vorher prüfen (noch nichts geändert) und danach abgleichen
  const journal = readJournal("./drizzle");
  const skipped = willBeSkipped(journal, await appliedMigrations(pool));
  if (skipped.length) throw skippedError(skipped, "before");
  await pool.query("create extension if not exists pgcrypto");
  // Trigramm-Suche (Patientensuche „Meinten Sie“, Migration 0044) – auch dort idempotent angelegt
  await pool.query("create extension if not exists pg_trgm");
  await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  const absent = missing(journal, await appliedMigrations(pool));
  if (absent.length) throw skippedError(absent, "after");
  // App-Rolle (kein Superuser, unterliegt RLS) mit Rechten versorgen, falls vorhanden
  const appRole = process.env.DB_APP_ROLE ?? "podo_app";
  if (!/^[a-z_][a-z0-9_]*$/.test(appRole)) throw new Error("Ungültiger Rollenname");
  const r = await pool.query("select rolsuper, rolbypassrls from pg_roles where rolname = $1", [appRole]);
  // Ausdrücklich genannte App-Rolle (DB_APP_ROLE) muss es geben – sonst liefe die App später ohne Rechte oder, schlimmer,
  // jemand trägt aus Verlegenheit die Eigentümer-Rolle in DATABASE_URL ein (RLS wirkungslos). Ohne DB_APP_ROLE bleibt
  // das Überspringen erlaubt (Entwicklung/Tests mit nur einer Rolle) – dann aber laut.
  const problem = appRoleProblem(appRole, r.rows[0] ?? null, process.env.DB_APP_ROLE !== undefined && process.env.DB_APP_ROLE !== "");
  if (problem?.fatal) throw new Error(problem.message);
  if (problem) console.warn(`[migrate] WARNUNG: ${problem.message}`);
  if (r.rowCount) {
    await pool.query(`grant usage on schema public to ${appRole}`);
    await pool.query(`grant select, insert, update, delete on all tables in schema public to ${appRole}`);
    await pool.query(`grant usage, select on all sequences in schema public to ${appRole}`);
    // SECURITY-DEFINER-Funktionen, die die App selbst aufruft (EXECUTE ist PUBLIC entzogen, Migration *_kontext_haertung)
    await pool.query(`grant execute on function podo_delete_patient(uuid), podo_calendar_feeds_active(), podo_calendar_feeds_health(interval), podo_promo_redemption_count(uuid), podo_audit_ip_retention() to ${appRole}`);
    // Einlösungen von Aktionscodes sind ein Nachweis: die App-Rolle darf sie nur anlegen und lesen.
    // Gelöscht werden sie nur mit der Praxis (FK-Kaskade bzw. Löschlauf als Eigentümer, src/server/purge-organization.ts).
    await pool.query(`revoke update, delete on promo_redemptions from ${appRole}`);
    // Vertriebs-Einstellungen (genau eine Zeile, Kanarienwert des Sperrlisten-Schlüssels, Trigger 0043): die App-Rolle
    // darf sie nicht löschen – sonst ließe sich der Kanarienwert per Löschen und Neuanlegen umgehen.
    await pool.query(`revoke delete on sales_settings from ${appRole}`);
    // Beleg-Archiv, Zahlungsbelege und Anrechnungen (Migration 0049) sind append-only: zusätzlich zum Trigger kein
    // UPDATE/DELETE für die App-Rolle (gelöscht wird nur mit der Praxis im Löschlauf als Eigentümer).
    await pool.query(`revoke update, delete on document_archive, payment_receipts, invoice_credits from ${appRole}`);
    // Unterschriften je Behandlung (Migration 0064, GKV-Leistungsnachweis) sind append-only: kein UPDATE/DELETE
    await pool.query(`revoke update, delete on treatment_signatures from ${appRole}`);
    // Nachträgliche Zuordnung Behandlung → Verordnung (Migration 0079) ist append-only
    await pool.query(`revoke update, delete on record_prescription_links from ${appRole}`);
    // Alte und neue Werte berichtigter Verordnungen (Migration 0079) sind append-only: nur lesen und anlegen; gelöscht
    // wird nur mit der Person (podo_delete_patient) bzw. der Praxis
    await pool.query(`revoke update, delete, truncate on prescription_changes from ${appRole}`);
    // Therapieberichte nie löschen, Vermerke „Folgeverordnung angefordert“ append-only (Migration 0065) – gelöscht wird
    // nur mit der Person über podo_delete_patient (SECURITY DEFINER, Eigentümer)
    await pool.query(`revoke delete on therapy_reports from ${appRole}`);
    await pool.query(`revoke update, delete on follow_up_requests from ${appRole}`);
    // Absetzungen und Korrekturvermerke (Migration 0066, GKV Paket C) sind Abrechnungsunterlagen: nie löschen (Status
    // ändern bzw. Korrektur abschließen, beides per Trigger begrenzt) – gelöscht wird nur mit der Praxis
    await pool.query(`revoke delete on gkv_deductions, prescription_corrections from ${appRole}`);
    // Archiv der Übergabepakete und Auszahlungen des Abrechnungszentrums (Migration 0068, GKV Paket E) sind append-only:
    // kein UPDATE/DELETE (zusätzlich Trigger) – gelöscht wird nur mit der Praxis im Löschlauf als Eigentümer
    await pool.query(`revoke update, delete on billing_batch_exports, billing_batch_payouts from ${appRole}`);
    // Personen nur über podo_delete_patient löschen (SECURITY DEFINER, Prüfung der Aufbewahrungsgründe, Löschfreigabe in
    // podo_private.delete_grants – Migration 0067, AppSec K2); Praxen nur im Löschlauf als Eigentümer
    // (src/server/purge-organization.ts); organizations hat RLS nur mit Praxis-Kontext (Migration 0069)
    await pool.query(`revoke delete on patients, organizations from ${appRole}`);
    // Lösch-Guards rufen podo_owner_delete_allowed auch als App-Rolle auf (Ergebnis dann immer false, 0067)
    await pool.query(`grant execute on function podo_owner_delete_allowed(oid, uuid) to ${appRole}`);
    // nur lesend: Migrationsstand für /api/health/deep (Tabelle legt drizzle beim ersten migrate an)
    await pool.query(`grant usage on schema drizzle to ${appRole}`);
    await pool.query(`grant select on drizzle.__drizzle_migrations to ${appRole}`);
  }
  await warnMissingPaymentRefIndex(pool);
  await warnMissingStripeCustomerIndex(pool);
  await pool.end();
  console.log("Migrationen ausgeführt.");
}

main().catch((e) => {
  console.error(scrubDbError(e));
  process.exit(1);
});
