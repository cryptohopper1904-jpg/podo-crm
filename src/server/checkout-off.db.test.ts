/** Zahlungslink nach Storno abschalten: vorgemerkt im Storno, Nachholen nach Fehler oder Absturz, Meldung, Ende. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { IntegrationHttpError } from "@/integrations/errors";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

describe.skipIf(!TEST_DB)("Zahlungslink nach Storno (DB)", () => {
  const f = fixtures(TEST_DB!);
  let off: typeof import("./checkout-off");
  let invoices: typeof import("./invoices");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    off = await import("./checkout-off");
    invoices = await import("./invoices");
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const world = async (ref: string | null = "checkout:co-1") => {
    const org = await f.org();
    const user = await f.user(org);
    const inv = await f.invoice(org, await f.patient(org));
    await f.asOrg(org, (c) => c.query("update invoices set checkout_ref = $2, payment_link_url = 'https://pay.example/x' where id = $1", [inv, ref]));
    const auth = { organization: { id: org, name: "T" }, user: { id: user, name: "Test" }, can: () => true } as never;
    const one = (sql: string, p: unknown[] = [inv]) => f.asOrg(org, async (c) => (await c.query(sql, p)).rows);
    return {
      org, inv,
      cancel: () => invoices.cancelInvoice(auth, inv, "Test"),
      ref: async () => (await one("select checkout_off_ref, status from invoices where id = $1"))[0],
      pending: () => f.asOrg(org, (c) => c.query("update invoices set status = 'cancelled', checkout_ref = null, checkout_off_ref = $2 where id = $1", [inv, ref])),
      inbox: () => one("select subject from messages where thread_key = $1", [`sumup-link:${inv}`]),
      attempts: async () => (await one("select attempts from archive_catchup_attempts where target_kind = 'sumup_checkout' and target_id = $1"))[0]?.attempts ?? 0,
      due: () => f.asOrg(org, (c) => c.query("update archive_catchup_attempts set last_attempt_at = now() - interval '3 days' where target_id = $1", [inv])),
      run: (port: { deactivateCheckout: (id: string) => Promise<void> }) => off.switchOffPendingCheckouts({ organizationIds: [org], port }),
    };
  };
  const failing = (status = 500) => ({ deactivateCheckout: vi.fn(async () => { throw new IntegrationHttpError("sumup", status, "nein", "DELETE", "/x"); }) });

  it("Storno merkt den Link vor und schaltet ihn gleich ab (Testmodus)", async () => {
    const w = await world();
    await w.cancel();
    expect(await w.ref()).toEqual({ checkout_off_ref: null, status: "cancelled" });
  });

  it("Storno gelingt auch, wenn SumUp nicht antwortet – der Link bleibt vorgemerkt", async () => {
    const w = await world();
    const integrations = await import("./integrations");
    const spy = vi.spyOn(integrations, "adapterFor").mockRejectedValue(new Error("Netz weg"));
    await w.cancel();
    spy.mockRestore();
    expect(await w.ref()).toEqual({ checkout_off_ref: "checkout:co-1", status: "cancelled" });
    expect(await w.attempts()).toBe(1);
  });

  it("Terminal-Start wird nicht vorgemerkt", async () => {
    const w = await world("reader:ct-1");
    await w.cancel();
    expect((await w.ref()).checkout_off_ref).toBeNull();
  });

  it("Absturz nach dem Storno: Cron schaltet genau diesen Link ab, danach nichts mehr", async () => {
    const w = await world();
    await w.pending();
    const port = { deactivateCheckout: vi.fn(async () => undefined) };
    expect(await w.run(port)).toEqual({ ok: 1, failed: 0 });
    expect(await w.run(port)).toEqual({ ok: 0, failed: 0 });
    expect(port.deactivateCheckout.mock.calls).toEqual([["co-1"]]);
  });

  it.each([404, 409])("SumUp kennt den Link nicht mehr bzw. er ist abgeschlossen (%i): erledigt", async (status) => {
    const w = await world();
    await w.pending();
    expect(await w.run(failing(status))).toEqual({ ok: 1, failed: 0 });
    expect((await w.ref()).checkout_off_ref).toBeNull();
  });

  it("Fehler: wachsender Abstand, eine Meldung ab dem dritten Versuch, nach zehn ist Schluss", async () => {
    const w = await world();
    await w.pending();
    const port = failing();
    expect(await w.run(port)).toEqual({ ok: 0, failed: 1 });
    expect(await w.run(port)).toEqual({ ok: 0, failed: 0 }); // noch nicht wieder fällig
    for (let n = 2; n <= 10; n++) {
      expect(await w.inbox()).toHaveLength(n > 3 ? 1 : 0);
      await w.due();
      expect(await w.run(port)).toEqual({ ok: 0, failed: 1 });
    }
    expect(port.deactivateCheckout).toHaveBeenCalledTimes(10);
    expect((await w.ref()).checkout_off_ref).toBeNull();
    expect(await w.attempts()).toBe(0);
    expect(await w.inbox()).toHaveLength(1);
  });
});
