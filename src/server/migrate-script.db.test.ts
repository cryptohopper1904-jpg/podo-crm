/** scripts/migrate.ts gegen eine eigene, bestehende Datenbank: läuft durch, bricht aber ab, wenn eine Migration still übersprungen würde. */
import { execFile } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { TEST_DB, testOwnerUrl, withMigratedDatabase } from "./__tests__/db-fixtures";

const run = (url: string) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile("node_modules/.bin/tsx", ["scripts/migrate.ts"], { env: { ...process.env, DATABASE_MIGRATION_URL: url } }, (e, stdout, stderr) => resolve({ code: e ? 1 : 0, out: stdout + stderr }));
  });

(TEST_DB ? describe : describe.skip)("Migrationsskript (DB)", () => {
  it("bestehende Datenbank: in Ordnung; ausgelassene Migration: klarer Fehler, nichts geändert", async (ctx) => {
    const ok = await withMigratedDatabase(async (c) => {
      const url = new URL(testOwnerUrl());
      url.pathname = `/${(await c.query("select current_database() as n")).rows[0].n}`;
      expect(await run(url.toString())).toMatchObject({ code: 0, out: expect.stringContaining("Migrationen ausgeführt.") });
      // so sieht es aus, wenn eine Migration mit kleinerem `when` erst nach einer neueren gemergt wird
      const [, second] = (await c.query("select id, created_at from drizzle.__drizzle_migrations order by created_at desc limit 2")).rows;
      await c.query("delete from drizzle.__drizzle_migrations where id = $1", [second.id]);
      const count = async () => (await c.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n;
      const before = await count();
      const r = await run(url.toString());
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/1 Migration\(en\) würden still übersprungen: \d{4}_/);
      expect(await count()).toBe(before);
    });
    if (!ok) ctx.skip();
  }, 60_000);
});
