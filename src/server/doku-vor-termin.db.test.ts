/** Klicktest 5: Beleg zur Behandlung übernimmt die dokumentierten Leistungen, nicht die gebuchten; Kassenleistungen nie privat. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

const f = fixtures(TEST_DB!);
let billing: typeof import("./appointment-billing"), delivery: typeof import("./invoice-delivery");

describe.skipIf(!TEST_DB)("Leistungen aus der Doku vor denen des Termins", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    [billing, delivery] = await Promise.all([import("./appointment-billing"), import("./invoice-delivery")]);
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as unknown as { end: () => Promise<void> }).end();
  });

  async function setup() {
    const org = await f.org();
    const user = await f.user(org);
    const patient = await f.patient(org);
    const auth = { organization: { id: org, name: "T", slug: "t", smallBusiness: false }, user: { id: user, name: "Test" }, can: () => true } as never;
    return f.asOrg(org, async (c) => {
      const one = async (sql: string, p: unknown[]) => (await c.query(sql, p)).rows[0].id as string;
      const service = (code: string, name: string, cents: number, vat: number) =>
        one("insert into services (organization_id, code, name, price_cents, vat_rate, requires_therapeutic_purpose) values ($1,$2,$3,$4,$5,$6) returning id", [org, code, name, cents, vat, vat === 0]);
      const big = await service("PKB", "Podologische Komplexbehandlung", 6500, 0);
      const extra = await service("NLC", "Nagellack", 4550, 19);
      const small = await service("NAG", "Nagelbearbeitung", 3000, 0);
      const home = await one("insert into billing_contacts (organization_id, kind, name) values ($1,'care_home','Haus Test') returning id", [org]);
      await c.query("update patients set care_home_id = $1 where id = $2", [home, patient]);
      const vo = await one("insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units) values ($1,$2,'2026-03-01','DF',6) returning id", [org, patient]);
      return { org, user, patient, auth, home, vo, big, extra, small };
    });
  }
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const treatment = (a: Ctx, day: string, o: { text: string | null; booked: string[]; vo?: boolean; voAppt?: boolean }) =>
    f.asOrg(a.org, async (c) => {
      const appt = (
        await c.query(
          "insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, title, prescription_id) values ($1,$2,$3,$4::timestamptz,$4::timestamptz + interval '45 min','done','Behandlung',$5) returning id",
          [a.org, a.patient, a.user, `${day} 10:00+02`, o.voAppt ? a.vo : null],
        )
      ).rows[0].id as string;
      for (const s of o.booked) await c.query("insert into appointment_services (organization_id, appointment_id, service_id) values ($1,$2,$3)", [a.org, appt, s]);
      const rec = (
        await c.query("insert into treatment_records (organization_id, patient_id, author_id, appointment_id, treated_at, prev_hash, hash, services_text, prescription_id) values ($1,$2,$3,$4,$5,gen_random_uuid()::text,'h',$6,$7) returning id", [
          a.org, a.patient, a.user, appt, `${day} 10:05+02`, o.text, o.vo ? a.vo : null,
        ])
      ).rows[0].id as string;
      return { appt, rec };
    });

  it("Quittung, Sammelrechnung und Pflegeheim: dokumentierte Leistung statt der gebuchten", async () => {
    const a = await setup();
    const t = await treatment(a, "2026-05-04", { text: "Nagelbearbeitung", booked: [a.big, a.extra] });
    const src = await billing.billingFromSource(a.auth, { appointmentId: t.appt });
    expect(src?.patient && src.lines.map((l) => [l.serviceId, l.unitPriceCents])).toEqual([[a.small, 3000]]);
    expect(src?.patient && src.services).toMatchObject({ basis: "doku", other: false });
    const year = await billing.patientYearSuggestion(a.auth, a.patient, 2026);
    expect(year?.lines.map((l) => l.serviceId)).toEqual([a.small]);
    expect(year?.check).toEqual({ fromAppointment: 0, otherText: 0 });
    const home = await delivery.collectiveSuggestion(a.auth, a.home, "2026-05");
    expect(home?.lines.map((l) => l.serviceId)).toEqual([a.small]);
  });

  it("ohne Leistung in der Doku: Leistungen des Termins mit Hinweis", async () => {
    const a = await setup();
    const t = await treatment(a, "2026-05-04", { text: null, booked: [a.big] });
    const src = await billing.billingFromSource(a.auth, { recordId: t.rec });
    expect(src?.patient && src.services.basis).toBe("termin");
    expect(src?.patient && src.lines.map((l) => l.serviceId)).toEqual([a.big]);
    expect((await billing.patientYearSuggestion(a.auth, a.patient, 2026))?.check.fromAppointment).toBe(1);
    expect((await delivery.collectiveSuggestion(a.auth, a.home, "2026-05"))?.check.fromAppointment).toBe(1);
  });

  it("Verordnung (an der Doku oder nur am Termin): Kassenleistung wird nirgends privat vorgeschlagen, Zusatzleistung schon", async () => {
    const a = await setup();
    const t = await treatment(a, "2026-05-04", { text: "Podologische Komplexbehandlung, Nagellack", booked: [a.big], vo: true });
    await treatment(a, "2026-05-11", { text: "Podologische Komplexbehandlung", booked: [a.big], voAppt: true });
    const src = await billing.billingFromSource(a.auth, { appointmentId: t.appt });
    expect(src?.patient && src.lines.map((l) => l.serviceId)).toEqual([a.extra]);
    expect(src?.patient && src.services.insured).toBe(1);
    const home = await delivery.collectiveSuggestion(a.auth, a.home, "2026-05");
    expect(home?.lines.map((l) => l.serviceId)).toEqual([a.extra]);
    expect(home?.insured).toBe(1);
    expect((await billing.patientYearSuggestion(a.auth, a.patient, 2026))?.lines.map((l) => l.serviceId)).toEqual([a.extra]);
  });
});
