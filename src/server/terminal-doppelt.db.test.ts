/** Kartenzahlung am Terminal: zweiter Start (Doppelklick, Verbindungsabbruch, zweites Gerät) belastet die Karte nicht doppelt. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { IntegrationHttpError } from "@/integrations/errors";
import type { PaymentPort, PaymentTransaction } from "@/integrations/types";
import { SumupAdapter } from "@/integrations/sumup/sumup";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

describe.skipIf(!TEST_DB)("Terminal-Zahlung nicht doppelt (DB)", () => {
  const f = fixtures(TEST_DB!);
  let cards: typeof import("./card-payments");
  let wh: typeof import("./webhooks");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    delete process.env.TSE_PROVIDER;
    cards = await import("./card-payments");
    wh = await import("./webhooks");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const world = async (cents = 4000) => {
    const org = await f.org();
    const user = await f.user(org);
    const inv = await f.invoice(org, await f.patient(org), cents);
    const auth = { organization: { id: org, name: "T" }, user: { id: user, name: "Test" }, can: () => true } as never;
    const starts: number[] = [];
    let status: PaymentTransaction["status"] | Error = "pending";
    let fail: Error | null = null;
    /** läuft, während der Server bei SumUp nachfragt */
    let meanwhile: (() => Promise<unknown>) | null = null;
    const port = {
      provider: "sumup",
      isMock: false,
      startTerminalPayment: async (i: { amountCents: number }) => {
        starts.push(i.amountCents);
        if (fail) throw fail;
        return { clientTransactionId: `ct-${inv}-${starts.length}` };
      },
      getTransaction: async (id: string) => {
        const run = meanwhile;
        meanwhile = null;
        await run?.();
        if (status instanceof Error) throw status;
        return { id: `tx-${id}`, status, amountCents: starts[0] ?? cents, currency: "EUR", reference: null, paidAt: new Date().toISOString() };
      },
    } as unknown as PaymentPort;
    // Reader-ID kommt aus der Verbindung; ohne Verbindung liefert die Registry den Testmodus
    await f.asOrg(org, (c) => c.query("insert into integration_connections (organization_id, provider, status, config) values ($1,'sumup','connected',$2)", [org, JSON.stringify({ readerId: "rdr" })]));
    const row = () => f.asOrg(org, async (c) => (await c.query("select status, paid_cents, checkout_ref, terminal_refs from invoices where id = $1", [inv])).rows[0]);
    const payments = () => f.asOrg(org, async (c) => (await c.query("select amount_cents from payments where invoice_id = $1", [inv])).rowCount);
    const webhook = (n: number) =>
      wh.processSumupEvent(org, { provider: "sumup", externalId: `w${n}`, type: "solo.transaction.updated", objectId: `ct-${inv}-${n}`, status: "paid", needsFetch: true, raw: {} }, { port });
    const q = (sql: string) => f.asOrg(org, async (c) => (await c.query(sql, [inv])).rows);
    return { org, auth, inv, starts, row, payments, webhook, q, during: (fn: () => Promise<unknown>) => (meanwhile = fn), set: (s: typeof status) => (status = s), failWith: (e: Error | null) => (fail = e), start: (confirmRef?: string) => cards.startTerminalPayment(auth, inv, { port, confirmRef }) };
  };

  it("läuft die erste noch, wird nachgefragt; erst die Bestätigung genau dieses Starts startet neu", async () => {
    const w = await world();
    expect(await w.start()).toMatchObject({ status: "started" });
    const ask = await w.start();
    expect(ask).toMatchObject({ status: "confirm", ref: `ct-${w.inv}-1` });
    expect(await w.start("anderer-start")).toMatchObject({ status: "confirm" });
    expect(w.starts).toEqual([4000]);
    expect(await w.start(`ct-${w.inv}-1`)).toMatchObject({ status: "started" });
    // Bestätigung ist verbraucht: der neue Start fragt wieder nach
    expect(await w.start(`ct-${w.inv}-1`)).toMatchObject({ status: "confirm" });
    expect(w.starts).toHaveLength(2);
  });

  it("schon bezahlt, Meldung von SumUp fehlt noch: wird gebucht statt neu gestartet", async () => {
    const w = await world();
    await w.start();
    w.set("paid");
    expect(await w.start()).toMatchObject({ status: "booked" });
    expect(w.starts).toHaveLength(1);
    expect(await w.row()).toMatchObject({ status: "paid", paid_cents: 4000 });
    expect(await w.payments()).toBe(1);
    await expect(w.start()).rejects.toThrow(/nicht offen/);
  });

  it("fehlgeschlagen oder abgebrochen: neuer Start ohne Rückfrage", async () => {
    const w = await world();
    await w.start();
    for (const s of ["failed", "cancelled"] as const) {
      w.set(s);
      expect(await w.start()).toMatchObject({ status: "started" });
    }
    expect(w.starts).toHaveLength(3);
  });

  it("SumUp nicht erreichbar: Rückfrage", async () => {
    const w = await world();
    await w.start();
    w.set(new TypeError("fetch failed"));
    expect(await w.start()).toMatchObject({ status: "confirm" });
    expect(w.starts).toHaveLength(1);
  });

  it("gleichzeitig: nur ein Start erreicht das Terminal", async () => {
    const w = await world();
    const results = await Promise.allSettled([w.start(), w.start(), w.start()]);
    expect(w.starts).toHaveLength(1);
    expect(results.filter((r) => r.status === "fulfilled" && r.value.status === "started")).toHaveLength(1);
  });

  it("Serverfehler bei SumUp: Ausgang unklar, beim nächsten Mal Rückfrage; Ablehnung: sofort neu möglich", async () => {
    const w = await world();
    w.failWith(new IntegrationHttpError("sumup", 422, "busy", "POST", "/x"));
    await expect(w.start()).rejects.toThrow(/konnte nicht gestartet/);
    expect(await w.row()).toMatchObject({ checkout_ref: null, terminal_refs: [] });
    w.failWith(new IntegrationHttpError("sumup", 504, "", "POST", "/x"));
    await expect(w.start()).rejects.toThrow(/am Terminal nachsehen/);
    w.failWith(null);
    w.set(new IntegrationHttpError("sumup", 404, "", "GET", "/x"));
    expect(await w.start()).toMatchObject({ status: "confirm" });
    expect(w.starts).toHaveLength(2);
  });

  it("Meldung von SumUp kommt während der Nachfrage: gebucht, kein neuer Start", async () => {
    const w = await world();
    await w.start();
    w.set("paid");
    w.during(() => w.webhook(1));
    expect(await w.start()).toMatchObject({ status: "booked" });
    expect(w.starts).toHaveLength(1);
    expect(await w.payments()).toBe(1);
  });

  it("bezahlt, zwei Geräte drücken gleichzeitig: kein neuer Start, eine Zahlung", async () => {
    for (let i = 0; i < 5; i++) {
      const w = await world();
      await w.start();
      w.set("paid");
      const both = await Promise.all([w.start(), w.start()]);
      expect(both.map((r) => r.status)).toEqual(["booked", "booked"]);
      expect(w.starts).toHaveLength(1);
      expect(await w.payments()).toBe(1);
    }
  });

  it("Barzahlung während der Nachfrage: der alte Betrag geht nicht ans Terminal", async () => {
    const w = await world();
    await w.start();
    w.set("failed");
    w.during(() => w.q("update invoices set paid_cents = 1500, status = 'partially_paid' where id = $1"));
    expect(await w.start()).toMatchObject({ status: "booked" });
    expect(w.starts).toHaveLength(1);
    expect(await w.start()).toMatchObject({ status: "started", amountCents: 2500 });
  });

  it("bezahlt, aber ein Teil wurde inzwischen bar kassiert: kein Neustart, auch nicht mit Bestätigung", async () => {
    const w = await world();
    await w.start();
    await w.q("update invoices set paid_cents = 1500, status = 'partially_paid' where id = $1");
    w.set("paid");
    await expect(w.start()).rejects.toThrow(/nicht noch einmal kassieren/);
    await expect(w.start(`ct-${w.inv}-1`)).rejects.toThrow(/nicht noch einmal kassieren/);
    expect(w.starts).toHaveLength(1);
    // Zahlung bei SumUp erstattet: der Rest kann wieder per Karte bezahlt werden
    w.set("refunded");
    expect(await w.start()).toMatchObject({ status: "confirm" });
    expect(await w.start(`ct-${w.inv}-1`)).toMatchObject({ status: "started", amountCents: 2500 });
  });

  it("Zahlungslink verdrängt den Start nicht, und der Start den Link nicht", async () => {
    const w = await world();
    await w.start();
    await w.q("update invoices set checkout_ref = 'checkout:abc' where id = $1");
    expect(await w.start()).toMatchObject({ status: "confirm" });
    expect(await w.start(`ct-${w.inv}-1`)).toMatchObject({ status: "started" });
    expect((await w.row()).checkout_ref).toBe("checkout:abc");
  });

  it("nach bestätigtem Neustart zahlt doch die erste Karte: wird der Rechnung zugeordnet", async () => {
    const w = await world();
    await w.start();
    await w.start(`ct-${w.inv}-1`);
    w.set("paid");
    expect(await w.webhook(1)).toBe("gebucht");
    expect(await w.webhook(2)).toMatch(/^nicht zugeordnet/);
    const [m] = await w.q("select m.body, i.number from messages m join invoices i on i.id = $1 where m.organization_id = i.organization_id");
    expect(m.body).toContain(`Rechnung: ${m.number}`);
  });

  it("Start von vor der Umstellung (nur checkout_ref) wird erkannt; abgeschlossene Teilzahlung blockiert den Rest nicht", async () => {
    const w = await world();
    await w.q("update invoices set checkout_ref = 'reader:alt' where id = $1");
    expect(await w.start()).toMatchObject({ status: "confirm", ref: "alt" });
    // der bestätigte Neustart verdrängt die alte Kennung nicht
    expect(await w.start("alt")).toMatchObject({ status: "started" });
    expect((await w.row()).terminal_refs).toEqual(["alt", `ct-${w.inv}-1`]);
    const t = await world(4000);
    await t.start();
    await t.q("update invoices set paid_cents = 1500, status = 'partially_paid' where id = $1");
    t.set("failed");
    expect(await t.start()).toMatchObject({ status: "started", amountCents: 2500 });
  });

  it("Adapter schickt den Betrag nach 502–504 nicht von selbst noch einmal", async () => {
    for (const [status, calls] of [[502, 1], [503, 1], [504, 1], [429, 4]] as const) {
      let n = 0;
      const a = new SumupAdapter({ accessToken: "x", merchantCode: "M", sleep: async () => {}, fetch: (async () => (n++, new Response("", { status }))) as never });
      await expect(a.startTerminalPayment({ readerId: "r", amountCents: 100, description: "d" } as never)).rejects.toThrow(`HTTP ${status}`);
      expect(n, String(status)).toBe(calls);
    }
  });
});
