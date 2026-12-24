/**
 * RLS-Wächter (Sicherheitsprüfung M4): JEDE Tabelle mit einer Spalte organization_id muss Row-Level-Security
 * eingeschaltet UND erzwungen (FORCE) haben und mindestens eine Policy tragen – sonst wäre sie für jede Praxis lesbar,
 * sobald eine Abfrage den Filter vergisst. Neue Tabellen fallen hier auf, bevor sie live gehen.
 * Zusätzlich: Die App-Rolle der Tests ist weder Superuser noch BYPASSRLS (sonst prüften alle RLS-Tests nichts).
 * Nur mit TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { evaluateDbRole } from "@/lib/ops-health";

const url = process.env.TEST_DATABASE_URL;

/**
 * Begründete Ausnahmen: Tabellen mit organization_id, die bewusst OHNE RLS sind, weil sie praxisübergreifend gelesen
 * werden müssen, bevor ein Praxis-Kontext feststeht. Jede Ergänzung braucht eine Begründung und ein Sicherheits-Review.
 */
const EXCEPTIONS: Record<string, string> = {
  memberships: "Anmeldung und Praxis-Wechsel lesen die Mitgliedschaften einer Person über alle Praxen (vor dem Praxis-Kontext); Plan in zwei Schritten: docs/BETRIEB.md, Abschnitt 6",
  sessions: "Sitzung wird über das Token gefunden, bevor die Praxis feststeht; organization_id ist nur die gewählte Praxis",
  patient_links: "Öffentliche Links (Anamnese/Portal) werden über den Token-Hash ohne Praxis-Kontext gefunden – RLS offen (docs/BETRIEB.md, Abschnitt 6)",
};

/** Begründete Policies ohne Bezug auf app.org_id (Tabelle.Policy) */
const POLICY_EXCEPTIONS: Record<string, string> = {
  "audit_log.audit_insert": "nur INSERT: Zugriffsprotokoll wird auch ohne Praxis-Kontext geschrieben (Anmeldung, Plattform); Lesen bleibt je Praxis",
  "audit_log.audit_retention_read": "nur SELECT für den Tabellen-Eigentümer und nur Einträge älter als 2 Jahre (podo_audit_ip_retention), nicht für die App-Rolle",
  "audit_log.audit_retention_update": "nur für den Tabellen-Eigentümer, nur Einträge älter als 2 Jahre, nur ip = NULL (podo_audit_ip_retention; Trigger podo_audit_log_guard lässt sonst nichts zu)",
  "calendar_feeds.owner_read": "nur SELECT für den Tabellen-Eigentümer (SECURITY-DEFINER-Funktionen des Kalender-Abo-Crons), nicht für die App-Rolle",
  "billing_events.billing_write_only": "Stripe-Protokoll der Plattform ohne feste Praxis: nur mit app.billing_write = on (withBillingWrite), sonst weder lesen noch schreiben",
  "promo_redemptions.platform_read": "nur SELECT mit app.platform_read = on (withPlatformRead: Plattform-Konsole; podo_promo_redemption_count) – Schreiben bleibt je Praxis",
};

/**
 * Teile einer Policy ohne Bezug auf den Praxis-Kontext, USING und WITH CHECK getrennt: Eine Policy mit gebundenem USING, aber
 * offenem WITH CHECK ließe Zeilen in fremde Praxen schreiben (und umgekehrt lesen). cmd wie pg_policy.polcmd:
 * r = SELECT, a = INSERT, w = UPDATE, d = DELETE, * = ALL. Fehlt WITH CHECK bei w/*, verwendet PostgreSQL USING.
 */
function looseParts(p: { cmd: string; using: string | null; chk: string | null }): string[] {
  const bound = (e: string | null) => /app\.org_id|podo_/.test(e ?? "");
  const out: string[] = [];
  if (p.cmd !== "a" && !bound(p.using)) out.push("USING");
  if (p.cmd === "a" ? !bound(p.chk) : (p.cmd === "w" || p.cmd === "*") && p.chk !== null && !bound(p.chk)) out.push("WITH CHECK");
  return out;
}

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

  it("jede Policy einer Praxis-Tabelle bindet Lesen (USING) UND Schreiben (WITH CHECK) an den Praxis-Kontext (app.org_id)", async () => {
    const { rows } = await pool.query<{ tbl: string; pol: string; cmd: string; permissive: boolean; using: string | null; chk: string | null }>(
      `select c.relname as tbl, p.polname as pol, p.polcmd as cmd, p.polpermissive as permissive,
              pg_get_expr(p.polqual, p.polrelid) as using, pg_get_expr(p.polwithcheck, p.polrelid) as chk
         from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and p.polpermissive
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)`,
    );
    expect(rows.length).toBeGreaterThan(40);
    const loose = rows.flatMap((r) => looseParts(r).map((part) => ({ name: `${r.tbl}.${r.pol}`, part }))).filter((x) => !(x.name in POLICY_EXCEPTIONS));
    expect(loose, `Policies ohne Bezug auf app.org_id: ${loose.map((x) => `${x.name} (${x.part})`).join(", ")}`).toEqual([]);
  });

  it("die Prüfung erkennt eine Policy, die nur auf einer Seite gebunden ist", () => {
    const org = "(organization_id = (current_setting('app.org_id'::text, true))::uuid)";
    expect(looseParts({ cmd: "*", using: org, chk: "true" })).toEqual(["WITH CHECK"]);
    expect(looseParts({ cmd: "*", using: "true", chk: org })).toEqual(["USING"]);
    // ohne WITH CHECK gilt bei ALL/UPDATE der USING-Ausdruck auch für neue Zeilen
    expect(looseParts({ cmd: "*", using: org, chk: null })).toEqual([]);
    expect(looseParts({ cmd: "a", using: null, chk: "true" })).toEqual(["WITH CHECK"]);
    expect(looseParts({ cmd: "r", using: org, chk: null })).toEqual([]);
  });

  it("die App-Rolle ist weder Superuser noch BYPASSRLS", async () => {
    const { rows } = await pool.query("select rolsuper, rolbypassrls from pg_roles where rolname = current_user");
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("die App-Rolle ist nicht Eigentümerin von organizations; die Eigentümer-Rolle würde im Systemstatus gemeldet (evaluateDbRole)", async () => {
    const q = `select r.rolsuper, r.rolbypassrls, pg_has_role(current_user, c.relowner, 'USAGE') as ownsorganizations
                 from pg_roles r cross join pg_class c where r.rolname = current_user and c.oid = 'public.organizations'::regclass`;
    expect(evaluateDbRole((await pool.query(q)).rows[0]).status).toBe("ok");
    if (!process.env.TEST_OWNER_DATABASE_URL) return;
    const owner = new Pool({ connectionString: process.env.TEST_OWNER_DATABASE_URL, max: 1 });
    try {
      expect(evaluateDbRole((await owner.query(q)).rows[0]).status).toBe("fail");
    } finally {
      await owner.end();
    }
  });
});
