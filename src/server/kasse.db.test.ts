/** Kasse (Z-Bon): lückenlose Nummern auch parallel, Hash-Kette, Sperre abgeschlossener Tage, DSFinV-K (erfundene Daten). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import JSZip from "jszip";
import { berlinDateIso } from "@/lib/format";
import { addDaysIso } from "@/lib/invoice-math";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Kasse (DB)", () => {
  const f = fixtures(TEST_DB!);
  let kasse: typeof import("./kasse");

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    delete process.env.TSE_PROVIDER;
    kasse = await import("./kasse");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const setup = async () => {
    const org = await f.org();
    const user = await f.user(org);
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: user, name: "Anna Test" }, can: () => true } as never;
    const patient = await f.patient(org);
    const invoice = await f.invoice(org, patient, 100_000);
    /** createdBy null = Provider/Webhook (darf verspätet in einen abgeschlossenen Zeitraum fallen) */
    const payment = (method: string, cents: number, paidAt: string, createdBy: string | null = user) =>
      f.asOrg(org, async (c) => (await c.query("insert into payments (organization_id, invoice_id, method, amount_cents, paid_at, created_by) values ($1,$2,$3,$4,$5,$6) returning id", [org, invoice, method, cents, paidAt, createdBy])).rows[0].id as string);
    const closings = () => f.asOrg(org, async (c) => (await c.query("select * from cash_closings where organization_id = $1 order by number", [org])).rows);
    return { org, user, auth, invoice, payment, closings };
  };
  const den = (cents: number) => ({ "1": cents });

  it("Z-Nummern bleiben unter Parallelität lückenlos, Hash-Kette ist gültig", async () => {
    const { auth, payment, org } = await setup();
    const days = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06"];
    for (const d of days) await payment("cash", 1000, `${d} 10:00+02`);
    const results = await Promise.allSettled(days.map((d) => kasse.closeDay(auth, { businessDate: d, denominations: den(0), openingCents: 0, differenceReason: "Test" })));
    const ok = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof kasse.closeDay>>> => r.status === "fulfilled").map((r) => r.value);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(ok.map((r) => r.number).sort((a, b) => a - b)).toEqual(ok.map((_, i) => i + 1));
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(kasse.KasseError);

    // derselbe Tag parallel: genau ein Abschluss
    const same = await Promise.allSettled([1, 2, 3].map(() => kasse.closeDay(auth, { businessDate: "2026-10-20", denominations: den(0), differenceReason: "Test" })));
    expect(same.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    const { cashClosings } = await import("@/db/schema");
    const { withOrg } = await import("@/db");
    const { asc, eq } = await import("drizzle-orm");
    const rows = await withOrg(org, (tx) => tx.select().from(cashClosings).where(eq(cashClosings.organizationId, org)).orderBy(asc(cashClosings.number)));
    expect(rows.map((r) => r.number)).toEqual(rows.map((_, i) => i + 1));
    expect(kasse.verifyClosingRows(rows)).toBe(-1);
    // Belegnummern lückenlos über alle Abschlüsse
    for (let i = 1; i < rows.length; i++) expect(rows[i].firstBonNr).toBe(rows[i - 1].lastBonNr + 1);
    // Manipulation (im Speicher) wird erkannt
    const tampered = rows.map((r, i) => (i === 0 ? { ...r, countedCashCents: r.countedCashCents + 1 } : r));
    expect(kasse.verifyClosingRows(tampered)).toBe(0);
    // alle Zahlungen sind genau einem Abschluss zugeordnet
    const open = await f.asOrg(org, async (c) => (await c.query("select count(*)::int as n from payments where organization_id = $1 and cash_closing_id is null", [org])).rows[0].n);
    expect(open).toBe(0);
  });

  it("Soll je Buchungstag wie im Abschluss; Ablehnung ohne Begründung nennt Soll und Differenz", async () => {
    const { auth, payment, closings } = await setup();
    const today = berlinDateIso();
    const yesterday = addDaysIso(today, -1);
    await payment("cash", 2000, `${yesterday} 10:00+01`);
    await payment("card", 7000, `${yesterday} 11:00+01`);
    await payment("cash", 4500, new Date(Date.now() - 1000).toISOString());
    expect(await kasse.expectedCash(auth, yesterday)).toEqual({ businessDate: yesterday, openingCents: null, expectedWithoutOpeningCents: 2000, entries: 2 });
    expect(await kasse.expectedCash(auth, today)).toEqual({ businessDate: today, openingCents: null, expectedWithoutOpeningCents: 6500, entries: 3 });
    await expect(kasse.expectedCash(auth, "2999-01-01")).rejects.toThrow(/Zukunft/);
    await expect(kasse.expectedCash(auth, "gestern")).rejects.toThrow();
    const err = await kasse.closeDay(auth, { businessDate: yesterday, denominations: den(1500), openingCents: 100 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(kasse.KasseDifferenceError);
    expect((err as InstanceType<typeof kasse.KasseDifferenceError>).expected).toEqual({ businessDate: yesterday, openingCents: null, expectedWithoutOpeningCents: 2000, entries: 2 });
    expect((err as Error).message).toMatch(/21,00.*-6,00.*Begründung/);
    expect(await closings()).toHaveLength(0);
    // angezeigtes Soll weicht ab (Betrag oder Buchungstag) → abgelehnt, auch mit Begründung und auch ohne Differenz
    const base = { businessDate: yesterday, denominations: den(2000), openingCents: 0, differenceReason: "Test" };
    for (const shown of [{ day: yesterday, cents: 1900, entries: 2 }, { day: today, cents: 2000, entries: 2 }]) {
      const e2 = await kasse.closeDay(auth, { ...base, shown }).catch((e: unknown) => e);
      expect(e2, JSON.stringify(shown)).toBeInstanceOf(kasse.KasseDifferenceError);
      expect((e2 as Error).message).toMatch(/Soll.*geändert.*20,00/);
      expect((e2 as InstanceType<typeof kasse.KasseDifferenceError>).expected.expectedWithoutOpeningCents).toBe(2000);
    }
    expect(await closings()).toHaveLength(0);
    await kasse.closeDay(auth, { businessDate: yesterday, denominations: den(2000), openingCents: 0, shown: { day: yesterday, cents: 2000, entries: 2 } });
    expect(await kasse.expectedCash(auth, today)).toEqual({ businessDate: today, openingCents: 2000, expectedWithoutOpeningCents: 4500, entries: 1 });
    await expect(kasse.expectedCash(auth, yesterday)).rejects.toThrow(/bereits abgeschlossen/);
  });

  it("neue Kartenzahlung zwischen Anzeige und Abschluss: Soll gleich, trotzdem abgelehnt – mit aktueller Anzahl klappt es", async () => {
    const { auth, payment, closings } = await setup();
    const today = berlinDateIso();
    await payment("cash", 2000, new Date(Date.now() - 2000).toISOString());
    const seen = await kasse.expectedCash(auth, today);
    await payment("card", 7000, new Date(Date.now() - 1000).toISOString());
    const close = (e: typeof seen) => kasse.closeDay(auth, { businessDate: today, denominations: den(2000), openingCents: 0, shown: { day: today, cents: e.expectedWithoutOpeningCents, entries: e.entries } });
    const err = (await close(seen).catch((e: unknown) => e)) as InstanceType<typeof kasse.KasseDifferenceError>;
    expect(err).toBeInstanceOf(kasse.KasseDifferenceError);
    expect(err.message).toMatch(/2 statt 1.*neu bestätigen/);
    expect(err.expected).toMatchObject({ expectedWithoutOpeningCents: 2000, entries: 2 });
    expect(await closings()).toHaveLength(0);
    expect(await close(err.expected)).toMatchObject({ paymentCount: 2, differenceCents: 0 });
  });

  it("DB erzwingt Nummernfolge, Hash-Kette und Unveränderbarkeit der Abschlüsse", async () => {
    const { auth, org, closings } = await setup();
    const z1 = await kasse.closeDay(auth, { businessDate: "2026-09-01", denominations: den(2500), openingCents: 2500 });
    expect(z1.number).toBe(1);
    expect(z1.differenceCents).toBe(0);
    const [row] = await closings();
    const insert = (number: number, prevHash: string | null, date: string) =>
      f.asOrg(org, (c) =>
        c.query(
          `insert into cash_closings (organization_id, number, business_date, closed_at, opening_cents, cash_payments_cents, movements_cents, expected_cash_cents,
             counted_cash_cents, difference_cents, denominations, totals, payment_count, movement_count, first_bon_nr, last_bon_nr, items_digest, tse, prev_hash, hash)
           values ($1,$2,$3,now(),0,0,0,0,0,0,'{}','{}',0,0,1,0,'x','{"mode":"none"}',$4,'h')`,
          [org, number, date, prevHash],
        ),
      );
    await expect(insert(3, row.hash, "2026-09-02")).rejects.toThrow(/lückenlos/);
    await expect(insert(2, "falsch", "2026-09-02")).rejects.toThrow(/Hash-Kette/);
    await expect(insert(2, row.hash, "2026-08-31")).rejects.toThrow(/Buchungstag/);
    await expect(f.asOrg(org, (c) => c.query("update cash_closings set counted_cash_cents = 0 where organization_id = $1", [org]))).rejects.toThrow(/unveränderbar/);
    await expect(f.asOrg(org, (c) => c.query("delete from cash_closings where organization_id = $1", [org]))).rejects.toThrow(/unveränderbar/);
    // Differenz ohne Begründung wird abgelehnt
    await expect(kasse.closeDay(auth, { businessDate: "2026-09-02", denominations: den(100) })).rejects.toThrow(/Begründung/);
    // Zukunft nicht erlaubt
    await expect(kasse.closeDay(auth, { businessDate: "2999-01-01", denominations: den(0) })).rejects.toThrow(/Zukunft/);
  });

  it("Zahlungen eines abgeschlossenen Tages sind gesperrt; Nachzügler gehen in den nächsten Abschluss", async () => {
    const { auth, org, payment } = await setup();
    const p1 = await payment("cash", 6500, "2026-08-10 09:00+02");
    const pOpen = await payment("card", 2000, "2026-08-12 09:00+02");
    const z = await kasse.closeDay(auth, { businessDate: "2026-08-10", denominations: den(16500), openingCents: 10000 });
    expect(z.cashPaymentsCents).toBe(6500);
    expect(z.paymentCount).toBe(1);
    const q = (sqlText: string, params: unknown[]) => f.asOrg(org, (c) => c.query(sqlText, params));

    await expect(q("update payments set amount_cents = 1 where id = $1", [p1])).rejects.toThrow(/unveränderbar/);
    await expect(q("update payments set cash_closing_id = null where id = $1", [p1])).rejects.toThrow(/unveränderbar/);
    await expect(q("delete from payments where id = $1", [p1])).rejects.toThrow(/gelöscht/);
    // nicht abgeschlossener Tag: änderbar, aber nicht in einen abgeschlossenen Tag verschiebbar
    await q("update payments set external_ref = 'x' where id = $1", [pOpen]);
    await expect(q("update payments set paid_at = '2026-08-10 12:00+02' where id = $1", [pOpen])).rejects.toThrow(/unveränderbar/);
    // neue Zahlung mit Abschluss-Zuordnung ist verboten
    await expect(q("insert into payments (organization_id, invoice_id, method, amount_cents, cash_closing_id) select organization_id, invoice_id, 'cash', 1, $2 from payments where id = $1", [p1, z.id])).rejects.toThrow(/keinem Kassenabschluss/);

    // Regression (Review Phase 5): Benutzer:in darf keine Zahlung rückwirkend in den abgeschlossenen Zeitraum datieren …
    await expect(payment("cash", 100, "2026-08-10 17:00+02")).rejects.toThrow(/rückwirkend/);
    await expect(payment("cash", 100, "2026-08-09 12:00+02")).rejects.toThrow(/rückwirkend/);
    // … und keine offene Zahlung per UPDATE vor den Abschluss verschieben (nicht nur exakt auf den Abschlusstag)
    await expect(q("update payments set paid_at = '2026-08-01 12:00+02' where id = $1", [pOpen])).rejects.toThrow(/unveränderbar/);
    // Nachzügler (verspäteter Webhook, ohne Benutzer) am abgeschlossenen Tag: anlegen ok, aber sofort gesperrt
    const late = await payment("card", 3000, "2026-08-10 17:59+02", null);
    await expect(q("update payments set amount_cents = 1 where id = $1", [late])).rejects.toThrow(/unveränderbar/);
    await expect(q("delete from payments where id = $1", [late])).rejects.toThrow(/gelöscht/);

    // Serverseitige Prüfung
    const { withOrg } = await import("@/db");
    await expect(withOrg(org, (tx) => kasse.assertPaymentsEditable(tx, org, [late]))).rejects.toThrow(/abgeschlossenen Kassentags/);
    await withOrg(org, (tx) => kasse.assertPaymentsEditable(tx, org, [pOpen]));

    // Kassenbuch
    const mv = await kasse.addCashMovement(auth, { kind: "payout", amountCents: 480, reason: "Porto" });
    expect(mv.amountCents).toBe(-480);
    await expect(q("update cash_movements set reason = 'x' where id = $1", [mv.id])).rejects.toThrow(/unveränderbar/);
    await expect(q("delete from cash_movements where id = $1", [mv.id])).rejects.toThrow(/nicht gelöscht/);
    await expect(q("insert into cash_movements (organization_id, kind, amount_cents, reason) values ($1, 'payout', 100, 'falsches Vorzeichen')", [org])).rejects.toThrow();
    // Regression: Kassenbuch nicht rückdatiert / nicht in der Zukunft
    await expect(q("insert into cash_movements (organization_id, kind, amount_cents, reason, occurred_at) values ($1, 'payout', -100, 'alt', '2026-08-10 12:00+02')", [org])).rejects.toThrow(/rückwirkend/);
    await expect(q("insert into cash_movements (organization_id, kind, amount_cents, reason, occurred_at) values ($1, 'payout', -100, 'neu', now() + interval '1 day')", [org])).rejects.toThrow(/Zukunft/);
    // Regression: Formel-Injection im Freitext wird abgelehnt
    await expect(kasse.addCashMovement(auth, { kind: "payout", amountCents: 100, reason: "=HYPERLINK(1)" })).rejects.toThrow();

    // Kassenbuch-Eintrag entstand „jetzt“ → Abschluss für heute
    const { berlinDateIso } = await import("@/lib/format");
    const z2 = await kasse.closeDay(auth, { businessDate: berlinDateIso(), denominations: den(16020) });
    expect(z2.number).toBe(2);
    expect(z2.openingCents).toBe(16500);
    expect(z2.paymentCount).toBe(2); // pOpen + Nachzügler
    expect(z2.movementCount).toBe(1);
    expect(z2.expectedCashCents).toBe(16500 - 480);
    expect(z2.totals.byMethod).toEqual({ card: 5000 });
    await expect(q("update payments set external_ref = 'y' where id = $1", [pOpen])).rejects.toThrow(/unveränderbar/);

    // Audit-Eintrag in derselben Transaktion wie der Abschluss
    const au = (await f.asOrg(org, (c) => c.query("select count(*)::int n from audit_log where entity_id = $1 and action = 'kasse.close'", [z2.id]))).rows[0].n;
    expect(au).toBe(1);
    // Snapshot der Bons ist Teil des Abschlusses (Hash-Kette)
    expect(Array.isArray(z2.bons) && z2.bons.length).toBe(3);
    expect(z2.registration).toBe("none");
    // Ansicht: Kette + Zuordnung geprüft
    const view = await kasse.getClosing(auth, z2.id);
    expect(view!.organization).not.toHaveProperty("settings");
    expect(view!.chainOk).toBe(true);
    expect(view!.digestOk).toBe(true);
    const pdf = await kasse.zBonPdfForOrg(org, z2.id);
    expect(Buffer.from(pdf!.bytes).subarray(0, 5).toString()).toBe("%PDF-");

    // DSFinV-K: Summen passen zum Abschluss
    const exp = await kasse.buildDsfinvkExport(auth, "2026-08-01", berlinDateIso());
    expect(exp.closings).toBe(2);
    const zip = await JSZip.loadAsync(exp.bytes);
    const tx = (await zip.file("transactions.csv")!.async("string")).trim().split("\r\n");
    // Z1: Anfangsbestand + Bar; Z2: 2× Karte + Auszahlung + Differenz (0 → keine)
    expect(tx).toHaveLength(1 + 2 + 3);
    const cash = (await zip.file("cash_per_currency.csv")!.async("string")).trim().split("\r\n").slice(1).map((l) => l.split(";").pop());
    expect(cash).toEqual(["165,00", "-4,80"]);
  });

  it("Buchhaltung K1: übernommene Altzahlungen (Excel-Import) kommen nie in Kasse/Abschluss; Migration 0060 sperrt die Zuordnung", async () => {
    const { auth, org, user, payment } = await setup();
    const patient = await f.patient(org);
    // Altrechnung aus dem Excel-Rechnungsmanager (source ≠ crm) mit übernommener Barzahlung
    const imported = await f.asOrg(org, async (c) => {
      const id = (await c.query("insert into invoices (organization_id, patient_id, status, source) values ($1,$2,'draft','excel-import') returning id", [org, patient])).rows[0].id as string;
      await c.query("insert into invoice_lines (organization_id, invoice_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1,$2,'Altbestand',4000,4000,0,1)", [org, id]);
      await c.query("update invoices set status='paid', number=$2, issued_at='2026-08-03', total_cents=4000, net_cents=4000, paid_cents=4000 where id=$1", [id, `ALT-${Date.now()}`]);
      return id;
    });
    const importPay = await f.asOrg(org, async (c) =>
      (await c.query("insert into payments (organization_id, invoice_id, method, amount_cents, paid_at, external_ref, created_by) values ($1,$2,'cash',4000,'2026-08-03 12:00+02',$3,$4) returning id", [org, imported, `excel:ALT`, user])).rows[0].id as string,
    );
    const crmPay = await payment("cash", 1500, "2026-08-03 10:00+02");
    const ov = await kasse.kasseOverview(auth);
    expect(ov.calc.cashPaymentsCents).toBe(1500);
    const z = await kasse.closeDay(auth, { businessDate: "2026-08-03", denominations: den(1500), openingCents: 0 });
    const rows = await f.asOrg(org, async (c) => (await c.query("select id, cash_closing_id from payments where id = any($1)", [[importPay, crmPay]])).rows as { id: string; cash_closing_id: string | null }[]);
    expect(rows.find((r) => r.id === crmPay)?.cash_closing_id).toBeTruthy();
    expect(rows.find((r) => r.id === importPay)?.cash_closing_id).toBeNull();
    expect(z.number).toBe(1);
    // auch nach dem Abschluss nicht mehr „offen“ in der Kasse
    expect((await kasse.kasseOverview(auth)).calc.cashPaymentsCents).toBe(0);
    // DB-Trigger (0060): Zuordnung einer Import-Zahlung zu einem Abschluss wird abgelehnt
    const closingId = rows.find((r) => r.id === crmPay)!.cash_closing_id;
    await expect(f.asOrg(org, (c) => c.query("update payments set cash_closing_id = $2 where id = $1", [importPay, closingId]))).rejects.toThrow(/Übernommene Zahlungen \(Import\) kommen in keinen Kassenabschluss/);
    // Runde 4 R6: Rückdatierungs-Guard ebenfalls case-insensitive – „EXCEL:“ darf (wie „excel:“) in den abgeschlossenen
    // Zeitraum, eine gewöhnliche Zahlung mit Benutzer nicht
    const backdate = (ref: string | null) =>
      f.asOrg(org, (c) =>
        c.query("insert into payments (organization_id, invoice_id, method, amount_cents, paid_at, external_ref, created_by) values ($1,$2,'cash',100,'2026-08-03 09:00+02',$3,$4) returning id", [org, imported, ref, user]),
      );
    await expect(backdate("EXCEL:ALT2")).resolves.toBeTruthy();
    await expect(backdate("Excel:ALT3")).resolves.toBeTruthy();
    await expect(backdate(null)).rejects.toThrow(/nicht rückwirkend in einen abgeschlossenen Kassenzeitraum/);
  });

  it("Buchhaltung BA/CB1: Neueingang (bar) auf übernommene Altrechnung kommt in den Abschluss, excel:-Zahlung nicht (Herkunft der Zahlung)", async () => {
    const { auth, org, user } = await setup();
    const inv = await import("./invoices");
    const { berlinDateIso } = await import("@/lib/format");
    const patient = await f.patient(org);
    // Altrechnung aus dem Excel-Rechnungsmanager: 60 € gesamt, 40 € schon im alten System bezahlt (excel:…)
    const imported = await f.asOrg(org, async (c) => {
      const id = (await c.query("insert into invoices (organization_id, patient_id, status, source) values ($1,$2,'draft','excel-import') returning id", [org, patient])).rows[0].id as string;
      await c.query("insert into invoice_lines (organization_id, invoice_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1,$2,'Altbestand',6000,6000,0,1)", [org, id]);
      await c.query("update invoices set status='partially_paid', number=$2, issued_at='2026-08-03', total_cents=6000, net_cents=6000, paid_cents=4000 where id=$1", [id, `ALT-${Date.now()}`]);
      return id;
    });
    // übernommene Zahlungen – auch in Großschreibung („EXCEL:“) nie in der Kasse
    const importPays = await f.asOrg(org, async (c) =>
      (
        await c.query(
          "insert into payments (organization_id, invoice_id, method, amount_cents, paid_at, external_ref, created_by) values ($1,$2,'cash',3000,now() - interval '1 minute','excel:ALT',$3), ($1,$2,'cash',1000,now() - interval '1 minute','EXCEL:ALT',$3) returning id",
          [org, imported, user],
        )
      ).rows.map((r) => r.id as string),
    );
    // BB: manuelle Referenz mit „excel:“ (egal welche Schreibweise) wird abgelehnt
    await expect(inv.addPayments(auth, imported, [{ method: "transfer", amountCents: 100, externalRef: " Excel:ALT" }])).rejects.toThrow(/excel:/);
    // Neueingang am Tresen über die normale Zahlungserfassung (CRM)
    await inv.addPayments(auth, imported, [{ method: "cash", amountCents: 2000 }]);
    const newPay = await f.asOrg(org, async (c) => (await c.query("select id, external_ref from payments where invoice_id = $1 and not (id = any($2))", [imported, importPays])).rows);
    expect(newPay).toHaveLength(1);
    expect(String(newPay[0].external_ref)).toMatch(/^tse:/);
    expect((await kasse.kasseOverview(auth)).calc.cashPaymentsCents).toBe(2000);
    const z = await kasse.closeDay(auth, { businessDate: berlinDateIso(), denominations: den(2000), openingCents: 0 });
    const rows = await f.asOrg(org, async (c) => (await c.query("select id, cash_closing_id from payments where invoice_id = $1", [imported])).rows as { id: string; cash_closing_id: string | null }[]);
    expect(rows.find((r) => r.id === newPay[0].id)?.cash_closing_id).toBe(z.id);
    for (const id of importPays) expect(rows.find((r) => r.id === id)?.cash_closing_id).toBeNull();
    // Trigger (0060) nach external_ref, case-insensitive: auch „EXCEL:“ nie einem Abschluss zuordnen
    await expect(f.asOrg(org, (c) => c.query("update payments set cash_closing_id = $2 where id = $1", [importPays[1], z.id]))).rejects.toThrow(/Übernommene Zahlungen \(Import\) kommen in keinen Kassenabschluss/);
    // Auswertung: „davon übernommen“ zählt nur die excel:-Zahlungen, nicht den Neueingang
    const fin = await import("./finance");
    const d = await fin.financeOverview(auth, Number(berlinDateIso().slice(0, 4)));
    expect(d.revenueImportedYear).toBe(4000);
  });

  it("Mandantentrennung: fremde Abschlüsse sind unsichtbar", async () => {
    const a = await setup();
    const b = await setup();
    const z = await kasse.closeDay(a.auth, { businessDate: "2026-07-01", denominations: den(0) });
    expect(await kasse.getClosing(b.auth, z.id)).toBeNull();
    const n = await f.asOrg(b.org, async (c) => (await c.query("select count(*)::int as n from cash_closings where id = $1", [z.id])).rows[0].n);
    expect(n).toBe(0);
  });

  it("Regression: Export nutzt den Snapshot – spätere Änderung am Gutschein ändert den DSFinV-K-Bon nicht", async () => {
    const { auth, org, invoice, user } = await setup();
    const v = (await f.asOrg(org, (c) => c.query("insert into vouchers (organization_id, code, issued_at, valid_until, amount_cents, purpose) values ($1, $2, '2026-01-01', '2030-01-01', 5000, 'multi') returning id", [org, `G-${Math.random().toString(36).slice(2, 8)}`]))).rows[0];
    const code = (await f.asOrg(org, (c) => c.query("select code from vouchers where id=$1", [v.id]))).rows[0].code as string;
    await f.asOrg(org, (c) => c.query("insert into payments (organization_id, invoice_id, method, amount_cents, paid_at, voucher_id, created_by) values ($1,$2,'voucher',2000,'2026-06-01 10:00+02',$3,$4)", [org, invoice, v.id, user]));
    const z = await kasse.closeDay(auth, { businessDate: "2026-06-01", denominations: den(0) });
    await f.asOrg(org, (c) => c.query("update vouchers set code = 'GEAENDERT', purpose = 'single' where id = $1", [v.id]));
    const exp = await kasse.buildDsfinvkExport(auth, "2026-06-01", "2026-06-01");
    const zip = await JSZip.loadAsync(exp.bytes);
    const lines = await zip.file("lines.csv")!.async("string");
    expect(lines).toContain(code);
    expect(lines).not.toContain("GEAENDERT");
    expect((await kasse.getClosing(auth, z.id))!.bons.flatMap((b) => b.lines.map((l) => l.voucherCode))).toContain(code);
  });

  it("Regression: TSE-Meldung erst nach dem Commit – Ausfall lässt den Abschluss bestehen („ausstehend“)", async () => {
    const { auth, closings } = await setup();
    process.env.TSE_PROVIDER = "fiskaly"; // ohne Zugangsdaten → Meldung schlägt fehl
    process.env.TSE_LIVE_FREIGABE_FORDERUNGSAUFLOESUNG = "1";
    const prevMode = process.env.INTEGRATIONS_MODE;
    delete process.env.INTEGRATIONS_MODE;
    try {
      const z = await kasse.closeDay(auth, { businessDate: "2026-05-04", denominations: den(0), openingCents: 0 });
      expect(z.tse.mode).toBe("fiskaly");
      expect(z.registration).toBe("pending");
      expect((await closings()).map((r) => r.number)).toEqual([1]);
      await expect(kasse.retryClosingRegistration(auth, z.id)).rejects.toThrow(/fehlgeschlagen/);
      const view = await kasse.getClosing(auth, z.id);
      expect(view!.registration).toBeNull();
      expect(view!.chainOk).toBe(true);
    } finally {
      delete process.env.TSE_PROVIDER;
      delete process.env.TSE_LIVE_FREIGABE_FORDERUNGSAUFLOESUNG;
      if (prevMode !== undefined) process.env.INTEGRATIONS_MODE = prevMode;
    }
  });

  it("Regression: eigene Rechte für Kasse – DSFinV-K-Export nicht mit bloßem Rechnungs-Leserecht", async () => {
    const { auth } = await setup();
    const limited = { ...(auth as object), can: (p: string) => p === "invoices.read" || p === "invoices.write" } as never;
    await expect(kasse.buildDsfinvkExport(limited, "2026-01-01", "2026-01-02")).rejects.toThrow(/Berechtigung/);
    await expect(kasse.closeDay(limited, { businessDate: "2026-01-01", denominations: den(0) })).rejects.toThrow(/Berechtigung/);
    await expect(kasse.getClosing(limited, "00000000-0000-0000-0000-000000000000")).rejects.toThrow(/Berechtigung/);
  });

  it("KassenSichV: Karten- und Gutscheinzahlungen werden ebenfalls TSE-signiert (vollständige Signatur gespeichert)", async () => {
    const { auth, org, invoice } = await setup();
    const inv = await import("./invoices");
    const v = (await f.asOrg(org, (c) => c.query("insert into vouchers (organization_id, code, issued_at, valid_until, amount_cents, purpose) values ($1, $2, '2026-01-01', '2099-01-01', 5000, 'multi') returning code", [org, `S-${Math.random().toString(36).slice(2, 8)}`]))).rows[0];
    await inv.addPayments(auth, invoice, [
      { method: "card", amountCents: 1000 },
      { method: "voucher", amountCents: 500, voucherCode: v.code },
      { method: "cash", amountCents: 700 },
      { method: "transfer", amountCents: 300 },
    ]);
    await expect(inv.addPayments(auth, invoice, [{ method: "card", amountCents: 100, externalRef: "tse:FAKE:1:1" }])).rejects.toThrow(/tse:/);
    const rows = (
      await f.asOrg(org, (c) =>
        c.query("select p.method, f.signature, f.is_test, f.started_at from payments p left join fiscal_transactions f on f.payment_id = p.id where p.organization_id=$1 order by p.method", [org]),
      )
    ).rows;
    const by = Object.fromEntries(rows.map((r) => [r.method, r]));
    for (const m of ["card", "voucher", "cash"]) {
      expect(by[m].signature).toBeTruthy();
      expect(by[m].is_test).toBe(true);
    }
    expect(by.transfer.signature).toBeNull();
    // unveränderbar
    await expect(f.asOrg(org, (c) => c.query("update fiscal_transactions set signature = 'x' where organization_id = $1", [org]))).rejects.toThrow(/unveränderbar/);
    // Export: TSE-Transaktionen mit Signatur, Start und Ende (Test-Signaturen werden nicht als echte TSE gemeldet)
    const { berlinDateIso } = await import("@/lib/format");
    const z = await kasse.closeDay(auth, { businessDate: berlinDateIso(), denominations: den(700), openingCents: 0 });
    const bons = (await kasse.getClosing(auth, z.id))!.bons.filter((b) => b.kind === "payment");
    expect(bons).toHaveLength(3);
    expect(bons.every((b) => b.tse?.signature && b.tse.startedAt instanceof Date)).toBe(true);
  });
});
