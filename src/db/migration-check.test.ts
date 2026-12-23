import { describe, expect, it } from "vitest";
import { appliedMigrations, missing, readJournal, willBeSkipped } from "./migration-check";

const j = [{ tag: "0001_a", when: 100 }, { tag: "0002_b", when: 200 }, { tag: "0003_c", when: 150 }, { tag: "0004_d", when: 300 }];

describe("Migrationen gegen das Journal prüfen", () => {
  it("frische Datenbank: nichts vorab beanstandet, danach muss alles da sein", () => {
    expect(willBeSkipped(j, [])).toEqual([]);
    expect(missing(j, [100, 200, 150, 300])).toEqual([]);
  });
  it("kleineres `when` als die letzte angewendete Migration → würde übersprungen", () => {
    expect(willBeSkipped(j, [100, 200])).toEqual(["0003_c"]);
    expect(missing(j, [100, 200, 300])).toEqual(["0003_c"]);
  });
  it("neue Migration am Ende ist in Ordnung; zusätzliche Zeilen (Zurückrollen auf älteren Code) auch", () => {
    expect(willBeSkipped([j[0], j[1], j[3]], [100, 200])).toEqual([]);
    expect(willBeSkipped([j[0]], [100, 200, 300])).toEqual([]);
    expect(missing([j[0]], [100, 200, 300])).toEqual([]);
  });
  it("liest bigint-Text; ohne Tabelle leer", async () => {
    const db = (t: string | null) => ({ query: async (q: string) => ({ rows: q.includes("to_regclass") ? [{ t }] : [{ created_at: "1795076859152" }] }) });
    expect(await appliedMigrations(db(null))).toEqual([]);
    expect(await appliedMigrations(db("drizzle.__drizzle_migrations"))).toEqual([1795076859152]);
  });
  it("Journal im Repo: eindeutige, aufsteigende Zeitstempel", () => {
    const when = readJournal("./drizzle").map((e) => e.when);
    expect(when).toEqual([...new Set(when)].sort((a, b) => a - b));
  });
});
