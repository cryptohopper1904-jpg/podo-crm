/**
 * Patientenliste mit mehr als 2.000 Personen: Filter, Gesamtzahl und Blättern in der Datenbank – vorher filterte die
 * Liste nur die ersten 300 Namen („Überfällig“ zeigte zu wenige). Der SQL-Filter muss exakt patientStatus() entsprechen.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { AuthContext } from "@/lib/auth/session";
import { patientStatus } from "@/lib/patient-status";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Patientenliste: Filter und Blättern (DB)", () => {
  const f = fixtures(TEST_DB!);
  let pts: typeof import("./patients");
  let org: string;
  let user: string;
  const auth = () => ({ role: "owner", support: null, organization: { id: org }, user: { id: user }, can: () => true }) as unknown as AuthContext;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    pts = await import("./patients");
    org = await f.org();
    user = await f.user(org, "owner");
    // 2.050 Personen, letzter Besuch vor 100 Tagen (überfällig bei Standard-Intervall)
    await f.asOrg(org, async (c) => {
      await c.query("insert into patients (organization_id, number, last_name, first_name) select $1, g, 'Listenname' || (g % 40), 'Test' from generate_series(1, 2050) g", [org]);
      await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) select $1, id, now() - interval '100 days', now() - interval '100 days' + interval '30 minutes', 'done' from patients", [org]);
    });
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("„Überfällig“ findet alle, nennt die Gesamtzahl und blättert ohne Lücken und Doppelte", async () => {
    const first = await pts.listPatients(auth(), { status: "overdue" });
    expect(first).toMatchObject({ total: 2050, page: 1, pages: 21 });
    expect(first.rows).toHaveLength(100);
    const seen = new Set<string>();
    for (let p = 1; p <= first.pages; p++) for (const r of (await pts.listPatients(auth(), { status: "overdue", page: p })).rows) seen.add(r.id);
    expect(seen.size).toBe(2050);
    // Seite hinter dem Ende → letzte Seite
    expect(await pts.listPatients(auth(), { status: "overdue", page: 999 })).toMatchObject({ page: 21 });
    expect((await pts.listPatients(auth(), { status: "quatsch" })).total).toBe(0);
  });

  it("SQL-Filter = patientStatus() an allen Grenzen, Verstorbene nur unter „Verstorben“", async () => {
    const o2 = await f.org();
    const a2 = { ...auth(), organization: { id: o2 } } as unknown as AuthContext;
    const cases: { id: string; days: number | null; weeks: number | null }[] = [];
    for (const weeks of [null, 1, 12, 50, 52]) {
      for (const days of [null, 0, 20, 21, 22, 55, 57, 97, 99, 363, 366, 377, 379, 419, 421, 433, 435]) {
        const id = await f.patient(o2, { lastName: `Grenze${weeks}-${days}` });
        await f.asOrg(o2, async (c) => {
          await c.query("update patients set visit_interval_weeks = $2 where id = $1", [id, weeks]);
          if (days !== null) await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1, $2, now() - make_interval(secs => $3::int * 86400 - 60), now() - make_interval(secs => $3::int * 86400 - 61), 'done')", [o2, id, days]);
        });
        cases.push({ id, days, weeks });
      }
    }
    const dead = await f.patient(o2, { lastName: "Verstorben" });
    await f.asOrg(o2, (c) => c.query(`update patients set extra = '{"deceased": {"at": "2026-01-01"}}'::jsonb where id = $1`, [dead]));
    const got = new Map<string, string>();
    for (const status of ["new", "active", "overdue", "inactive"]) for (const r of (await pts.listPatients(a2, { status })).rows) {
      expect(got.has(r.id)).toBe(false);
      got.set(r.id, status);
      expect(r.status).toBe(status);
    }
    const now = Date.now();
    for (const c of cases) expect(got.get(c.id), JSON.stringify(c)).toBe(patientStatus(c.days === null ? null : new Date(now - c.days * 86400_000 + 60_000), c.weeks));
    expect(got.has(dead)).toBe(false);
    expect((await pts.listPatients(a2, { status: "deceased" })).rows.map((r) => r.id)).toEqual([dead]);
  });
});
