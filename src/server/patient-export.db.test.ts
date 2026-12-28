/** Datenauskunft (Art. 15 DSGVO): vollständig, nach Rechten, ohne Zugangsdaten und ohne Daten anderer Personen. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { tenantTables } from "@/lib/practice-export";
import { can } from "@/lib/auth/permissions";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";
import { PATIENT_SECTIONS } from "./patient-export";

it("jede Tabelle mit patient_id steht in der Auskunft", () => {
  const withPatient = tenantTables().filter((t) => getTableConfig(t.table).columns.some((c) => c.name === "patient_id")).map((t) => t.name);
  const exported = PATIENT_SECTIONS.map((s) => getTableConfig(s.table as PgTable).name);
  expect([...exported].sort()).toEqual(withPatient.sort());
  expect(new Set(PATIENT_SECTIONS.map((s) => s.key)).size).toBe(PATIENT_SECTIONS.length);
});

describe.skipIf(!TEST_DB)("Datenauskunft (DB)", () => {
  const f = fixtures(TEST_DB!);
  let mod: typeof import("./patient-export");
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    mod = await import("./patient-export");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  const world = async () => {
    const org = await f.org();
    const user = await f.user(org);
    const p = await f.patient(org, { lastName: "Export" });
    const other = await f.patient(org, { lastName: "Fremd" });
    const inv = await f.invoice(org, p);
    await f.invoice(org, other);
    await f.asOrg(org, async (c) => {
      for (const [id, tag] of [[p, "eigene"], [other, "fremde"]] as const) {
        await c.query("insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units, doctor_name) values ($1,$2,current_date,'DF',6,$3)", [org, id, `Praxis ${tag}`]);
        await c.query("insert into waitlist (organization_id, patient_id, note) values ($1,$2,$3)", [org, id, `${tag} Warteliste`]);
        await c.query("insert into messages (organization_id, patient_id, channel, direction, body) values ($1,$2,'none','inbound',$3)", [org, id, `${tag} Nachricht`]);
        await c.query("insert into tasks (organization_id, patient_id, title) values ($1,$2,$3)", [org, id, `${tag} Aufgabe`]);
        await c.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,'portal',$3, now() + interval '1 day')", [org, id, `geheim-${tag}-${id}`]);
      }
      await c.query("insert into payments (organization_id, invoice_id, method, amount_cents) values ($1,$2,'transfer',1000)", [org, inv]);
    });
    return { org: { id: org, name: "Testpraxis" }, user, p };
  };

  it("Inhaber:in: Verordnungen, Nachrichten, Aufgaben, Warteliste, Links und Rechnungen – nur der eigenen Person", async () => {
    const w = await world();
    const x = (await mod.patientExport(w.org, w.p, (r) => can("owner", r)))! as unknown as Record<string, Record<string, unknown>[]>;
    expect(x.verordnungen).toMatchObject([{ doctorName: "Praxis eigene" }]);
    expect(x.nachrichten).toMatchObject([{ body: "eigene Nachricht" }]);
    expect(x.aufgaben).toMatchObject([{ title: "eigene Aufgabe" }]);
    expect(x.warteliste).toMatchObject([{ note: "eigene Warteliste" }]);
    expect(x.persoenlicheLinks).toHaveLength(1);
    expect(x.rechnungen).toMatchObject([{ positionen: [{ description: "Podologische Behandlung" }], zahlungen: [{ amountCents: 1000 }] }]);
    expect(x.unvollstaendig).toBe(false);
    expect(JSON.stringify(x.hinweise)).toMatch(/andere Personen/);
    expect(JSON.stringify(x.hinweise)).not.toMatch(/Berechtigung fehlt/);
    const json = JSON.stringify(x);
    expect(json).not.toMatch(/fremde|Fremd|geheim-|tokenHash|storageKey/);
  });

  it("ohne Rechnungs- und Nachrichtenrecht: Teile fehlen, Hinweis nennt sie", async () => {
    const w = await world();
    const x = (await mod.patientExport(w.org, w.p, (r) => can("trainee", r)))! as unknown as Record<string, unknown>;
    for (const key of ["rechnungen", "nachrichten", "telefonate", "absetzungen", "positionenAufSammelrechnungen"]) expect(x, key).not.toHaveProperty(key);
    expect(x.unvollstaendig).toBe(true);
    expect(x.verordnungen).toHaveLength(1);
    expect((x.hinweise as string[])[0]).toMatch(/Rechnungen, Zahlungen.*Nachrichten und Telefonate/);
  });

  it("Heim-Sammelrechnung ohne Person: nur die eigenen Posten samt angewendetem Produkt", async () => {
    const w = await world();
    const other = await f.patient(w.org.id, { lastName: "Bewohner" });
    await f.asOrg(w.org.id, async (c) => {
      const rec = async (p: string) => (await c.query("insert into treatment_records (organization_id, patient_id, author_id, treated_at, hash) values ($1,$2,$3,now(),'h') returning id", [w.org.id, p, w.user])).rows[0].id;
      const [mine, theirs] = [await rec(w.p), await rec(other)];
      const inv = (await c.query("insert into invoices (organization_id, status, kind) values ($1,'draft','collective') returning id", [w.org.id])).rows[0].id;
      const product = (await c.query("insert into products (organization_id, name, price_cents) values ($1,'Salbe',100) returning id", [w.org.id])).rows[0].id;
      const line = (text: string, r: string | null, pos: number, at: number | null) =>
        c.query("insert into invoice_lines (organization_id, invoice_id, description, unit_price_cents, total_cents, vat_rate, position, treatment_record_id, treatment_position, in_treatment, line_kind, product_id) values ($1,$2,$3,100,100,0,$4,$5,$6,$7,$8,$9)", [w.org.id, inv, text, pos, r, at, at !== null, at ? "product" : "service", at ? product : null]);
      await line("Behandlung eigene", mine, 1, null);
      await line("Behandlung fremde", theirs, 2, null);
      await line("Salbe eigene", null, 3, 1);
      await line("Salbe fremde", null, 4, 2);
      await c.query("update invoices set status='issued', number=$2, issued_at=current_date, due_at=current_date, total_cents=400, net_cents=400 where id=$1", [inv, `H${inv.slice(0, 8)}`]);
    });
    const x = (await mod.patientExport(w.org, w.p, () => true))! as unknown as Record<string, { description: string; rechnungsnummer: string }[]>;
    expect(x.positionenAufSammelrechnungen.map((l) => l.description).sort()).toEqual(["Behandlung eigene", "Salbe eigene"]);
    expect(x.positionenAufSammelrechnungen[0].rechnungsnummer).toMatch(/^H/);
    expect(x.rechnungen).toHaveLength(1);
    expect(JSON.stringify(x)).not.toMatch(/fremde/);
  });

  it("Person einer anderen Praxis: nichts", async () => {
    const [a, b] = [await world(), await world()];
    expect(await mod.patientExport(a.org, b.p, () => true)).toBeNull();
  });
});
