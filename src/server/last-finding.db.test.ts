/** „Letzter Befund“ (DB): neuester Eintrag samt Zahl der Nachträge, nur mit medical.read, Mandantentrennung (erfundene Daten). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { can, type Permission, type Role } from "@/lib/auth/permissions";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Letzter Befund (DB)", () => {
  const f = fixtures(TEST_DB!);
  let mod: typeof import("./last-finding");
  let withOrg: typeof import("@/db").withOrg;
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    mod = await import("./last-finding");
    ({ withOrg } = await import("@/db"));
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const last = (org: string, patient: string, role: Role = "owner") => {
    const auth = { organization: { id: org }, can: (p: Permission) => can(role, p) } as unknown as Parameters<typeof mod.lastFinding>[0];
    return withOrg(org, (tx) => mod.lastFinding(auth, tx, patient));
  };

  it("neuester Behandlungstag zählt (auch bei nachgetragenen Einträgen), Rechte je Rolle, keine fremde Praxis", async () => {
    const org = await f.org();
    const user = await f.user(org);
    const patient = await f.patient(org, { lastName: "Befund" });
    expect(await last(org, patient)).toBeNull();
    let prev: string | null = null;
    // der ältere Behandlungstag wird später eingetragen (Nachtrag einer vergessenen Doku)
    for (const [day, text, hash] of [["2030-03-10", "neu", "h1"], ["2030-02-01", "alt", "h2"]]) {
      await f.asOrg(org, (c) => c.query("insert into treatment_records (organization_id, patient_id, author_id, treated_at, findings, prev_hash, hash) values ($1,$2,$3,$4::date + time '10:00',$5,$6,$7)", [org, patient, user, day, text, prev, hash]));
      prev = hash;
    }
    const r = await last(org, patient);
    expect(r).toMatchObject({ findings: "neu", author: "Test", addenda: 0 });
    await f.asOrg(org, (c) => c.query("insert into record_addenda (organization_id,record_id,author_id,text,hash) values ($1,$2,$3,'Nachtrag','n1')", [org, r!.id, user]));
    expect((await last(org, patient))!.addenda).toBe(1);
    expect((await last(org, patient, "trainee"))!.findings).toBe("neu");
    expect(await last(org, patient, "reception")).toBeNull();
    expect(await last(org, patient, "accountant")).toBeNull();
    expect(await last(await f.org(), patient)).toBeNull();
  });
});
