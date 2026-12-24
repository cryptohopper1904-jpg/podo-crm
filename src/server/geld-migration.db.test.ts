/** Migration 0077 auf Altbestand, der nicht zu den neuen Regeln passt: läuft durch, ist wiederholbar, Neues bleibt geschützt. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { TEST_DB, withMigratedDatabase } from "./__tests__/db-fixtures";

describe.skipIf(!TEST_DB)("Migration 0077 (eigene DB)", () => {
  it("alte Gutscheine mit gesetztem sold_invoice_id halten sie nicht auf", async () => {
    const statements = readFileSync(path.join(__dirname, "../../drizzle/0077_geld.sql"), "utf8").split("--> statement-breakpoint");
    const names = ["vouchers_opening_redeemed_nonneg", "vouchers_origin_check", "vouchers_sold_invoice_id_invoices_id_fk"];
    const ran = await withMigratedDatabase(async (c) => {
      const state = async () => (await c.query("select conname, convalidated from pg_constraint where conname = any($1) order by 1", [names])).rows.map((r) => [r.conname, r.convalidated]);
      // frisch migriert: alles bestätigt
      expect(await state()).toEqual(names.map((n) => [n, true]));

      // Stand vor 0077 nachstellen
      for (const n of names) await c.query(`alter table vouchers drop constraint ${n}`);
      await c.query("drop trigger vouchers_fk_same_org on vouchers; drop trigger vouchers_guard on vouchers");
      await c.query("alter table vouchers drop column origin, drop column vat_rate, drop column cancelled_at");
      const org = (await c.query("insert into organizations (name, slug) values ('Test', 'test-0077') returning id")).rows[0].id;
      const insert = "insert into vouchers (organization_id, code, issued_at, valid_until, amount_cents, opening_redeemed_cents, sold_invoice_id) values ($1, $2, '2026-01-01', '2029-12-31', 5000, $3, $4)";
      await c.query(insert, [org, "ALT-1", 0, "00000000-0000-4000-8000-000000000001"]);
      await c.query(insert, [org, "ALT-2", -100, null]);
      const before = (await c.query("select code, sold_invoice_id, opening_redeemed_cents from vouchers order by code")).rows;

      for (let run = 0; run < 2; run++) {
        for (const s of statements) await c.query(s);
        expect(await state()).toEqual(names.map((n) => [n, false]));
      }
      expect((await c.query("select code, sold_invoice_id, opening_redeemed_cents from vouchers order by code")).rows).toEqual(before);
      // Neues bleibt geschützt
      await expect(c.query(insert, [org, "NEU-1", -1, null])).rejects.toThrow(/nonneg/);
      await expect(c.query(insert, [org, "NEU-2", 0, "00000000-0000-4000-8000-000000000002"])).rejects.toThrow();

      // Bestand bereinigt: der nächste Lauf bestätigt die Regeln
      await c.query("alter table vouchers disable trigger vouchers_guard; delete from vouchers; alter table vouchers enable trigger vouchers_guard");
      for (const s of statements) await c.query(s);
      expect(await state()).toEqual(names.map((n) => [n, true]));
    });
    if (!ran) console.warn("Übersprungen: Recht CREATE DATABASE fehlt.");
  }, 60_000);
});
