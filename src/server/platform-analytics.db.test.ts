/** Betreiber-Auswertung: Abo-Ereignisse und erste Nutzung je Praxis kommen trotz RLS an, Demo/Intern zählen nicht. */
import { afterAll, beforeAll, expect, describe, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Betreiber-Auswertung (DB)", () => {
  const f = fixtures(TEST_DB!);
  let pa: typeof import("./platform-analytics");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    pa = await import("./platform-analytics");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  // nur die selbst angelegten Praxen prüfen – andere Tests legen in derselben Datenbank parallel weitere an
  const facts = async (id: string) => {
    const { db } = await import("@/db");
    const { organizations } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [o] = await db.select().from(organizations).where(eq(organizations.id, id));
    return pa.practiceFacts(o, null);
  };

  it("liest Abo, ersten Termin und erste Rechnung trotz RLS, ohne Patientendaten; Demo ist ausgenommen", async () => {
    const org = await f.org();
    expect(await facts(org)).toMatchObject({ hasAppointment: false, hasInvoice: false, startedMonths: [], endedMonths: [] });
    await f.pool.query("update organizations set plan = 'starter', subscription_status = 'active', stripe_subscription_id = $2 where id = $1", [org, `sub_${org}`]);
    const patient = await f.patient(org, { lastName: "Geheimnachname" });
    await f.invoice(org, patient, 4200);
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at) values ($1, $2, now(), now() + interval '30 min')", [org, patient]));
    await f.asOrg(org, (c) => c.query(`insert into audit_log (organization_id, action, meta) values ($1, 'billing.event', '{"type":"checkout.session.completed"}')`, [org]));
    const x = await facts(org);
    expect(x).toMatchObject({ plan: "starter", excluded: false, hasAppointment: true, hasInvoice: true, endedMonths: [] });
    expect(x.startedMonths).toHaveLength(1);
    expect(x.startedMonths[0]).toMatch(/^\d{4}-\d{2}$/);
    expect(JSON.stringify(x)).not.toContain("Geheimnachname");
    expect((await facts(await f.org({ settings: { demo: true } }))).excluded).toBe(true);
  });
});
