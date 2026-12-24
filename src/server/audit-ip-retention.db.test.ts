/** Löschlauf für IP-Adressen im Zugriffsprotokoll (Migration 0081): nur ip, nur nach 2 Jahren, sonst bleibt alles unveränderbar */
import { expect, it, vi, describe } from "vitest";
vi.mock("server-only", () => ({}));
import { TEST_DB, withMigratedDatabase } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Zugriffsprotokoll: IP-Adressen nach 2 Jahren", () => {
  it("Lauf der App-Rolle leert nur alte Adressen; jede andere Änderung scheitert – auch für einen Eigentümer ohne Superuser", { timeout: 120_000 }, async (ctx) => {
    const sfx = Math.random().toString(36).slice(2, 8);
    const [own, app] = [`podo_ipo_${sfx}`, `podo_ipa_${sfx}`];
    const ran = await withMigratedDatabase(async (c) => {
      const fails = async (sql: string, code: string) => {
        await c.query("savepoint s");
        await expect(c.query(sql), sql).rejects.toMatchObject({ code });
        await c.query("rollback to savepoint s");
      };
      await c.query("begin");
      try {
        // wie auf einem Server mit eigenem Eigentümer: FORCE RLS gilt auch für ihn
        await c.query(`create role ${own} nosuperuser nobypassrls; create role ${app} nosuperuser nobypassrls`);
        await c.query(`grant create, usage on schema public to ${own}; grant usage on schema public to ${app}; grant select, insert, update, delete on audit_log to ${app}`);
        await c.query(`alter table audit_log owner to ${own}; alter function podo_audit_ip_retention() owner to ${own}`);
        const pub = await c.query("select has_function_privilege($1, 'podo_audit_ip_retention()', 'execute') as ok", [app]);
        expect(pub.rows[0].ok).toBe(false);
        await c.query(`grant execute on function podo_audit_ip_retention() to ${app}`);
        const org = (await c.query("insert into organizations (name, slug) values ('A','a') returning id")).rows[0].id as string;
        await c.query(
          `insert into audit_log (organization_id, action, ip, meta, at) values
             ($1,'alt','203.0.113.1','{"a":1}', now() - interval '2 years 1 day'), (null,'alt-ohne-praxis','203.0.113.2',null, now() - interval '3 years'),
             ($1,'alt-ohne-ip',null,null, now() - interval '3 years'), ($1,'jung','203.0.113.3',null, now() - interval '2 years' + interval '1 day')`,
          [org],
        );
        const all = async () => (await c.query("select id, organization_id, user_id, action, entity, entity_id, ip, meta, at from audit_log order by id")).rows;
        const before = await all();

        await c.query(`set local role ${app}`);
        // ohne die Funktion erreicht die App keine Zeile, auch nicht mit Praxis-Kontext
        await c.query("select set_config('app.org_id', $1, true)", [org]);
        expect((await c.query("update audit_log set ip = null")).rowCount).toBe(0);
        expect((await c.query("delete from audit_log")).rowCount).toBe(0);
        await c.query("select set_config('app.org_id', '', true)");
        expect((await c.query("select podo_audit_ip_retention() as n")).rows[0].n).toBe(2);
        expect((await c.query("select podo_audit_ip_retention() as n")).rows[0].n).toBe(0);
        await c.query("reset role");
        expect(await all()).toEqual(before.map((r) => (r.action.startsWith("alt") ? { ...r, ip: null } : r)));

        // Eigentümer mit Superuser-Rechten (RLS umgangen): der Trigger lässt nur genau diese Änderung zu
        for (const set of ["ip = null where action = 'jung'", "ip = '198.51.100.1' where action = 'alt'", "action = 'x' where action = 'alt'", "meta = '{}' where action = 'alt'", "at = now() where action = 'alt'", "organization_id = null where action = 'alt'"]) {
          await fails(`update audit_log set ${set}`, "P0001");
        }
        await c.query("insert into audit_log (action, ip, at) values ('alt2','203.0.113.4', now() - interval '3 years')");
        await fails("update audit_log set ip = null, action = 'x' where action = 'alt2'", "P0001");
        await fails("update audit_log set ip = '' where action = 'alt2'", "P0001");
        await fails("delete from audit_log where action = 'alt2'", "P0001");
        await fails("truncate audit_log", "P0001");
      } finally {
        await c.query("rollback");
      }
    });
    if (!ran) ctx.skip();
  });
});
