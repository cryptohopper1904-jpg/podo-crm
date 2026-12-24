/**
 * Patient:innen-Auswahl („Neuer Termin“, „Zuordnen“, Pflegeheim, Posteingang, Rechnung) mit mehr als 2.000 Personen:
 * jede Person ist über die gemeinsame Serversuche auffindbar, die aus der Akte vorausgewählte wird gezielt geladen –
 * mit Rechten und Mandantentrennung. Erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { AuthContext } from "@/lib/auth/session";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Patient:innen-Auswahl ab 2.001 Personen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let search: typeof import("./patient-search");
  let org: string;
  let other: string;
  let user: string;
  let last: { id: string; number: number };
  const auth = (o: string, perms: string[] = ["patients.read", "appointments.write", "invoices.write"]) =>
    ({ role: "reception", support: null, organization: { id: o, billingMode: "mixed" }, user: { id: user }, can: (p: string) => perms.includes(p) }) as unknown as AuthContext;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    search = await import("./patient-search");
    org = await f.org();
    other = await f.org();
    user = await f.user(org, "reception");
    await f.asOrg(org, (c) =>
      c.query("insert into patients (organization_id, number, last_name, first_name) select $1, g, 'Mengenname' || lpad(g::text, 5, '0'), 'Test' from generate_series(1, 2100) g", [org]),
    );
    last = (await f.asOrg(org, (c) => c.query("select id, number from patients where number = 2100"))).rows[0];
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("Person 2.100 ist per Name und Nummer auffindbar", async () => {
    expect((await search.suggestPatients(auth(org), "Mengenname02100")).hits.map((h) => h.id)).toEqual([last.id]);
    expect((await search.suggestPatients(auth(org), "2100")).hits[0].id).toBe(last.id);
  });

  it("einstellige Nummer: genau diese Person; exakte Nummer steht vor anderen Treffern", async () => {
    expect((await search.suggestPatients(auth(org), "7")).hits.map((h) => h.number)).toEqual([7]);
    // „12“ steckt auch in vielen Namen (Mengenname00012, 00112 …) – die Nummer 12 zuerst
    expect((await search.suggestPatients(auth(org), "12")).hits[0].number).toBe(12);
  });

  it("vorausgewählte Person aus der Akte wird immer geladen – nur eigene Praxis, nicht archiviert, nur mit Leserecht", async () => {
    expect(await search.patientForSelect(auth(org), last.id)).toMatchObject({ id: last.id, number: 2100, lastName: "Mengenname02100", deceased: false });
    expect(await search.patientForSelect(auth(other), last.id)).toBeNull();
    expect(await search.patientForSelect(auth(org, []), last.id)).toBeNull();
    expect(await search.patientForSelect(auth(org), "kaputt")).toBeNull();
    const archived = await f.patient(org, { lastName: "Archivtest" });
    await f.asOrg(org, (c) => c.query("update patients set archived_at = now() where id = $1", [archived]));
    expect(await search.patientForSelect(auth(org), archived)).toBeNull();
  });

  it("„Neuer Termin“ und Rechnung liefern genau die vorausgewählte Person, keine Namensliste", async () => {
    const { newAppointmentData } = await import("@/app/(app)/kalender/neu/data");
    const d = await newAppointmentData(auth(org), last.id);
    expect(d.patient?.id).toBe(last.id);
    expect(d).not.toHaveProperty("patients");
    expect((await newAppointmentData(auth(org))).patient).toBeNull();
    const { invoiceFormData } = await import("./invoices");
    const i = await invoiceFormData(auth(org), last.id);
    expect(i.patient?.id).toBe(last.id);
    expect(i).not.toHaveProperty("patients");
  });
});
