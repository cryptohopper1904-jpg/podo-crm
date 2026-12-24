/** Tagesabschluss: ältester offener Tag zuerst, auch über den Jahreswechsel (echte DB, erfundene Daten). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { openBusinessDays } from "@/lib/kasse/model";
import { fixtures, onDay, TEST_DB } from "./__tests__/db-fixtures";

it("offene Tage: ältester zuerst; nach dem Abschluss desselben Tages frühestens der Folgetag", () => {
  const at = (s: string) => new Date(s);
  const days = [at("2026-01-02T09:00:00Z"), at("2025-12-31T22:30:00Z"), at("2025-12-31T23:30:00Z"), at("2025-12-30T10:00:00Z")];
  expect(openBusinessDays(days, null, "2026-01-02")).toEqual(["2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"]);
  // 30.12. ist schon abgeschlossen: eine spätere Zahlung dieses Tages gehört zum 31.12.
  expect(openBusinessDays(days, "2025-12-30", "2026-01-02")[0]).toBe("2025-12-31");
  expect(openBusinessDays([at("2026-01-02T18:00:00Z")], "2026-01-02", "2026-01-02")).toEqual([]);
});

describe.skipIf(!TEST_DB)("Tagesabschluss über den Jahreswechsel (DB)", () => {
  const f = fixtures(TEST_DB!);
  let kasse: typeof import("./kasse");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    kasse = await import("./kasse");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  it("schlägt nacheinander die Tage des alten Jahres vor, jeder Tag bekommt sein eigenes Soll", async () => {
    const org = await f.org();
    const user = await f.user(org);
    const auth = { organization: { id: org, name: "T" }, user: { id: user, name: "Test" }, can: () => true } as never;
    const invoice = await f.invoice(org, await f.patient(org));
    for (const [cents, at] of [[1000, "2025-12-30 10:00+01"], [2000, "2025-12-31 23:30+01"], [4000, "2026-01-02 09:00+01"]] as const)
      await f.asOrg(org, (c) => c.query("insert into payments (organization_id, invoice_id, method, amount_cents, paid_at, created_by) values ($1,$2,'cash',$3,$4,$5)", [org, invoice, cents, at, user]));
    const seen: unknown[] = [];
    await onDay("2026-01-02", async () => {
      for (let i = 0; i < 3; i++) {
        const o = await kasse.kasseOverview(auth);
        const e = await kasse.expectedCash(auth, o.suggested.day);
        expect({ cents: o.suggested.cents, entries: o.suggested.entries }).toEqual({ cents: e.expectedWithoutOpeningCents, entries: e.entries });
        const total = o.openingCents + o.suggested.cents;
        const z = await kasse.closeDay(auth, { businessDate: o.suggested.day, denominations: { "1000": total / 1000 }, openingCents: 0 } as never);
        seen.push([o.suggested.day, o.openDays.length, z.cashPaymentsCents]);
      }
      expect((await kasse.kasseOverview(auth)).openDays).toEqual([]);
    });
    expect(seen).toEqual([["2025-12-30", 3, 1000], ["2025-12-31", 2, 2000], ["2026-01-02", 1, 4000]]);
  });
});
