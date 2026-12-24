/**
 * Empfang ohne medizinische Inhalte (echte DB, erfundene Daten): Risiken und Allergien kommen gar nicht erst an,
 * und Stammdaten speichern löscht oder ändert sie nicht – auch nicht mit selbst gebauten Formularfeldern.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ requireAuth: async () => st.auth, getAuth: async () => st.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));
import type { AuthContext } from "@/lib/auth/session";
import { can, type Role } from "@/lib/auth/permissions";
import { berlinDateIso } from "@/lib/format";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

vi.setConfig({ testTimeout: 30_000 });
const RISKS = { diabetes: true, diabetesType: "Typ Erfunden", anticoagulation: true, mrsa: true, allergies: "Erfundolatex", other: "Sturzgefahr erfunden" };
const TINANA_NOTE = "Bitte klingeln\nHeilmittel (Tinana): Mittel erfunden\nDokumentation (Tinana): Ulkus erfunden\nzweite Zeile erfunden\nÜbernommen aus Tinana";
const SECRET = /Erfund|erfunden|"diabetes":true|"mrsa":true|"anticoagulation":true/;

(TEST_DB ? describe : describe.skip)("Empfang ohne medizinische Inhalte (DB)", () => {
  const f = fixtures(TEST_DB!);
  let schema: typeof import("@/db/schema");
  let dbm: typeof import("@/db");
  let org: string, user: string, patient: string, home: string;

  const auth = (role: Role) =>
    ({ role, support: null, organization: { id: org, name: "Praxis Test", settings: {} }, user: { id: user }, can: (p: Parameters<typeof can>[1]) => can(role, p) }) as unknown as AuthContext;
  const fd = (o: Record<string, string>) => { const x = new FormData(); for (const [k, v] of Object.entries(o)) x.set(k, v); return x; };
  const stored = async (id = patient) => (await dbm.withOrg(org, (tx) => tx.select().from(schema.patients).where(eq(schema.patients.id, id))))[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    dbm = await import("@/db");
    schema = await import("@/db/schema");
    org = await f.org();
    user = await f.user();
    patient = await f.patient(org, { lastName: "Beispielrisiko", firstName: "Vorhanden" });
    await dbm.withOrg(org, async (tx) => {
      const [h] = await tx.insert(schema.billingContacts).values({ organizationId: org, kind: "care_home", name: "Haus Beispiel" }).returning({ id: schema.billingContacts.id });
      home = h.id;
      await tx.update(schema.patients).set({ riskFlags: RISKS, careHomeId: home, notes: "Klingel defekt", extra: { crucialInfo: "Erfundenes Leiden" }, copaymentExemptions: [{ id: "1", validFrom: "2026-01-01", validTo: "2026-12-31", note: "chronisch, erfunden" }] }).where(eq(schema.patients.id, patient));
      const at = new Date(`${berlinDateIso()}T10:00:00Z`);
      await tx.insert(schema.appointments).values({ organizationId: org, patientId: patient, startsAt: at, endsAt: new Date(at.getTime() + 1800_000), source: "import", externalId: "tinana:probe", notes: TINANA_NOTE });
    });
  });
  afterAll(async () => {
    await f.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  const views: [string, (a: AuthContext) => Promise<unknown>][] = [
    ["Patientenliste", async (a) => (await import("./patients")).listPatients(a)],
    ["Akte und Bearbeiten", async (a) => (await import("./patients")).getPatient(a, patient)],
    ["Heute und Kalender", async (a) => (await import("./appointments")).listAppointments(a, berlinDateIso(), 1)],
    ["Pflegeheim", async (a) => (await import("./care-homes")).getCareHome(a, home)],
    ["Besuchstag", async (a) => (await import("./care-homes")).visitDay(a, home)],
    ["Anamnese", async (a) => (await import("./anamnesis")).listAnamneses(a, patient)],
    ["Suche", async (a) => (await import("./patient-search")).suggestPatients(a, "Beispielrisiko")],
  ];
  it.each(views)("%s: Empfang bekommt keine Gesundheitsangaben, Podolog:in schon", async (name, load) => {
    const reception = JSON.stringify(await load(auth("reception")));
    expect(reception).toContain("Beispielrisiko");
    expect(reception).not.toMatch(SECRET);
    if (name !== "Suche") expect(JSON.stringify(await load(auth("therapist")))).toContain("Erfundolatex");
  });

  it("Termin aus Tinana: Heilmittel und Dokumentation nur mit medizinischem Recht; Verschieben durch den Empfang lässt sie stehen", async () => {
    const appts = await import("./appointments");
    const [{ id }] = await dbm.withOrg(org, (tx) => tx.select({ id: schema.appointments.id }).from(schema.appointments).where(eq(schema.appointments.patientId, patient)));
    expect((await appts.getAppointment(auth("reception"), id))!.appointment.notes).toBe("Bitte klingeln\nÜbernommen aus Tinana");
    expect((await appts.getAppointment(auth("therapist"), id))!.appointment.notes).toBe(TINANA_NOTE);
    const row = (await appts.listAppointments(auth("reception"), berlinDateIso(), 1)).find((r) => r.a.id === id)!;
    expect(row.a.notes).toBe("Bitte klingeln\nÜbernommen aus Tinana");
    const res = await appts.rescheduleAppointment(auth("reception"), id, { startsAt: row.a.startsAt, durationMin: 45, therapistId: await f.user(org, "therapist"), allowConflict: true });
    expect(res).toMatchObject({ ok: true });
    expect((await appts.getAppointment(auth("owner"), id))!.appointment.notes).toBe(TINANA_NOTE);
  });

  it("Terminzeile ohne Person und letzter Befund: Empfang bekommt keine medizinischen Teile", async () => {
    const at = new Date(`${berlinDateIso()}T14:00:00Z`);
    await dbm.withOrg(org, async (tx) => {
      await tx.insert(schema.appointments).values({ organizationId: org, startsAt: at, endsAt: new Date(at.getTime() + 1800_000), source: "import", externalId: "tinana:ohne", notes: TINANA_NOTE });
      await tx.insert(schema.treatmentRecords).values({ organizationId: org, patientId: patient, authorId: await f.user(org, "therapist"), treatedAt: at, findings: "Befund erfunden", hash: "h" });
    });
    const { listAppointments } = await import("./appointments");
    const { appointmentNotes } = await import("@/lib/appointment-confirm");
    const line = async (role: Role) => appointmentNotes((await listAppointments(auth(role), berlinDateIso(), 1)).find((r) => !r.patient)!.a, false);
    expect(await line("reception")).toBe("Bitte klingeln\nÜbernommen aus Tinana");
    expect(await line("therapist")).toBe(TINANA_NOTE);
    const { lastFinding } = await import("./last-finding");
    expect(await dbm.withOrg(org, (tx) => lastFinding(auth("reception"), tx, patient))).toBeNull();
    expect((await dbm.withOrg(org, (tx) => lastFinding(auth("therapist"), tx, patient)))?.findings).toBe("Befund erfunden");
  });

  it("Verordnungen: Empfang sieht Frist und Restmenge, aber weder Diagnose noch Diagnosegruppe (Liste und Terminplanung)", async () => {
    await dbm.withOrg(org, (tx) => tx.insert(schema.prescriptions).values({ organizationId: org, patientId: patient, issuedAt: berlinDateIso(), diagnosisGroup: "DF", icd10: "E11.74", diagnosisText: "Diagnose erfunden", units: 6, startBy: "2099-01-01", status: "open", reopenNote: "Grund erfunden", importData: { diagnose: "Herkunft erfunden" } }));
    const { listRunningPrescriptions } = await import("./prescriptions");
    const { planningForPatient } = await import("./appointment-prescriptions");
    const load = async (role: Role) => {
      const { vo, evaluation } = (await listRunningPrescriptions(auth(role))).find((r) => r.p.id === patient)!;
      return { vo, evaluation, planning: await planningForPatient(auth(role), { patientId: patient, dates: [berlinDateIso()] }) };
    };
    const reception = await load("reception");
    expect(reception.evaluation.unitsRemaining).toBe(6);
    expect(reception.vo).toMatchObject({ units: 6, diagnosisGroup: "", icd10: null, diagnosisText: null });
    expect(reception.planning.options).toHaveLength(1);
    expect(JSON.stringify(reception)).not.toMatch(/"DF|\bDF\b|E11|erfunden/);
    const therapist = await load("therapist");
    expect(therapist.vo).toMatchObject({ diagnosisGroup: "DF", icd10: "E11.74" });
    expect(therapist.planning.options[0].label).toMatch(/DF/);
  });

  it("Verordnung berichtigen, stornieren, zuordnen: Vermerke mit alten und neuen Werten nur mit medizinischem Leserecht", async () => {
    const presc = await import("./prescriptions");
    const { linkRecordToPrescription } = await import("./record-prescription");
    const [vo] = await dbm.withOrg(org, (tx) => tx.select({ id: schema.prescriptions.id }).from(schema.prescriptions).where(eq(schema.prescriptions.patientId, patient)));
    const author = await f.user(org, "therapist");
    const values = [{ key: "icd10", label: "ICD-10", old: "E11.74", new: "E11.75" }];
    await dbm.withOrg(org, (tx) => tx.insert(schema.prescriptionChanges).values({ organizationId: org, prescriptionId: vo.id, patientId: patient, kind: "correction", note: "Code falsch abgetippt", values, createdBy: author }));
    const seen = await presc.listPatientPrescriptions(auth("therapist"), patient);
    expect(seen!.prescriptions.find((p) => p.id === vo.id)!.history).toEqual([expect.objectContaining({ note: "Code falsch abgetippt", values })]);
    await expect(presc.listPatientPrescriptions(auth("reception"), patient)).rejects.toThrow();
    await expect(presc.changePrescriptionStatus(auth("reception"), { id: vo.id, patientId: patient, to: "cancelled" })).rejects.toThrow();
    await expect(linkRecordToPrescription(auth("reception"), { recordId: vo.id, patientId: patient, prescriptionId: vo.id, note: "Test ohne Recht" })).rejects.toThrow();
    expect(JSON.stringify(await presc.listRunningPrescriptions(auth("reception")))).not.toMatch(/E11|abgetippt|erfunden/);
  });

  it("Bearbeiten-Formular bekommt nur seine Felder (keine Befreiungen, keine Importdaten)", async () => {
    const { patientFormValues } = await import("@/app/(app)/kunden/patient-form-values");
    const p = patientFormValues(await stored());
    expect(p).toMatchObject({ id: patient, lastName: "Beispielrisiko" });
    expect(p).not.toHaveProperty("copaymentExemptions");
    expect(p).not.toHaveProperty("extra");
  });

  it("allgemeine Notizen bleiben für den Empfang sichtbar", async () => {
    expect(JSON.stringify(await (await import("./patients")).getPatient(auth("reception"), patient))).toContain("Klingel defekt");
  });

  it("Empfang speichert Stammdaten: vorhandene Angaben bleiben, eingeschleuste Felder wirken nicht", async () => {
    const { savePatientAction } = await import("@/app/(app)/kunden/actions");
    st.auth = auth("reception");
    await expect(savePatientAction(undefined, fd({ id: patient, lastName: "Beispielrisiko", firstName: "Geändert", city: "Musterstadt" }))).rejects.toThrow(/REDIRECT/);
    expect(await stored()).toMatchObject({ firstName: "Geändert", city: "Musterstadt", riskFlags: RISKS });
    await expect(savePatientAction(undefined, fd({ id: patient, lastName: "Beispielrisiko", risks: "1", risk_allergies: "überschrieben", risk_pavk: "on" }))).rejects.toThrow(/REDIRECT/);
    expect((await stored()).riskFlags).toEqual(RISKS);
    // Neuanlage durch den Empfang: ohne Gesundheitsangaben
    const err = await savePatientAction(undefined, fd({ lastName: "Beispielneu", risks: "1", risk_mrsa: "on" })).catch((e: Error) => e.message);
    const id = /kunden\/([0-9a-f-]{36})/.exec(String(err))![1];
    expect((await stored(id)).riskFlags).toEqual({});
  });

  it("Podolog:in ändert Risiken; Angaben außerhalb des Formulars bleiben; Formular ohne Risiko-Teil ändert nichts", async () => {
    const { savePatientAction } = await import("@/app/(app)/kunden/actions");
    st.auth = auth("therapist");
    await expect(savePatientAction(undefined, fd({ id: patient, lastName: "Beispielrisiko" }))).rejects.toThrow(/REDIRECT/);
    expect((await stored()).riskFlags).toEqual(RISKS);
    await expect(savePatientAction(undefined, fd({ id: patient, lastName: "Beispielrisiko", risks: "1", risk_pavk: "on", risk_allergies: "Jod erfunden" }))).rejects.toThrow(/REDIRECT/);
    const r = (await stored()).riskFlags;
    expect(r).toMatchObject({ pavk: true, diabetes: false, mrsa: false, allergies: "Jod erfunden", other: RISKS.other });
    expect(r.diabetesType).toBeUndefined();
  });
});

describe("Gesundheitsangaben: neue Abfragen", () => {
  it("wer Risiken lädt und an die Oberfläche gibt, geht über medicalView oder prüft das Recht", () => {
    const dir = path.join(process.cwd(), "src/server");
    const files = readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.includes(".test.")).filter((n) => /riskFlags: patients\.riskFlags/.test(readFileSync(path.join(dir, n), "utf8")));
    // anamnesis.ts prüft medical.read/medical.write selbst
    expect(files.filter((n) => n !== "anamnesis.ts" && !readFileSync(path.join(dir, n), "utf8").includes("medicalView("))).toEqual([]);
  });
});
