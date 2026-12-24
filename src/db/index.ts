import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "./schema";
// Fehler jeder Abfrage ohne übergebene Werte (Namen, Geburtsdaten …) – gilt für alles, was `db` benutzt
import "./scrub-errors";

const globalForDb = globalThis as unknown as { pool?: Pool };

const pool =
  globalForDb.pool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.DB_POOL_MAX ?? 10),
    // ist der Pool erschöpft, nach 10 s mit Fehler abbrechen statt unbegrenzt zu warten
    connectionTimeoutMillis: 10_000,
  });
if (process.env.NODE_ENV !== "production") globalForDb.pool = pool;

export const db = drizzle(pool, { schema });
export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Führt `fn` in einer Transaktion aus, in der `app.org_id` gesetzt ist.
 * Row-Level-Security (drizzle/0001_security.sql) lässt dann nur Zeilen dieses Mandanten zu.
 * App-Code filtert zusätzlich immer selbst nach organizationId (Defense in Depth).
 */
export async function withOrg<T>(organizationId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  // Ein leerer/ungültiger Kontext würde organizations (0069) freigeben und die übrigen Tabellen leeren – nie still zulassen
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organizationId)) throw new Error("withOrg: ungültige Praxis-ID");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${organizationId}, true)`);
    return fn(tx);
  });
}

/**
 * Schreibzugriff auf die geschützten Abo-/Tariffelder der Praxis (organizations: plan, subscription_status,
 * trial_ends_at, current_period_end, past_due_since, seats, stripe_*; reservierte settings-Schlüssel – Trigger podo_org_billing_guard,
 * Migration 0074). Setzt `app.billing_write = on` nur für `fn` und nur in dieser Transaktion.
 *
 * NUR an den Stellen verwenden, die Tarif/Abo ändern dürfen: Stripe-Webhooks und Abo-Aktionen (src/server/billing.ts,
 * subscription-cancel.ts), Plattform-Konsole (platform.ts), Aktionscodes (promo-codes.ts), Ende des Nur-Lesen-Modus
 * (readonly-expiry.ts). Nie in Formular-Aktionen der Praxis-Einstellungen.
 *
 * `exec` = `db`: eigene Transaktion. `exec` = laufende Transaktion (auch aus withOrg): die Freigabe gilt nur während
 * `fn` und wird danach wieder entzogen.
 */
export async function withBillingWrite<T>(exec: Db | Tx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const on = sql`select set_config('app.billing_write', 'on', true)`;
  if (!isTx(exec)) {
    return exec.transaction(async (tx) => {
      await tx.execute(on);
      return fn(tx);
    });
  }
  // verschachtelt (äußerer Aufruf hat die Freigabe schon): nichts setzen und vor allem nichts entziehen
  const prev = await exec.execute(sql`select current_setting('app.billing_write', true) as v`);
  if ((prev.rows[0] as { v?: string | null } | undefined)?.v === "on") return fn(exec);
  await exec.execute(on);
  const result = await fn(exec);
  // nach einem Fehler ist die Transaktion ohnehin abgebrochen – dann nichts zurückzusetzen
  await exec.execute(sql`select set_config('app.billing_write', 'off', true)`);
  return result;
}

/**
 * Praxisübergreifendes Lesen für die Plattform-Konsole (Auswertung der Aktionscodes): setzt `app.platform_read = on` nur
 * für diese Transaktion. Aufrufer prüfen vorher requirePlatformAdmin(). Schreiben ist damit nicht möglich.
 */
export async function withPlatformRead<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.platform_read', 'on', true)`);
    return fn(tx);
  });
}

/** Laufende Transaktion (hat `rollback`) oder die Pool-Verbindung `db`? */
function isTx(exec: Db | Tx): exec is Tx {
  return typeof (exec as { rollback?: unknown }).rollback === "function";
}

export { schema };
