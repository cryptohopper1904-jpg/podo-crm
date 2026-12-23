/**
 * RLS-Wächter (Sicherheitsprüfung M4): JEDE Tabelle mit einer Spalte organization_id muss Row-Level-Security
 * eingeschaltet UND erzwungen (FORCE) haben und mindestens eine Policy tragen – sonst wäre sie für jede Praxis lesbar,
 * sobald eine Abfrage den Filter vergisst. Neue Tabellen fallen hier auf, bevor sie live gehen.
 * Zusätzlich: Die App-Rolle der Tests ist weder Superuser noch BYPASSRLS (sonst prüften alle RLS-Tests nichts).
 * Nur mit TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const url = process.env.TEST_DATABASE_URL;

/**
 * Begründete Ausnahmen: Tabellen mit organization_id, die bewusst OHNE RLS sind, weil sie praxisübergreifend gelesen
 * werden müssen, bevor ein Praxis-Kontext feststeht. Jede Ergänzung braucht eine Begründung und ein Sicherheits-Review.
 */
const EXCEPTIONS: Record<string, string> = {
  memberships: "Anmeldung und Praxis-Wechsel lesen die Mitgliedschaften einer Person über alle Praxen (vor dem Praxis-Kontext)",
  sessions: "Sitzung wird über das Token gefunden, bevor die Praxis feststeht; organization_id ist nur die gewählte Praxis",
  billing_events: "Stripe-Webhook-Protokoll der Plattform (Zuordnung zur Praxis erst bei der Verarbeitung, nur Minimaldaten)",
  promo_redemptions: "Einlösungen von Aktionscodes: Plattform-Auswertung über alle Praxen; App-Rolle darf nur anlegen/lesen",
  patient_links: "Öffentliche Links (Anamnese/Portal) werden über den Token-Hash ohne Praxis-Kontext gefunden – RLS offen (eigener Punkt)",
};

/** Begründete Policies ohne Bezug auf app.org_id (Tabelle.Policy) */
const POLICY_EXCEPTIONS: Record<string, string> = {
  "audit_log.audit_insert": "nur INSERT: Zugriffsprotokoll wird auch ohne Praxis-Kontext geschrieben (Anmeldung, Plattform); Lesen bleibt je Praxis",
  "calendar_feeds.owner_read": "nur SELECT für den Tabellen-Eigentümer (SECURITY-DEFINER-Funktionen des Kalender-Abo-Crons), nicht für die App-Rolle",
};

(url ? describe : describe.skip)("RLS-Wächter: alle Tabellen mit organization_id", () => {
  let pool: Pool;
  beforeAll(() => {
    pool = new Pool({ connectionString: url, max: 1 });
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("RLS eingeschaltet, erzwungen und mit Policy – außer den begründeten Ausnahmen", async () => {
    const { rows } = await pool.query<{ name: string; rls: boolean; force: boolean; policies: number }>(
      `select c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p')
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)
        order by 1`,
    );
    // die Abfrage findet wirklich etwas (sonst wäre der Test wertlos)
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.map((r) => r.name)).toEqual(expect.arrayContaining(["patients", "appointments", "invoices", "treatment_records", "consents"]));
    const unprotected = rows.filter((r) => !(r.rls && r.force && r.policies > 0)).map((r) => r.name);
    const unexpected = unprotected.filter((n) => !(n in EXCEPTIONS));
    expect(unexpected, `Tabellen mit organization_id ohne (erzwungene) RLS bzw. ohne Policy: ${unexpected.join(", ")}`).toEqual([]);
    // Ausnahmeliste aktuell halten: Einträge, die es nicht (mehr) braucht, entfernen
    const stale = Object.keys(EXCEPTIONS).filter((n) => !unprotected.includes(n));
    expect(stale, `Ausnahme nicht mehr nötig (Tabelle fehlt oder hat inzwischen RLS): ${stale.join(", ")}`).toEqual([]);
  });

  it("jede Policy einer Praxis-Tabelle bezieht sich auf den Praxis-Kontext (app.org_id)", async () => {
    const { rows } = await pool.query<{ tbl: string; pol: string; using: string | null; chk: string | null }>(
      `select c.relname as tbl, p.polname as pol, pg_get_expr(p.polqual, p.polrelid) as using, pg_get_expr(p.polwithcheck, p.polrelid) as chk
         from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)`,
    );
    const loose = rows.filter((r) => !/app\.org_id|podo_/.test(`${r.using ?? ""} ${r.chk ?? ""}`)).map((r) => `${r.tbl}.${r.pol}`).filter((n) => !(n in POLICY_EXCEPTIONS));
    expect(loose, `Policies ohne Bezug auf app.org_id: ${loose.join(", ")}`).toEqual([]);
  });

  it("die App-Rolle ist weder Superuser noch BYPASSRLS", async () => {
    const { rows } = await pool.query("select rolsuper, rolbypassrls from pg_roles where rolname = current_user");
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});
