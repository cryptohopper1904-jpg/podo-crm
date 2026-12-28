/** Zahlungslink nach Storno abschalten: vorgemerkt im Storno, Nachholen nach Fehler oder Absturz, Meldung, Ende. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { IntegrationHttpError } from "@/integrations/errors";
import type { PaymentPort, PaymentTransaction } from "@/integrations/types";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

describe.skipIf(!TEST_DB)("Zahlungslink nach Storno (DB)", () => {
  const f = fixtures(TEST_DB!);
  let off: typeof import("./checkout-off");
  let invoices: typeof import("./invoices");
  let cards: typeof import("./card-payments");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    off = await import("./checkout-off");
    invoices = await import("./invoices");
    cards = await import("./card-payments");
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
      mail: (key: string) => one("select body from messages where thread_key = $1", [key]),
      link: (port: unknown) => cards.createPaymentLink(auth, inv, { port: port as PaymentPort }),
      current: async () => (await one("select checkout_ref, checkout_off_refs from invoices where id = $1"))[0],
      pay: (amountCents: number) => invoices.addPayments(auth, inv, [{ method: "transfer", amountCents }] as never),
      cancel: () => invoices.cancelInvoice(auth, inv, "Test"),
      ref: async () => (await one("select checkout_off_refs, status from invoices where id = $1"))[0],
      pending: () => f.asOrg(org, (c) => c.query("update invoices set status = 'cancelled', checkout_ref = null, checkout_off_refs = array[$2] where id = $1", [inv, ref])),
      inbox: () => one("select subject from messages where thread_key = $1", [`sumup-link:${ref}`]),
      attempts: async () => (await one("select attempts from archive_catchup_attempts where target_kind = 'sumup_checkout' and target_id = $1"))[0]?.attempts ?? 0,
      due: () => f.asOrg(org, (c) => c.query("update archive_catchup_attempts set last_attempt_at = now() - interval '3 days' where target_id = $1", [inv])),
      run: (port: Port) => off.switchOffPendingCheckouts({ organizationIds: [org], port }),
    };
  };
  type Port = { deactivateCheckout: (id: string) => Promise<void>; getTransaction: (id: string) => Promise<PaymentTransaction> };
  let state: PaymentTransaction["status"] = "cancelled";
  let reference: string | null = null;
  const getTransaction = async (id: string): Promise<PaymentTransaction> => ({ id: `tx-${id}-${reference}`, status: state, amountCents: 6500, currency: "EUR", reference, paidAt: new Date().toISOString() });
  const failing = (status = 500) => ({ getTransaction, deactivateCheckout: vi.fn(async () => { throw new IntegrationHttpError("sumup", status, "nein", "DELETE", "/x"); }) });
  const working = () => ({ getTransaction, deactivateCheckout: vi.fn(async () => undefined) });

  it("Storno merkt den Link vor und schaltet ihn gleich ab (Testmodus)", async () => {
    const w = await world();
    await w.cancel();
    expect(await w.ref()).toEqual({ checkout_off_refs: [], status: "cancelled" });
  });

  it("Storno gelingt auch, wenn SumUp nicht antwortet – der Link bleibt vorgemerkt", async () => {
    const w = await world();
    const integrations = await import("./integrations");
    const spy = vi.spyOn(integrations, "adapterFor").mockRejectedValue(new Error("Netz weg"));
    await w.cancel();
    spy.mockRestore();
    expect(await w.ref()).toEqual({ checkout_off_refs: ["checkout:co-1"], status: "cancelled" });
    expect(await w.attempts()).toBe(1);
  });

  it("Terminal-Start wird nicht vorgemerkt", async () => {
    const w = await world("reader:ct-1");
    await w.cancel();
    expect((await w.ref()).checkout_off_refs).toEqual([]);
  });

  it("Absturz nach dem Storno: Cron schaltet genau diesen Link ab, danach nichts mehr", async () => {
    const w = await world();
    await w.pending();
    const port = working();
    expect(await w.run(port)).toEqual({ ok: 1, failed: 0 });
    expect(await w.run(port)).toEqual({ ok: 0, failed: 0 });
    expect(port.deactivateCheckout.mock.calls).toEqual([["co-1"]]);
  });

  it.each([404, 409])("SumUp kennt den Link nicht mehr bzw. er ist abgeschlossen (%i): erledigt", async (status) => {
    const w = await world();
    await w.pending();
    expect(await w.run(failing(status))).toEqual({ ok: 1, failed: 0 });
    expect((await w.ref()).checkout_off_refs).toEqual([]);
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
    expect((await w.ref()).checkout_off_refs).toEqual([]);
    expect(await w.attempts()).toBe(0);
    expect(await w.inbox()).toHaveLength(1);
    expect(await w.mail("sumup-link-ende:checkout:co-1")).toHaveLength(1);
  });

  it("409, weil schon bezahlt: wird nachgesehen und im Posteingang gemeldet statt als abgeschaltet abgehakt", async () => {
    const w = await world();
    await w.pending();
    state = "paid";
    reference = w.inv;
    expect(await w.run(failing(409))).toEqual({ ok: 1, failed: 0 });
    expect(await w.mail(`payment:sumup:tx-co-1-${w.inv}`)).toEqual([{ body: expect.stringMatching(/65,00.*[\s\S]*Rechnung storniert/) }]);
    // SumUp nennt ihn noch offen → später noch einmal
    const v = await world();
    await v.pending();
    state = "pending";
    expect(await v.run(failing(409))).toEqual({ ok: 0, failed: 1 });
    state = "cancelled";
    expect((await v.ref()).checkout_off_refs).toEqual(["checkout:co-1"]);
  });

  it("409 bei abgelaufenem Link: erledigt, keine Fehlversuche (echter Adapter)", async () => {
    const w = await world();
    await w.pending();
    const { SumupAdapter } = await import("@/integrations/sumup/sumup");
    const fetch = async (_url: string, init?: RequestInit) =>
      init?.method === "DELETE" ? new Response("{}", { status: 409 }) : Response.json({ id: "co-1", status: "EXPIRED", amount: 65, currency: "EUR", checkout_reference: w.inv });
    expect(await w.run(new SumupAdapter({ accessToken: "t", merchantCode: "M", fetch }))).toEqual({ ok: 1, failed: 0 });
    expect(await w.attempts()).toBe(0);
  });

  it("404: Hinweis auf ein gewechseltes SumUp-Konto", async () => {
    const w = await world();
    await w.pending();
    await w.run(failing(404));
    expect(await w.mail("sumup-link-fehlt:checkout:co-1")).toEqual([{ body: expect.stringMatching(/Konto gewechselt/) }]);
  });

  it("Storno und Cron gleichzeitig: schaltet der andere Lauf inzwischen ab, bleibt kein Fehlversuch stehen", async () => {
    const w = await world();
    await w.pending();
    const slow = { getTransaction, deactivateCheckout: async () => { await w.run(working()); throw new IntegrationHttpError("sumup", 500, "nein", "DELETE", "/x"); } };
    expect(await w.run(slow)).toEqual({ ok: 1, failed: 0 });
    expect(await w.attempts()).toBe(0);
    expect((await w.ref()).checkout_off_refs).toEqual([]);
    // dasselbe mit 404: schon erledigt, also keine Rückfrage nach einem gewechselten Konto
    const v = await world();
    await v.pending();
    await v.run({ getTransaction, deactivateCheckout: async () => { await v.run(working()); throw new IntegrationHttpError("sumup", 404, "weg", "DELETE", "/x"); } });
    expect(await v.mail("sumup-link-fehlt:checkout:co-1")).toEqual([]);
  });

  it("neuer Link zu alten Fehlversuchen: Zählung beginnt neu", async () => {
    const w = await world();
    await w.pending();
    for (let i = 0; i < 9; i++) { await w.run(failing()); await w.due(); }
    expect(await w.attempts()).toBe(9);
    await off.switchOffCheckout(w.org, w.inv, { port: failing() });
    expect(await w.attempts()).toBe(1);
    expect((await w.ref()).checkout_off_refs).toEqual(["checkout:co-1"]);
  });

  describe("neuer Zahlungslink", () => {
    const linkPort = (during?: () => Promise<unknown>) => {
      let n = 0;
      return { ...working(), provider: "sumup", isMock: true, createCheckout: async () => { await during?.(); return { checkoutId: `neu-${++n}`, url: `https://pay.example.invalid/checkout/${n}`, status: "pending" }; } };
    };
    it("ersetzt den alten und schaltet ihn ab; der Storno danach schaltet den neuen ab", async () => {
      const w = await world();
      const port = linkPort();
      await w.link(port);
      expect(port.deactivateCheckout.mock.calls).toEqual([["co-1"]]);
      expect(await w.current()).toEqual({ checkout_ref: "checkout:neu-1", checkout_off_refs: [] });
      const broken = { ...linkPort(), ...failing() };
      await w.link(broken); // der alte bleibt vorgemerkt, der neue Link gilt trotzdem
      expect((await w.current()).checkout_off_refs).toEqual(["checkout:neu-1"]);
      await w.cancel();
      expect((await w.current()).checkout_ref).toBeNull();
    });
    it("Storno, während SumUp den Link erzeugt: Fehler, der neue Link wird abgeschaltet und nicht gespeichert", async () => {
      const w = await world(null);
      const port = linkPort(() => w.cancel());
      await expect(w.link(port)).rejects.toThrow(/gerade geändert/);
      expect(port.deactivateCheckout.mock.calls).toEqual([["neu-1"]]);
      expect(await w.current()).toEqual({ checkout_ref: null, checkout_off_refs: [] });
    });
    describe("alter Link schon bezahlt, Meldung von SumUp fehlt noch", () => {
      const livePort = (amountCents: number) => {
        const port = { ...linkPort(), isMock: false, createCheckout: vi.fn(async () => ({ checkoutId: "neu", url: "https://pay.sumup.com/neu", status: "pending" })) };
        return { ...port, getTransaction: async (id: string): Promise<PaymentTransaction> => ({ id: `tx-${id}-${reference}`, status: "paid", amountCents, currency: "EUR", reference, paidAt: new Date().toISOString() }) };
      };
      it("passender Betrag: gebucht statt neuem Link", async () => {
        const w = await world();
        reference = w.inv;
        const port = livePort(6500);
        await expect(w.link(port)).rejects.toThrow(/jetzt gebucht/);
        expect(port.createCheckout).not.toHaveBeenCalled();
        expect((await w.ref()).status).toBe("paid");
      });
      it("falscher Betrag: Meldung, kein neuer Link; nach der Klärung geht es weiter", async () => {
        const w = await world();
        reference = w.inv;
        const port = livePort(9900);
        await expect(w.link(port)).rejects.toThrow(/Posteingang/);
        expect(port.createCheckout).not.toHaveBeenCalled();
        expect(await w.mail(`payment:sumup:tx-co-1-${w.inv}`)).toHaveLength(1);
        await w.link(port);
        expect((await w.current()).checkout_ref).toBe("checkout:neu");
      });
      it("Zahlung fällt erst beim Abschalten auf (409): neuer Link wird ebenfalls abgeschaltet", async () => {
        const w = await world();
        reference = w.inv;
        const port = livePort(6500);
        let asked = 0;
        const paid = port.getTransaction;
        const off409 = vi.fn(async (id: string) => { if (id === "co-1") throw new IntegrationHttpError("sumup", 409, "schon bezahlt", "DELETE", "/x"); });
        await expect(w.link({ ...port, deactivateCheckout: off409, getTransaction: async (id: string) => ({ ...(await paid(id)), status: asked++ ? "paid" : "pending" }) })).rejects.toThrow(/gerade geändert/);
        expect(off409.mock.calls.flat()).toContain("neu");
        expect((await w.ref()).status).toBe("paid");
        expect(await w.current()).toEqual({ checkout_ref: null, checkout_off_refs: [] });
      });
    });
  });

  it("Überweisung erfasst (Teilbetrag): Link mit dem alten Betrag verschwindet und wird abgeschaltet", async () => {
    const w = await world();
    await w.pay(2500);
    expect(await w.current()).toEqual({ checkout_ref: null, checkout_off_refs: [] });
    expect((await w.ref()).status).toBe("partially_paid");
  });
});
