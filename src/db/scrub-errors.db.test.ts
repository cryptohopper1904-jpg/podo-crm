/**
 * Datenbankfehler dürfen keine Personendaten ins Server-Protokoll tragen (src/db/scrub-errors.ts).
 * Echter Fehler mit erfundenem Namen in einem eigenen Prozess: geprüft wird, was wirklich auf stdout/stderr steht.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TEST_DB } from "@/server/__tests__/db-fixtures";

const NAME = "Zwetschgenmus-Testperson";
const BIRTH = "1960-02-31";

/** führt `body` mit db/withOrg/sql/schema aus und gibt den Fehler aus wie Next.js bei einer unbehandelten Ausnahme */
function run(body: string) {
  const code = `
    import { randomUUID } from "node:crypto";
    import { sql } from "drizzle-orm";
    import { db, withOrg, schema } from "@/db";
    async function main() {
      const org = randomUUID();
      await db.insert(schema.organizations).values({ id: org, name: "Testpraxis", slug: "scrub-" + org.slice(0, 8) });
      try { ${body} ; console.log("KEIN FEHLER"); }
      catch (e) {
        console.error(e);
        console.log((e as Error).message, (e as Error).stack, String((e as { cause?: unknown }).cause));
        console.log("CODE=" + (e as { cause?: { code?: string } }).cause?.code, "CONSTRAINT=" + (e as { cause?: { constraint?: string } }).cause?.constraint);
      }
      await db.$client.end();
    }
    void main();`;
  const root = path.resolve(__dirname, "../..");
  const r = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "--input-type=module-typescript", "-"], {
    cwd: root, input: code, encoding: "utf8", timeout: 60_000, env: { ...process.env, DATABASE_URL: TEST_DB },
  });
  return r.stdout + r.stderr;
}

(TEST_DB ? describe : describe.skip)("Datenbankfehler im Protokoll", () => {
  it("ungültiges Datum: weder Name noch Datum, aber Code und Abfrage", () => {
    const out = run(`await withOrg(org, (tx) => tx.insert(schema.patients).values({ organizationId: org, number: 1, lastName: ${JSON.stringify(NAME)}, birthDate: ${JSON.stringify(BIRTH)} }))`);
    expect(out).toContain("CODE=22008");
    expect(out).toContain('insert into "patients"');
    expect(out).not.toContain(NAME);
    expect(out).not.toContain(BIRTH);
  }, 60_000);

  it("Prüfregel verletzt („Failing row contains …“): kein Name, aber Code und Regel", () => {
    const out = run(`await withOrg(org, (tx) => tx.insert(schema.patients).values({ organizationId: org, number: 1, lastName: ${JSON.stringify(NAME)}, insurerIk: "x" }))`);
    expect(out).toContain("CODE=23514");
    expect(out).toContain("CONSTRAINT=patients_insurer_ik_check");
    expect(out).not.toContain(NAME);
  }, 60_000);

  it("doppelter Wert („Key (…)=(…) already exists“): kein Wert, aber Code und Regel", () => {
    const mail = "zwetschgenmus@example.org";
    const row = `{ email: ${JSON.stringify(mail)}, name: ${JSON.stringify(NAME)}, passwordHash: "x" }`;
    const out = run(`await db.transaction(async (tx) => { await tx.insert(schema.users).values(${row}); await tx.insert(schema.users).values(${row}); })`);
    expect(out).toContain("CODE=23505");
    expect(out).not.toContain(mail);
    expect(out).not.toContain(NAME);
  }, 60_000);
});
