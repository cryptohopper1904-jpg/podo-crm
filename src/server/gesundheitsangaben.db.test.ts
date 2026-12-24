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
      await tx.update(schema.patients).set({ riskFlags: RISKS, careHomeId: home, notes: "Klingel defekt", extra: { crucialInfo: "Erfundenes Leiden" } }).where(eq(schema.patients.id, patient));
      const at = new Date(`${berlinDateIso()}T10:00:00Z`);
      await tx.insert(schema.appointments).values({ organizationId: org, patientId: patient, startsAt: at, endsAt: new Date(at.getTime() + 1800_000) });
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
