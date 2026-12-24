/**
 * Hash-Kette der Doku bei echter Gleichzeitigkeit (zwei offene Transaktionen, eigene Verbindungen) gegen PostgreSQL.
 * Nur mit TEST_DATABASE_URL; erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
import { sql } from "drizzle-orm";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

type Row = { hash: string; prev_hash: string | null; created_at: Date; findings: string };

(TEST_DB ? describe : describe.skip)("Hash-Kette der Doku bei parallelen Einträgen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let records: typeof import("./records");
  let dbm: typeof import("@/db");
  let org: string, user: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    records = await import("./records");
    dbm = await import("@/db");
    org = await f.org();
    user = await f.user(org);
  });
  afterAll(async () => {
    await f.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  const ctx = () => ({ org, userId: user, role: "owner" as const });
  const save = (patientId: string, findings: string) => dbm.withOrg(org, (tx) => records.insertTreatmentRecord(tx, ctx(), { patientId, findings, servicesText: "Behandlung" }));
  const byTime = async (patientId: string): Promise<Row[]> => (await f.asOrg(org, (c) => c.query("select hash, prev_hash, created_at, findings from treatment_records where patient_id = $1 order by created_at", [patientId]))).rows;
  /** lückenlose Kette: nach der Erfassungszeit gelesen zeigt jeder Eintrag auf den davor */
  const expectChain = (rows: Row[]) => rows.forEach((r, i) => expect(r.prev_hash).toBe(i ? rows[i - 1].hash : null));

  it("früher begonnene, später gespeicherte Doku: Kette bleibt lückenlos und die nächste Doku lässt sich speichern", async () => {
    const p = await f.patient(org);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const first = dbm.withOrg(org, async (tx) => {
      await tx.execute(sql`select 1`); // Transaktion läuft (now() steht fest), die Sperre der Kette ist noch nicht geholt
      started();
      await gate;
      return records.insertTreatmentRecord(tx, ctx(), { patientId: p, findings: "A", servicesText: "Behandlung" });
    });
    await begun;
    await save(p, "B");
    release();
    await first;
    await save(p, "C");
    const rows = await byTime(p);
    expect(rows.map((r) => r.findings)).toEqual(["B", "A", "C"]);
    expectChain(rows);
  });

  it("erneutes Absenden mit derselben Kennung: vorhandener Eintrag, Änderungen werden gemeldet, Fremde sehen nichts", async () => {
    const p = await f.patient(org);
    const id = crypto.randomUUID();
    const foot = [{ side: "left" as const, point: "FR", label: "Ferse" }];
    const base = { recordId: id, patientId: p, findings: "A", servicesText: "Behandlung", footPoints: foot, mediaIds: [], braceAction: "none", signed: false };
    const again = (over: object = {}, who = user) =>
      dbm.withOrg(org, async (tx) => {
        await records.lockPatientChain(tx, p);
        return records.savedAttempt(tx, { ...ctx(), userId: who }, { ...base, ...over });
      });
    expect(await again()).toBeNull();
    await dbm.withOrg(org, (tx) => records.insertTreatmentRecord(tx, ctx(), { id, patientId: p, findings: "A", servicesText: "Behandlung", footPoints: foot, structured: { braceAction: "none", mediaIds: [] } }));
    expect(await again()).toEqual({ existing: id });
    for (const change of [{ findings: "A, ergänzt" }, { footPoints: [] }, { mediaIds: [crypto.randomUUID()] }, { braceAction: "check" }, { signed: true }, { treatedOn: "2020-01-01" }]) {
      expect(await again(change), JSON.stringify(change)).toEqual({ error: expect.stringContaining("schon gespeichert") });
    }
    expect(await again({}, await f.user(org))).toBeNull();
    expect(await byTime(p)).toHaveLength(1);
  });

  it("viele gleichzeitige Einträge: keine Verzweigung, kein Eintrag geht verloren", async () => {
    const p = await f.patient(org);
    await Promise.all(Array.from({ length: 8 }, (_, i) => save(p, `Nr. ${i}`)));
    const rows = await byTime(p);
    expect(rows).toHaveLength(8);
    expectChain(rows);
  });

  it("Bestand mit vertauschter Erfassungszeit: angehängt wird am echten Ende, alte Hashes bleiben", async () => {
    const p = await f.patient(org);
    await save(p, "1");
    const [one] = await byTime(p);
    // Eintrag wie vor der Korrektur: Nachfolger mit ÄLTERER Erfassungszeit
    await f.asOrg(org, (c) =>
      c.query(
        "insert into treatment_records (organization_id, patient_id, author_id, treated_at, findings, prev_hash, hash, created_at) values ($1,$2,$3,now(),'2',$4,$5,$6::timestamptz - interval '1 second')",
        [org, p, user, one.hash, `alt-${p}`, one.created_at],
      ),
    );
    const before = await byTime(p);
    await save(p, "3");
    const rows = await byTime(p);
    expect(rows.find((r) => r.findings === "3")!.prev_hash).toBe(`alt-${p}`);
    expect(rows.filter((r) => r.findings !== "3")).toEqual(before);
  });
});
