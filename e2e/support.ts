import { randomInt } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import type { Page } from "@playwright/test";
import { totpCode } from "../src/lib/auth/totp";

/** Demo-Zugang anmelden inkl. Pflicht-2FA-Einrichtung (setzt die 2FA vorher zurück). Endet auf /heute. */
export async function loginDemoWithFreshTotp(page: Page): Promise<void> {
  await resetDemoTotp();
  await loginAndSetupTotp(page, DEMO_EMAIL);
}

/** Anmelden (Demo-Passwort) mit Ersteinrichtung der 2FA; die Person darf noch keine 2FA haben. Endet auf /heute. */
export async function loginAndSetupTotp(page: Page, email: string, end: RegExp = /\/heute/): Promise<void> {
  // Jede Anmeldung kommt von einem eigenen Anschluss (Beispielnetz 198.18.0.0/15): Die Drosselung (30 Anmeldungen je
  // Anschluss in 15 Minuten) träfe sonst die ganze Testreihe, sobald ein Test wiederholt wird.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${randomInt(256)}.${randomInt(1, 255)}` });
  await page.goto("/login");
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.waitForURL(/\/login\/2fa-einrichten/);
  await page.getByRole("button", { name: "Jetzt einrichten" }).click();
  const secret = (await page.locator("code").innerText()).replace(/\s/g, "");
  await page.getByLabel("Code", { exact: true }).fill(totpCode(secret));
  await page.getByRole("button", { name: "Bestätigen" }).click();
  await page.waitForURL(end);
}

export const DEMO_EMAIL = "demo@podocrm.local";
export const DEMO_PASSWORD = "demo-passwort-123";

function dbUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL (bzw. E2E_DATABASE_URL) fehlt.");
  return url;
}

/**
 * 2FA der Demo-Inhaber:in zurücksetzen: Inhaber:innen haben Pflicht-2FA (Gesamt-Review H1) – der Test richtet
 * sie bei jedem Lauf über /login/2fa-einrichten neu ein (users hat keine RLS).
 */
export async function resetDemoTotp(): Promise<void> {
  const pool = new Pool({ connectionString: dbUrl(), max: 1 });
  try {
    await pool.query("update users set totp_enabled = false, totp_secret_enc = null, totp_last_step = null where email = $1", [DEMO_EMAIL]);
  } finally {
    await pool.end();
  }
}

export type OwnPractice = { org: string; user: string; email: string; asOrg: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>; end: () => Promise<void> };

/**
 * Eigene, leere Praxis mit Inhaber:in (Stammdaten, Einwilligungen und Passwort wie die Demo-Praxis) – für Abläufe, die
 * sich nicht zurücknehmen lassen (Tagesabschluss) oder feste Zahlen brauchen. Jeder Lauf legt eine neue an, damit
 * Wiederholungen und andere Testdateien nichts voneinander sehen.
 */
export async function createOwnPractice(): Promise<OwnPractice> {
  const pool = new Pool({ connectionString: dbUrl(), max: 2 });
  const sfx = Math.random().toString(36).slice(2, 10);
  const email = `e2e-${sfx}@example.org`;
  const demo = "(select m.organization_id from memberships m join users u on u.id = m.user_id where u.email = $1 order by m.created_at limit 1)";
  const org = (
    await pool.query(
      `insert into organizations (name, slug, legal_name, street, zip, city, phone, email, tax_number, iban, state, settings, plan, subscription_status, trial_ends_at)
       select 'E2E Praxis', $2, legal_name, street, zip, city, phone, email, tax_number, iban, state, settings, 'trial', 'trialing', now() + interval '20 days' from organizations where id = ${demo} returning id`,
      [DEMO_EMAIL, `e2e-${sfx}`],
    )
  ).rows[0].id as string;
  const user = (await pool.query("insert into users (email, name, password_hash, email_verified_at) select $2, 'Eva Test', password_hash, now() from users where email = $1 returning id", [DEMO_EMAIL, email])).rows[0].id as string;
  await pool.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [org, user]);
  return {
    org,
    user,
    email,
    async asOrg(fn) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("select set_config('app.org_id', $1, true)", [org]);
        const r = await fn(c);
        await c.query("commit");
        return r;
      } catch (e) {
        await c.query("rollback").catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    },
    end: () => pool.end(),
  };
}

/** Slug der Demo-Praxis (scripts/seed-demo.ts erzeugt ihn zufällig) – organizations hat keine RLS. */
export async function demoSlug(): Promise<string> {
  const pool = new Pool({ connectionString: dbUrl(), max: 1 });
  try {
    const r = await pool.query(
      "select o.slug from organizations o join memberships m on m.organization_id = o.id join users u on u.id = m.user_id where u.email = $1 order by o.created_at limit 1",
      [DEMO_EMAIL],
    );
    if (!r.rows[0]) throw new Error("Demo-Praxis nicht gefunden – bitte `pnpm db:seed` ausführen.");
    return r.rows[0].slug as string;
  } finally {
    await pool.end();
  }
}

