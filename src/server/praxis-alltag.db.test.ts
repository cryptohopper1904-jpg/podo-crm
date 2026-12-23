/**
 * Praxis-Alltag (Migration 0071): Textbausteine (doc_snippets), Aufgaben auf „Heute“, Terminzettel und
 * Folgetermin-Vorschlag – Mandantentrennung und Rechte. Echte DB, erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { SNIPPET_LIMIT } from "@/lib/doc-snippets";
import { addDaysIso } from "@/lib/calendar-grid";
import { berlinDateIso } from "@/lib/format";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Praxis-Alltag (DB)", () => {
  const f = fixtures(TEST_DB!);
  let snippets: typeof import("./doc-snippets");
  let tasksApi: typeof import("./tasks");
  let slip: typeof import("./appointment-slip");
  let proposal: typeof import("./follow-up-proposal");
  let a: { org: string; user: string; patient: string };
  let b: { org: string; user: string; patient: string };

  const authOf = (org: string, user: string, can: (p: string) => boolean = () => true) =>
    ({ organization: { id: org, name: "Testpraxis Fuß", state: "BB" }, user: { id: user, name: "Test" }, can, support: null, role: "owner" }) as never;
  const appt = (org: string, patient: string, start: Date, status = "planned", extra: { therapist?: string | null; homeVisit?: boolean } = {}) =>
    f.asOrg(org, async (c) =>
      (
        await c.query("insert into appointments (organization_id, therapist_id, patient_id, starts_at, ends_at, status, source, title, notes, home_visit) values ($1,$2,$3,$4,$5,$6,'phone','Nagelspange','vertraulich',$7) returning id", [
          org,
          extra.therapist ?? null,
          patient,
          start,
          new Date(start.getTime() + 30 * 60_000),
          status,
          extra.homeVisit ?? false,
        ])
      ).rows[0].id as string,
    );
  const inDays = (n: number) => new Date(Date.now() + n * 86400_000);

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    snippets = await import("./doc-snippets");
    tasksApi = await import("./tasks");
    slip = await import("./appointment-slip");
    proposal = await import("./follow-up-proposal");
    const mk = async () => {
      const org = await f.org();
      return { org, user: await f.user(org), patient: await f.patient(org, { lastName: "Beispiel", firstName: "Erika" }) };
    };
    a = await mk();
    b = await mk();
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  describe("Textbausteine", () => {
    it("Tabelle hat RLS mit FORCE und eine Policy auf app.org_id", async () => {
      const t = (await f.pool.query("select relrowsecurity, relforcerowsecurity from pg_class where oid = 'public.doc_snippets'::regclass")).rows[0];
      expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const pol = (await f.pool.query("select qual, with_check from pg_policies where tablename = 'doc_snippets'")).rows;
      expect(pol).toHaveLength(1);
      expect(pol[0].qual).toContain("app.org_id");
      expect(pol[0].with_check).toContain("app.org_id");
    });

    it("nach der Migration leer: PodoHero liefert keine Texte mit", async () => {
      expect(await snippets.listDocSnippets(authOf(a.org, a.user))).toEqual([]);
    });

    it("anlegen, ändern, auflisten – nur in der eigenen Praxis", async () => {
      const created = await snippets.saveDocSnippet(authOf(a.org, a.user), { title: "  Baustein A ", body: "Zeile 1\nZeile 2", field: "findings" });
      if (!("id" in created)) throw new Error(created.error);
      const otherOrg = await snippets.saveDocSnippet(authOf(b.org, b.user), { title: "Baustein B", body: "Text B", field: "" });
      if (!("id" in otherOrg)) throw new Error(otherOrg.error);

      expect(await snippets.listDocSnippets(authOf(a.org, a.user))).toEqual([{ id: created.id, title: "Baustein A", body: "Zeile 1\nZeile 2", field: "findings" }]);
      expect((await snippets.listDocSnippets(authOf(b.org, b.user))).map((s) => s.title)).toEqual(["Baustein B"]);

      // fremde Praxis: ändern und löschen treffen nichts
      expect(await snippets.saveDocSnippet(authOf(b.org, b.user), { id: created.id, title: "gekapert", body: "x" })).toEqual({ error: "Textbaustein nicht gefunden." });
      expect(await snippets.deleteDocSnippet(authOf(b.org, b.user), created.id)).toBe(false);
      expect((await snippets.listDocSnippets(authOf(a.org, a.user)))[0].title).toBe("Baustein A");

      expect(await snippets.saveDocSnippet(authOf(a.org, a.user), { id: created.id, title: "Baustein A2", body: "neu", field: null })).toEqual({ id: created.id });
      expect(await snippets.listDocSnippets(authOf(a.org, a.user))).toEqual([{ id: created.id, title: "Baustein A2", body: "neu", field: null }]);
      expect(await snippets.deleteDocSnippet(authOf(a.org, a.user), created.id)).toBe(true);
      expect(await snippets.listDocSnippets(authOf(a.org, a.user))).toEqual([]);
    });

    it("RLS direkt: kein Lesen/Schreiben über Praxisgrenzen, ohne Praxis-Kontext nichts", async () => {
      const id = await f.asOrg(a.org, async (c) => (await c.query("insert into doc_snippets (organization_id, title, body) values ($1,'RLS','Text') returning id", [a.org])).rows[0].id as string);
      expect((await f.asOrg(b.org, (c) => c.query("select id from doc_snippets where id = $1", [id]))).rowCount).toBe(0);
      expect((await f.asOrg(b.org, (c) => c.query("update doc_snippets set title = 'x' where id = $1", [id]))).rowCount).toBe(0);
      expect((await f.asOrg(b.org, (c) => c.query("delete from doc_snippets where id = $1", [id]))).rowCount).toBe(0);
      await expect(f.asOrg(b.org, (c) => c.query("insert into doc_snippets (organization_id, title, body) values ($1,'fremd','Text')", [a.org]))).rejects.toThrow(/row-level security/);
      await expect(f.asOrg(a.org, (c) => c.query("update doc_snippets set organization_id = $2 where id = $1", [id, b.org]))).rejects.toThrow(/row-level security/);
      expect((await f.pool.query("select id from doc_snippets where id = $1", [id])).rowCount).toBe(0);
      await expect(f.pool.query("insert into doc_snippets (organization_id, title, body) values ($1,'ohne Kontext','Text')", [a.org])).rejects.toThrow(/row-level security/);
      await f.asOrg(a.org, (c) => c.query("delete from doc_snippets where id = $1", [id]));
    });

    it("prüft Eingaben und Rechte", async () => {
      const auth = authOf(a.org, a.user);
      expect(await snippets.saveDocSnippet(auth, { title: " ", body: "Text" })).toEqual({ error: "Bitte einen Titel angeben." });
      expect(await snippets.saveDocSnippet(auth, { title: "T", body: "" })).toEqual({ error: "Bitte den Text des Bausteins eingeben." });
      expect(await snippets.saveDocSnippet(auth, { title: "T".repeat(81), body: "Text" })).toHaveProperty("error");
      expect(await snippets.saveDocSnippet(auth, { title: "T", body: "x".repeat(2001) })).toHaveProperty("error");
      expect(await snippets.saveDocSnippet(auth, { title: "T", body: "Text", field: "sterileBatchCode" })).toHaveProperty("error");
      // Datenbank hält die Grenzen auch ohne Anwendung
      await expect(f.asOrg(a.org, (c) => c.query("insert into doc_snippets (organization_id, title, body, field) values ($1,'T','Text','unbekannt')", [a.org]))).rejects.toThrow(/doc_snippets_field_known/);
      await expect(f.asOrg(a.org, (c) => c.query("insert into doc_snippets (organization_id, title, body) values ($1,'  ','Text')", [a.org]))).rejects.toThrow(/doc_snippets_title_len/);

      // ohne Doku-Schreibrecht (z. B. Empfang): weder lesen noch schreiben
      const reception = authOf(a.org, a.user, (p) => p !== "medical.write");
      await expect(snippets.listDocSnippets(reception)).rejects.toThrow(/Keine Berechtigung/);
      await expect(snippets.saveDocSnippet(reception, { title: "T", body: "Text" })).rejects.toThrow(/Keine Berechtigung/);
      await expect(snippets.deleteDocSnippet(reception, a.patient)).rejects.toThrow(/Keine Berechtigung/);
    });

    it("Obergrenze je Praxis", async () => {
      const org = await f.org();
      const user = await f.user(org);
      await f.asOrg(org, (c) => c.query("insert into doc_snippets (organization_id, title, body) select $1, 'B' || g, 'Text' from generate_series(1, $2::int) g", [org, SNIPPET_LIMIT]));
      const res = await snippets.saveDocSnippet(authOf(org, user), { title: "einer zu viel", body: "Text" });
      expect(res).toHaveProperty("error");
      expect((res as { error: string }).error).toContain(String(SNIPPET_LIMIT));
    });
  });

  describe("Aufgaben", () => {
    it("anlegen mit Fälligkeit und Link zur Akte, abhaken, wieder öffnen", async () => {
      const auth = authOf(a.org, a.user);
      const today = berlinDateIso();
      const later = await tasksApi.createTask(auth, { title: "Später", dueAt: addDaysIso(today, 5) });
      const none = await tasksApi.createTask(auth, { title: "Ohne Datum", dueAt: "" });
      const overdue = await tasksApi.createTask(auth, { title: " Rückruf ", dueAt: addDaysIso(today, -1), patientId: a.patient });
      if (!("id" in later) || !("id" in none) || !("id" in overdue)) throw new Error("Anlegen fehlgeschlagen");

      const list = await tasksApi.listTasks(auth);
      // fällige zuerst, ohne Datum zuletzt
      expect(list.open.map((t) => t.title)).toEqual(["Rückruf", "Später", "Ohne Datum"]);
      expect(list.openTotal).toBe(3);
      expect(list.open[0]).toMatchObject({ dueAt: addDaysIso(today, -1), patient: { id: a.patient, name: "Erika Beispiel" } });
      expect(list.open[2]).toMatchObject({ dueAt: null, patient: null });

      expect(await tasksApi.setTaskDone(auth, overdue.id, true)).toBe(true);
      expect(await tasksApi.setTaskDone(auth, overdue.id, true)).toBe(false); // schon erledigt
      const after = await tasksApi.listTasks(auth);
      expect(after.open.map((t) => t.title)).toEqual(["Später", "Ohne Datum"]);
      expect(after.recentlyDone.map((t) => t.title)).toEqual(["Rückruf"]);
      expect(await tasksApi.setTaskDone(auth, overdue.id, false)).toBe(true);
      expect((await tasksApi.listTasks(auth)).open).toHaveLength(3);
    });

    it("Mandantentrennung: fremde Akte, fremde Aufgabe, fremde Liste", async () => {
      const authA = authOf(a.org, a.user);
      const authB = authOf(b.org, b.user);
      expect(await tasksApi.createTask(authB, { title: "Fremde Akte", patientId: a.patient })).toEqual({ error: "Akte nicht gefunden." });
      const own = await tasksApi.createTask(authA, { title: "Nur Praxis A" });
      if (!("id" in own)) throw new Error(own.error);
      expect(await tasksApi.setTaskDone(authB, own.id, true)).toBe(false);
      expect((await tasksApi.listTasks(authB)).open.map((t) => t.title)).not.toContain("Nur Praxis A");
      expect((await tasksApi.listTasks(authA)).open.map((t) => t.title)).toContain("Nur Praxis A");
      // RLS direkt
      expect((await f.asOrg(b.org, (c) => c.query("select id from tasks where id = $1", [own.id]))).rowCount).toBe(0);
      await expect(f.asOrg(b.org, (c) => c.query("insert into tasks (organization_id, title) values ($1,'fremd')", [a.org]))).rejects.toThrow(/row-level security/);
      // Link auf die Akte einer anderen Praxis lässt auch die Datenbank nicht zu (Trigger tasks_fk_same_org)
      await expect(f.asOrg(b.org, (c) => c.query("insert into tasks (organization_id, title, patient_id) values ($1,'x',$2)", [b.org, a.patient]))).rejects.toThrow();
    });

    it("Rechte und Eingaben", async () => {
      const auth = authOf(a.org, a.user);
      expect(await tasksApi.createTask(auth, { title: "  " })).toEqual({ error: "Bitte einen Titel angeben." });
      expect(await tasksApi.createTask(auth, { title: "x".repeat(141) })).toHaveProperty("error");
      expect(await tasksApi.createTask(auth, { title: "T", dueAt: "2026-02-31" })).toEqual({ error: "Bitte ein gültiges Datum angeben." });
      expect(await tasksApi.createTask(auth, { title: "T", patientId: "keine-uuid" })).toEqual({ error: "Akte nicht gefunden." });
      expect(await tasksApi.setTaskDone(auth, "keine-uuid", true)).toBe(false);

      // Steuerberatung: weder Termine noch Doku schreiben → keine Aufgaben
      const accountant = authOf(a.org, a.user, (p) => p === "invoices.read" || p === "finance.read");
      expect(tasksApi.canManageTasks(accountant)).toBe(false);
      await expect(tasksApi.createTask(accountant, { title: "T" })).rejects.toThrow(/Keine Berechtigung/);
      await expect(tasksApi.setTaskDone(accountant, a.patient, true)).rejects.toThrow(/Keine Berechtigung/);
      // Azubi (Doku ja, Termine nein) darf; ohne patients.read kein Link und kein Name
      const noPatients = authOf(a.org, a.user, (p) => p === "medical.write");
      expect(tasksApi.canManageTasks(noPatients)).toBe(true);
      expect(await tasksApi.createTask(noPatients, { title: "T", patientId: a.patient })).toEqual({ error: "Für den Link zur Akte fehlt dir die Berechtigung." });
      const linked = await tasksApi.createTask(auth, { title: "Mit Akte", patientId: a.patient });
      if (!("id" in linked)) throw new Error(linked.error);
      expect((await tasksApi.listTasks(noPatients)).open.find((t) => t.id === linked.id)?.patient).toBeNull();
    });
  });

  describe("Terminzettel", () => {
    it("nur kommende, nicht abgesagte Termine der Person – ohne Leistung, Titel oder Notiz", async () => {
      const org = await f.org({ phone: "030 555" });
      const user = await f.user(org);
      const p = await f.patient(org, { lastName: "Zettel", firstName: "Anna" });
      const other = await f.patient(org, { lastName: "Andere" });
      await f.pool.query("update organizations set street = 'Hauptstr. 1', zip = '12345', city = 'Musterstadt' where id = $1", [org]);
      const second = await appt(org, p, inDays(40), "confirmed", { homeVisit: true });
      const first = await appt(org, p, inDays(10));
      await appt(org, p, inDays(-3), "planned");
      await appt(org, p, inDays(20), "cancelled");
      await appt(org, p, inDays(25), "done");
      await appt(org, other, inDays(5));
      const auth = authOf(org, user);

      const data = await slip.appointmentSlip(auth, p);
      expect(data?.appointments.map((x) => x.id)).toEqual([first, second]);
      expect(data?.patient).toMatchObject({ firstName: "Anna", lastName: "Zettel" });
      expect(data?.practice).toEqual({ name: "Testpraxis Fuß", street: "Hauptstr. 1", zip: "12345", city: "Musterstadt", phone: "030 555" });
      expect(Object.keys(data!.appointments[0]).sort()).toEqual(["endsAt", "homeVisit", "id", "startsAt"]);
      expect(JSON.stringify(data)).not.toMatch(/Nagelspange|vertraulich/);

      expect((await slip.appointmentSlip(auth, p, second))?.appointments.map((x) => x.id)).toEqual([second]);
      // Termin einer anderen Person über ?termin= → nichts
      const foreignAppt = await appt(org, other, inDays(6));
      expect((await slip.appointmentSlip(auth, p, foreignAppt))?.appointments).toEqual([]);

      // andere Praxis: Person nicht gefunden
      expect(await slip.appointmentSlip(authOf(b.org, b.user), p)).toBeNull();
      expect(await slip.appointmentSlip(auth, "keine-uuid")).toBeNull();
      await expect(slip.appointmentSlip(authOf(org, user, (x) => x !== "patients.read"), p)).rejects.toThrow(/Keine Berechtigung/);
      await expect(slip.appointmentSlip(authOf(org, user, (x) => x !== "appointments.read"), p)).rejects.toThrow(/Keine Berechtigung/);
    });
  });

  describe("Folgetermin nach der Doku", () => {
    const record = (org: string, patient: string, user: string, appointmentId: string | null = null) =>
      f.asOrg(org, async (c) => (await c.query("insert into treatment_records (organization_id, patient_id, author_id, appointment_id, treated_at, hash) values ($1,$2,$3,$4, now(), 'h') returning id", [org, patient, user, appointmentId])).rows[0].id as string);

    it("Datum aus dem Wunsch-Intervall der Akte, sonst 6 Wochen; Vorbelegung aus dem dokumentierten Termin", async () => {
      const org = await f.org();
      const user = await f.user(org);
      const p = await f.patient(org);
      const auth = authOf(org, user);
      const today = berlinDateIso();
      const skip = (iso: string) => {
        const wd = new Date(`${iso}T12:00:00Z`).getUTCDay();
        return wd === 6 ? addDaysIso(iso, 2) : wd === 0 ? addDaysIso(iso, 1) : iso;
      };

      const svc = await f.asOrg(org, async (c) => (await c.query("insert into services (organization_id, code, name, duration_min, price_cents) values ($1,'PB','Behandlung',30,4500) returning id", [org])).rows[0].id as string);
      const done = await appt(org, p, new Date(Date.now() - 3600_000), "done", { therapist: user });
      await f.asOrg(org, (c) => c.query("insert into appointment_services (organization_id, appointment_id, service_id) values ($1,$2,$3)", [org, done, svc]));
      const rec = await record(org, p, user, done);

      const standard = await proposal.followUpProposal(auth, p, rec);
      expect(standard).toMatchObject({ suggestion: { source: "standard", days: 42, date: skip(addDaysIso(today, 42)) }, serviceIds: [svc], therapistId: user, next: null, frequency: null });
      expect(standard?.time).toMatch(/^\d{2}:\d{2}$/);

      await f.asOrg(org, (c) => c.query("update patients set visit_interval_weeks = 4 where id = $1", [p]));
      expect((await proposal.followUpProposal(auth, p, rec))?.suggestion).toEqual({ source: "akte", days: 28, date: skip(addDaysIso(today, 28)) });

      // bereits eingetragener nächster Termin wird gemeldet
      const next = await appt(org, p, inDays(30));
      expect((await proposal.followUpProposal(auth, p, rec))?.next?.id).toBe(next);

      // archivierte Person: kein Vorschlag
      await f.asOrg(org, (c) => c.query("update patients set archived_at = now() where id = $1", [p]));
      expect(await proposal.followUpProposal(auth, p, rec)).toBeNull();
    });

    it("fremde Praxis bzw. falsche Person: kein Vorschlag; Rechte", async () => {
      const rec = await record(a.org, a.patient, a.user);
      expect(await proposal.followUpProposal(authOf(b.org, b.user), a.patient, rec)).toBeNull();
      expect(await proposal.followUpProposal(authOf(b.org, b.user), b.patient, rec)).toBeNull();
      const otherPatient = await f.patient(a.org);
      expect(await proposal.followUpProposal(authOf(a.org, a.user), otherPatient, rec)).toBeNull();
      expect(await proposal.followUpProposal(authOf(a.org, a.user), a.patient, rec)).not.toBeNull();
      await expect(proposal.followUpProposal(authOf(a.org, a.user, (p) => p !== "appointments.write"), a.patient, rec)).rejects.toThrow(/Keine Berechtigung/);
    });
  });
});
