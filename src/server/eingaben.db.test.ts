/**
 * Falsche Eingaben in Aktionen: Meldung oder nichts tun, nie eine Ausnahme (Fehlerseite). Echte DB, erfundene Daten.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }), notFound: () => { throw new Error("NOT_FOUND"); } }));
const state = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<object>()), requireAuth: async () => state.auth, getAuth: async () => state.auth }));
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

const form = (v: Record<string, string>) => {
  const f = new FormData();
  for (const [k, x] of Object.entries(v)) f.set(k, x);
  return f;
};

// die ersten Aufrufe laden große Aktionsdateien – auf ausgelasteten Rechnern dauert das
vi.setConfig({ testTimeout: 30_000 });

(TEST_DB ? describe : describe.skip)("Falsche Eingaben ohne Serverfehler (DB)", () => {
  const f = fixtures(TEST_DB!);
  let org: string;
  let patient: string;
  const rows = async (sql: string) => (await f.asOrg(org, (c) => c.query(sql, [org]))).rows;

  beforeAll(async () => {
    org = await f.org();
    const user = await f.user(org);
    patient = await f.patient(org, { lastName: "Eingabe" });
    state.auth = { organization: { id: org, name: "Testpraxis" }, user: { id: user }, role: "owner", support: null, readOnly: false, billing: { plan: "praxis" }, can: () => true };
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("Patient:in: 31.02., Zukunft und kaputte Kennung → Meldung am Feld, nichts gespeichert", async () => {
    const { savePatientAction } = await import("@/app/(app)/kunden/actions");
    const r = await savePatientAction(undefined, form({ lastName: "Neu", birthDate: "31.02.1960" }));
    expect(r?.error).toMatch(/Dieses Datum gibt es nicht/);
    expect(r?.fieldErrors?.birthDate).toBe(r?.error);
    expect((await savePatientAction(undefined, form({ lastName: "Neu", birthDate: "01.01.2099" })))?.fieldErrors?.birthDate).toMatch(/Zukunft/);
    expect((await savePatientAction(undefined, form({ id: patient, lastName: "Neu", birthDate: "31.02.1960" })))?.fieldErrors?.birthDate).toBeTruthy();
    for (const id of ["x", randomUUID()]) expect(await savePatientAction(undefined, form({ id, lastName: "Neu" }))).toMatchObject({ error: "Patient:in nicht gefunden." });
    expect(await rows("select id from patients where organization_id = $1")).toHaveLength(1);
  });

  it("Löschen/Kontaktdaten löschen mit leerer Kennung → nicht gefunden", async () => {
    const a = await import("@/app/(app)/kunden/actions");
    expect(await a.deletePatientAction(undefined, form({ id: "" }))).toEqual({ error: "Patient:in nicht gefunden." });
    expect(await a.erasePatientContactAction(undefined, form({ id: "", confirm: "on" }))).toEqual({ error: "Patient:in nicht gefunden." });
  });

  it("Einwilligung: unbekannte Art und fremde Person → Meldung, kein Eintrag", async () => {
    const { recordConsentAction } = await import("@/app/(app)/kunden/actions");
    expect(await recordConsentAction(undefined, form({ patientId: patient, type: "quatsch", granted: "1" }))).toEqual({ error: "Unbekannte Einwilligung." });
    expect((await recordConsentAction(undefined, form({ patientId: "", type: "photos", granted: "1" })))?.error).toBeTruthy();
    expect(await rows("select id from consents where organization_id = $1")).toHaveLength(0);
  });

  it("Startort: kaputte oder unbekannte Kennung → Meldung ohne Protokolleintrag „entfernt“", async () => {
    const { removeStartLocationAction } = await import("@/app/(app)/einstellungen/fahrten/actions");
    for (const id of ["", "x", randomUUID()]) expect(await removeStartLocationAction(undefined, form({ id }))).toEqual({ error: "Startort nicht gefunden." });
    expect(await rows("select id from audit_log where organization_id = $1 and action = 'trips.start_location.remove'")).toHaveLength(0);
  });

  it("Nachtrag: zu kurz oder Eintrag unbekannt → Meldung", async () => {
    const { addAddendumAction } = await import("@/app/(app)/kunden/[id]/doku/actions");
    expect((await addAddendumAction(undefined, form({ recordId: randomUUID(), patientId: patient, text: "  a " })))?.error).toMatch(/mindestens 3 Zeichen/);
    expect(await addAddendumAction(undefined, form({ recordId: randomUUID(), patientId: patient, text: "Ergänzung" }))).toEqual({ error: "Eintrag nicht gefunden." });
    expect((await addAddendumAction(undefined, form({ recordId: "", patientId: "", text: "Ergänzung" })))?.error).toBe("Eintrag nicht gefunden.");
  });

  it("Warteliste: unbekannte Person → Meldung", async () => {
    const { addWaitlistAction } = await import("@/app/(app)/kunden/[id]/waitlist-actions");
    for (const patientId of ["", randomUUID()]) expect(await addWaitlistAction(undefined, form({ patientId }))).toEqual({ error: "Person nicht gefunden." });
  });

  it("Aktionen nur mit Kennung: ungültig → es passiert nichts", async () => {
    const e = await import("@/app/(app)/einstellungen/actions");
    const an = await import("@/app/(app)/kunden/[id]/anamnese/actions");
    const ph = await import("@/app/(app)/pflegeheime/actions");
    await expect(e.removeLogoAction(form({ kind: "quatsch" }))).resolves.toBeUndefined();
    await expect(e.updateMemberAction(form({ id: "" }))).resolves.toBeUndefined();
    await expect(e.updateMemberAction(form({ id: randomUUID(), role: "chef" }))).resolves.toBeUndefined();
    await expect(an.revokeLinkAction(form({ patientId: "", linkId: "" }))).resolves.toBeUndefined();
    await expect(ph.removeResidentAction(form({ careHomeId: "", patientId: "" }))).resolves.toBeUndefined();
  });

  it("Leistung: Preis unter 0 oder unsinnig hoch → Meldung", async () => {
    const { saveService } = await import("./service-catalog");
    const cat = (await rows("insert into service_categories (organization_id, name, kind, sort) values ($1, 'Test', 'treatment', 10) returning id"))[0].id as string;
    const base = { code: "TEST", name: "Testleistung", vatRate: "19", durationMin: "30", categoryId: cat };
    const auth = state.auth as Parameters<typeof saveService>[0];
    expect(await saveService(auth, { ...base, price: "-5" })).toEqual({ error: "Der Preis darf nicht unter 0 € liegen." });
    expect(await saveService(auth, { ...base, price: "99999999999" })).toEqual({ error: "Der Preis ist zu hoch (höchstens 100.000 €)." });
    expect(await saveService(auth, { ...base, price: "0" })).toMatchObject({ ok: true });
  });

  it("Praxisdaten: PLZ und E-Mail werden geprüft (Einstellungen und Einrichtung)", async () => {
    const { savePracticeAction } = await import("@/app/(app)/einstellungen/actions");
    const { savePracticeStepAction } = await import("@/app/(app)/willkommen/actions");
    for (const save of [savePracticeAction, savePracticeStepAction]) {
      const ok = { name: "Testpraxis", state: "BE" };
      expect((await save(undefined, form({ ...ok, zip: "12a" })))?.error).toBe("Die Postleitzahl hat 5 Ziffern.");
      expect((await save(undefined, form({ ...ok, email: "kein-mail@x" })))?.error).toBe("Bitte eine gültige E-Mail-Adresse eingeben.");
      expect((await save(undefined, form({ state: "BE" })))?.error).toBe("Bitte alle Pflichtangaben ausfüllen.");
    }
    expect((await savePracticeAction(undefined, form({ name: "Testpraxis", state: "BE", zip: "12345", email: "praxis@example.org" })))?.ok).toBeTruthy();
    expect((await savePracticeAction(undefined, form({ name: "Testpraxis", state: "BE", zip: "", email: "" })))?.ok).toBeTruthy();
    // ältere Einträge mit Länderkennung: beim Speichern bereinigt statt abgelehnt
    for (const zip of ["D-10115", "DE 10115", "D10115"]) {
      expect((await savePracticeAction(undefined, form({ name: "Testpraxis", state: "BE", zip })))?.ok).toBeTruthy();
      expect((await rows("select zip from organizations where id = $1"))[0].zip).toBe("10115");
    }
  });

  it("Qualifikation: unvollständige Erlaubnis speichert nichts, vollständige setzt Bezeichnung und lässt andere Angaben stehen", async () => {
    const { savePracticeAction } = await import("@/app/(app)/einstellungen/actions");
    const { savePracticeStepAction } = await import("@/app/(app)/willkommen/actions");
    const settings = async () => (await rows("select settings from organizations where id = $1"))[0].settings;
    await f.asOrg(org, (c) => c.query("update organizations set settings = settings || '{\"documents\":{\"dueDays\":7}}'::jsonb where id = $1", [org]));
    const licence = { qualificationKind: "hp_podology", licenceHolder: "Mara Muster", licenceTitleForm: "f", licenceAuthority: "Landkreis Musterland", licenceIssuedOn: "2025-03-01" };
    expect((await savePracticeStepAction(undefined, form({ name: "Nicht gespeichert", state: "BE", ...licence })))?.error).toBe("Bitte bestätigen, dass die Erlaubnis vorliegt.");
    expect((await settings()).qualification).toBeUndefined();
    expect((await rows("select name from organizations where id = $1"))[0].name).not.toBe("Nicht gespeichert");

    await expect(savePracticeStepAction(undefined, form({ name: "Testpraxis", state: "BE", ...licence, licenceConfirmed: "on" }))).rejects.toThrow("redirect:/willkommen");
    expect(await settings()).toMatchObject({ qualification: { kind: "hp_podology", holder: "Mara Muster" }, documents: { dueDays: 7, qualification: "Mara Muster: Podologin & Heilpraktikerin eingeschränkt auf das Gebiet der Podologie (Sektorale Heilpraktikerin)" } });

    // Anschrift speichern: ohne Angabe (Admin, Support) und mit unverändertem Stand bleibt die Erlaubnis stehen
    const stored = (await settings()).qualification;
    const practice = { name: "Testpraxis", state: "BE" };
    const shown = JSON.stringify({ kind: stored.kind, holder: stored.holder, titleForm: stored.titleForm, authority: stored.authority, issuedOn: stored.issuedOn });
    expect((await savePracticeAction(undefined, form(practice)))?.ok).toBeTruthy();
    expect((await savePracticeAction(undefined, form({ ...practice, ...licence, licenceConfirmed: "on", qualificationBefore: shown })))?.ok).toBeTruthy();
    // altes Fenster, in dem noch keine Erlaubnis stand
    expect((await savePracticeAction(undefined, form({ ...practice, qualificationKind: "podologist", qualificationBefore: "null" })))?.error).toMatch(/inzwischen/);
    expect((await settings()).qualification).toEqual(stored);

    const before = state.auth as Record<string, unknown>;
    for (const other of [{ role: "admin" }, { support: { id: "x" } }]) {
      state.auth = { ...before, ...other };
      expect((await savePracticeAction(undefined, form({ name: "Testpraxis", state: "BE", qualificationKind: "podologist" })))?.error).toMatch(/nur die Inhaber:in/);
    }
    state.auth = before;
    expect((await savePracticeAction(undefined, form({ name: "Testpraxis", state: "BE", qualificationKind: "podologist" })))?.ok).toBeTruthy();
    const after = await settings();
    expect(after.qualification).toEqual({ kind: "podologist" });
    expect(after.documents).toEqual({ dueDays: 7, qualification: null });
    const { saveDocumentsAction } = await import("@/app/(app)/einstellungen/actions");
    expect((await saveDocumentsAction(undefined, form({ dueDays: "14", qualification: "Podologin und Heilpraktikerin" })))?.error).toMatch(/keine angegeben/);
    expect((await settings()).documents.dueDays).toBe(7);
    const { saveImprintAction } = await import("@/app/(app)/einstellungen/actions");
    const { SECTORAL_TITLE } = await import("@/lib/qualification");
    expect((await saveImprintAction(undefined, form({ owner: "Mara Muster", professionChoice: SECTORAL_TITLE.f })))?.error).toMatch(/keine angegeben/);
    expect((await settings()).imprint).toBeUndefined();
  });

  it("Termin verschieben: Uhrzeit 25:70 → Meldung, Termin bleibt", async () => {
    const { rescheduleAppointmentAction } = await import("@/app/(app)/kalender/actions");
    const { rows: [a] } = await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at) values ($1, $2, '2030-03-04 10:00+01', '2030-03-04 10:30+01') returning id", [org, patient]));
    const user = (state.auth as { user: { id: string } }).user.id;
    for (const time of ["25:70", "abc", ""]) expect(await rescheduleAppointmentAction(undefined, form({ id: a.id, date: "2030-03-05", time, durationMin: "30", therapistId: user }))).toEqual({ error: "Uhrzeit fehlt oder ist ungültig" });
    expect((await rows("select starts_at from appointments where organization_id = $1"))[0].starts_at).toEqual(new Date("2030-03-04T09:00:00Z"));
  });
});