/** Termin für eine Person der Demo-Praxis direkt anlegen (RLS über app.org_id), z. B. in der Vergangenheit/Zukunft. */
export async function insertAppointment(patientId: string, startsAt: Date): Promise<string> {
  const pool = new Pool({ connectionString: dbUrl(), max: 1 });
  const c = await pool.connect();
  try {
    const org = await c.query(
      "select o.id from organizations o join memberships m on m.organization_id = o.id join users u on u.id = m.user_id where u.email = $1 order by o.created_at limit 1",
      [DEMO_EMAIL],
    );
    await c.query("begin");
    await c.query("select set_config('app.org_id', $1, true)", [org.rows[0].id]);
    const r = await c.query(
      "insert into appointments (organization_id, patient_id, starts_at, ends_at, status, title) values ($1, $2, $3, $3::timestamptz + interval '45 minutes', 'planned', 'E2E-Termin') returning id",
      [org.rows[0].id, patientId, startsAt.toISOString()],
    );
    await c.query("commit");
    return r.rows[0].id as string;
  } finally {
    c.release();
    await pool.end();
  }
}

/** Verbindungsoption für Testdaten, die Tarif/Abo-Felder einer Praxis direkt setzen (wie src/server/__tests__/db-fixtures.ts) */
const BILLING_WRITE = "-c app.billing_write=on";

/**
 * Abo-Felder der Demo-Praxis setzen (direkt in der DB) und eine Funktion zum Wiederherstellen zurückgeben.
 * Für „Abo kündigen“: eine Pseudo-Abo-ID „sub_mock_…“ läuft gegen StripeMock (ohne STRIPE_SECRET_KEY), nie gegen Stripe.
 */
export async function setDemoBilling(patch: { plan: string; subscriptionStatus: string; stripeSubscriptionId: string | null }): Promise<() => Promise<void>> {
  // Testdaten: Abo-Felder sind geschützt (Trigger podo_org_billing_guard, Migration 0074) – nur mit app.billing_write
  const pool = new Pool({ connectionString: dbUrl(), max: 1, options: BILLING_WRITE });
  try {
    const sel = await pool.query(
      "select o.id, o.plan, o.subscription_status, o.stripe_subscription_id, o.current_period_end, o.settings from organizations o join memberships m on m.organization_id = o.id join users u on u.id = m.user_id where u.email = $1 order by o.created_at limit 1",
      [DEMO_EMAIL],
    );
    const before = sel.rows[0];
    await pool.query(
      "update organizations set plan = $2, subscription_status = $3, stripe_subscription_id = $4, current_period_end = now() + interval '20 days' where id = $1",
      [before.id, patch.plan, patch.subscriptionStatus, patch.stripeSubscriptionId],
    );
    return async () => {
      const p = new Pool({ connectionString: dbUrl(), max: 1, options: BILLING_WRITE });
      try {
        await p.query("update organizations set plan = $2, subscription_status = $3, stripe_subscription_id = $4, current_period_end = $5, settings = $6 where id = $1", [
          before.id,
          before.plan,
          before.subscription_status,
          before.stripe_subscription_id,
          before.current_period_end,
          before.settings,
        ]);
      } finally {
        await p.end();
      }
    };
  } finally {
    await pool.end();
  }
}

/** SQL in der Demo-Praxis (App-Rolle, RLS über app.org_id) in einer Transaktion – für gezielt herbeigeführte Zustände. */
export async function withDemoOrg<T>(fn: (q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>, org: string) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: dbUrl(), max: 1 });
  const c = await pool.connect();
  try {
    const org = await c.query(
      "select o.id from organizations o join memberships m on m.organization_id = o.id join users u on u.id = m.user_id where u.email = $1 order by o.created_at limit 1",
      [DEMO_EMAIL],
    );
    await c.query("begin");
    await c.query("select set_config('app.org_id', $1, true)", [org.rows[0].id]);
    const r = await fn((sql, params) => c.query(sql, params as unknown[]), org.rows[0].id as string);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}

/** Produkt „E2E <name>“ mit Bestandsführung unter Mindestbestand anlegen (Hinweis „Bestand knapp“ auf Heute), RLS über app.org_id */
export async function insertLowStockProduct(name: string, stock: number, minStock: number): Promise<void> {
  await withDemoOrg(async (q, org) => {
    // Produkte früherer Läufe archivieren (wiederholte Läufe gegen dieselbe Datenbank), damit der Hinweis dieses zeigt
    await q("update products set active = false where organization_id = $1 and name like 'E2E %'", [org]);
    const p = await q(
      "insert into products (organization_id, name, price_cents, track_stock, min_stock) values ($1, $2, 990, true, $3) returning id",
      [org, `E2E ${name}`, minStock],
    );
    if (stock > 0) {
      await q("insert into stock_movements (organization_id, product_id, kind, quantity, occurred_on) values ($1, $2, 'receipt', $3, current_date)", [org, p.rows[0].id, stock]);
    }
  });
}
