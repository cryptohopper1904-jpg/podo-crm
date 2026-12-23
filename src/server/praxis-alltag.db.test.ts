/**
 * Praxis-Alltag (Migration 0071): Textbausteine (doc_snippets), Aufgaben auf „Heute“, Terminzettel und
 * Folgetermin-Vorschlag – Mandantentrennung und Rechte. Echte DB, erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
// Anmeldung für die ICS-Route; requestMeta braucht das Protokoll (audit)
const session = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuth: async () => session.auth, requestMeta: async () => ({ ip: null, userAgent: null }) }));
import { NextRequest } from "next/server";
import { can as roleCan, type Permission, type Role } from "@/lib/auth/permissions";
import { SNIPPET_BODY_MAX, SNIPPET_LIMIT } from "@/lib/doc-snippets";
import { nextOpenDay } from "@/lib/follow-up-date";
import { TASK_OPEN_LIMIT } from "@/lib/tasks";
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
  /** echte Rolle laut Rollenmatrix */
  const asRole = (org: string, user: string, role: Role) => authOf(org, user, (p) => roleCan(role, p as Permission));
  const auditOf = (org: string, action: string, entityId: string) =>
    f.asOrg(org, async (c) => (await c.query("select entity, user_id, meta from audit_log where organization_id = $1 and action = $2 and entity_id = $3", [org, action, entityId])).rows as { entity: string; user_id: string; meta: unknown }[]);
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

    it("Obergrenze hält auch bei gleichzeitigem Anlegen", async () => {
      const org = await f.org();
      const user = await f.user(org);
      await f.asOrg(org, (c) => c.query("insert into doc_snippets (organization_id, title, body) select $1, 'B' || g, 'Text' from generate_series(1, $2::int) g", [org, SNIPPET_LIMIT - 1]));
      const res = await Promise.all(Array.from({ length: 6 }, (_, i) => snippets.saveDocSnippet(authOf(org, user), { title: `parallel ${i}`, body: "Text" })));
      expect(res.filter((r) => "id" in r)).toHaveLength(1);
      expect(await snippets.listDocSnippets(authOf(org, user))).toHaveLength(SNIPPET_LIMIT);
    });

    it("ändern nur Inhaber:in und Podolog:in; Azubis sehen die Liste, Empfang und Steuerberatung nicht", async () => {
      const org = await f.org();
      const user = await f.user(org);
      const created = await snippets.saveDocSnippet(asRole(org, user, "therapist"), { title: "Praxis", body: "Text" });
      if (!("id" in created)) throw new Error(created.error);
      expect(await snippets.saveDocSnippet(asRole(org, user, "owner"), { id: created.id, title: "Praxis 2", body: "Text" })).toEqual({ id: created.id });

      const trainee = asRole(org, user, "trainee");
      expect(snippets.canEditSnippets(trainee)).toBe(false);
      expect((await snippets.listDocSnippets(trainee)).map((s) => s.title)).toEqual(["Praxis 2"]);
      await expect(snippets.saveDocSnippet(trainee, { title: "Azubi", body: "Text" })).rejects.toThrow(/Keine Berechtigung/);
      await expect(snippets.saveDocSnippet(trainee, { id: created.id, title: "Azubi", body: "Text" })).rejects.toThrow(/Keine Berechtigung/);
      await expect(snippets.deleteDocSnippet(trainee, created.id)).rejects.toThrow(/Keine Berechtigung/);
      for (const role of ["reception", "accountant"] as const) {
        expect(snippets.canEditSnippets(asRole(org, user, role))).toBe(false);
        await expect(snippets.listDocSnippets(asRole(org, user, role))).rejects.toThrow(/Keine Berechtigung/);
      }
      expect((await snippets.listDocSnippets(trainee)).map((s) => s.title)).toEqual(["Praxis 2"]);
    });

    it("CRLF aus dem Browser zählt als ein Zeichen und wird als LF gespeichert", async () => {
      const org = await f.org();
      const auth = authOf(org, await f.user(org));
      // genau an der Grenze: mit CRLF gezählt wäre der Text zu lang
      const lines = "x\r\n".repeat(SNIPPET_BODY_MAX / 2 - 1) + "xx";
      const res = await snippets.saveDocSnippet(auth, { title: "Lang", body: lines });
      if (!("id" in res)) throw new Error(res.error);
      const [s] = await snippets.listDocSnippets(auth);
      expect(s.body).toHaveLength(SNIPPET_BODY_MAX);
      expect(s.body).not.toContain("\r");
      expect(await snippets.saveDocSnippet(auth, { title: "Zu lang", body: `${lines}x` })).toHaveProperty("error");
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
      const noPatients = authOf(a.org, a.user, (p) => p === "medical.write" || p === "medical.read");
      expect(tasksApi.canManageTasks(noPatients)).toBe(true);
      expect(await tasksApi.createTask(noPatients, { title: "T", patientId: a.patient })).toEqual({ error: "Für den Link zur Akte fehlt dir die Berechtigung." });
      const linked = await tasksApi.createTask(auth, { title: "Mit Akte", patientId: a.patient });
      if (!("id" in linked)) throw new Error(linked.error);
      expect((await tasksApi.listTasks(noPatients)).open.find((t) => t.id === linked.id)?.patient).toBeNull();
    });
  });

  describe("Aufgaben: Schutz", () => {
    it("Steuerberatung liest keine Aufgabentitel, die übrigen Rollen schon", async () => {
      const org = await f.org();
      const user = await f.user(org);
      const t = await tasksApi.createTask(authOf(org, user), { title: "Rückruf" });
      if (!("id" in t)) throw new Error(t.error);
      const accountant = asRole(org, user, "accountant");
      expect(tasksApi.canSeeTasks(accountant)).toBe(false);
      expect(await tasksApi.listTasks(accountant)).toEqual({ open: [], openTotal: 0, recentlyDone: [] });
      for (const role of ["owner", "therapist", "reception", "trainee"] as const) expect((await tasksApi.listTasks(asRole(org, user, role))).open.map((x) => x.title)).toEqual(["Rückruf"]);
    });

    it("Hygiene-Aufgaben erscheinen, lassen sich aber weder abhaken noch wieder öffnen", async () => {
      const org = await f.org();
      const auth = authOf(org, await f.user(org));
      const add = (title: string, doneAt: Date | null) =>
        f.asOrg(org, async (c) => (await c.query("insert into tasks (organization_id, title, kind, done_at) values ($1,$2,'hygiene',$3) returning id", [org, title, doneAt])).rows[0].id as string);
      const open = await add("Frist Wartung", null);
      const done = await add("Checkliste", new Date());
      const list = await tasksApi.listTasks(auth);
      expect(list.open).toMatchObject([{ id: open, manual: false }]);
      expect(list.recentlyDone).toEqual([]);
      expect(await tasksApi.setTaskDone(auth, open, true)).toBe(false);
      expect(await tasksApi.setTaskDone(auth, done, false)).toBe(false);
      expect((await f.asOrg(org, (c) => c.query("select id from tasks where done_at is null"))).rows).toEqual([{ id: open }]);
    });

    it("Protokoll ohne Titel für Anlegen, Abhaken und Wiederöffnen", async () => {
      const org = await f.org();
      const user = await f.user(org);
      const auth = authOf(org, user);
      const t = await tasksApi.createTask(auth, { title: "Geheimer Titel" });
      if (!("id" in t)) throw new Error(t.error);
      await tasksApi.setTaskDone(auth, t.id, true);
      await tasksApi.setTaskDone(auth, t.id, false);
      for (const action of ["task.create", "task.done", "task.reopen"]) {
        const rows = await auditOf(org, action, t.id);
        expect(rows, action).toMatchObject([{ entity: "task", user_id: user }]);
        expect(JSON.stringify(rows)).not.toContain("Geheimer Titel");
      }
    });

    it("Obergrenze offener Aufgaben, auch gleichzeitig; Hygiene-Aufgaben zählen nicht mit", async () => {
      const org = await f.org();
      const auth = authOf(org, await f.user(org));
      await f.asOrg(org, async (c) => {
        await c.query("insert into tasks (organization_id, title) select $1, 'A' || g from generate_series(1, $2::int) g", [org, TASK_OPEN_LIMIT - 1]);
        await c.query("insert into tasks (organization_id, title, kind) select $1, 'H' || g, 'hygiene' from generate_series(1, 5) g", [org]);
      });
      const res = await Promise.all(Array.from({ length: 5 }, (_, i) => tasksApi.createTask(auth, { title: `parallel ${i}` })));
      expect(res.filter((r) => "id" in r)).toHaveLength(1);
      expect(res.find((r) => "error" in r)).toMatchObject({ error: expect.stringContaining(String(TASK_OPEN_LIMIT)) });
    });

    it("Datenbank begrenzt die Titellänge nur bei selbst angelegten Aufgaben", async () => {
      const add = (kind: string) => f.asOrg(a.org, (c) => c.query("insert into tasks (organization_id, title, kind, done_at) values ($1, $2, $3, now() - interval '3 days')", [a.org, "x".repeat(141), kind]));
      await expect(add("manual")).rejects.toThrow(/tasks_manual_title_len/);
      await expect(add("hygiene")).resolves.toBeTruthy();
    });
  });

  describe("Terminzettel", () => {
    it("Download der Kalenderdatei steht im Protokoll, ein abgelehnter Aufruf nicht", async () => {
      const { GET } = await import("@/app/api/patients/[id]/termine/route");
      const org = await f.org();
      const user = await f.user(org);
      const p = await f.patient(org, { lastName: "Protokoll" });
      const call = () => GET(new NextRequest(`http://localhost/api/patients/${p}/termine`), { params: Promise.resolve({ id: p }) });
      session.auth = authOf(org, user);
      expect((await call()).status).toBe(404); // kein kommender Termin
      await appt(org, p, inDays(7));
      session.auth = asRole(org, user, "accountant");
      expect((await call()).status).toBe(403);
      expect(await auditOf(org, "appointment.ics", p)).toEqual([]);
      session.auth = authOf(org, user);
      const res = await call();
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("BEGIN:VEVENT");
      expect(await auditOf(org, "appointment.ics", p)).toEqual([{ entity: "patient", user_id: user, meta: { count: 1 } }]);
    });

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
    const record = (org: string, patient: string, user: string, x: { appointment?: string | null; prescription?: string | null; treatedAt?: Date } = {}) =>
      f.asOrg(org, async (c) => (await c.query("insert into treatment_records (organization_id, patient_id, author_id, appointment_id, prescription_id, treated_at, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,gen_random_uuid()::text,'h') returning id", [org, patient, user, x.appointment ?? null, x.prescription ?? null, x.treatedAt ?? new Date()])).rows[0].id as string);

    it("Datum aus dem Wunsch-Intervall der Akte, sonst 6 Wochen; Vorbelegung aus dem dokumentierten Termin", async () => {
      const org = await f.org();
      const user = await f.user(org);
      const p = await f.patient(org);
      const auth = authOf(org, user);
      // fester Zeitpunkt (Mittwoch, 11:00 Uhr Berlin): unabhängig von Tageswechsel und Feiertagen am Testtag
      const now = new Date("2026-03-04T10:00:00Z");
      const today = berlinDateIso(now);
      const day = (iso: string) => nextOpenDay(iso, "BB");

      const svc = await f.asOrg(org, async (c) => (await c.query("insert into services (organization_id, code, name, duration_min, price_cents) values ($1,'PB','Behandlung',30,4500) returning id", [org])).rows[0].id as string);
      const done = await appt(org, p, new Date(now.getTime() - 3600_000), "done", { therapist: user });
      await f.asOrg(org, (c) => c.query("insert into appointment_services (organization_id, appointment_id, service_id) values ($1,$2,$3)", [org, done, svc]));
      const rec = await record(org, p, user, { appointment: done, treatedAt: now });

      const standard = await proposal.followUpProposal(auth, p, rec, now);
      expect(standard).toMatchObject({ suggestion: { source: "standard", days: 42, date: day(addDaysIso(today, 42)) }, serviceIds: [svc], therapistId: user, next: null, frequency: null });
      expect(standard?.time).toBe("10:00");

      await f.asOrg(org, (c) => c.query("update patients set visit_interval_weeks = 4 where id = $1", [p]));
      expect((await proposal.followUpProposal(auth, p, rec, now))?.suggestion).toEqual({ source: "akte", days: 28, date: day(addDaysIso(today, 28)), adjusted: false, past: null });

      // bereits eingetragener nächster Termin wird gemeldet
      const next = await appt(org, p, inDays(30));
      expect((await proposal.followUpProposal(auth, p, rec, now))?.next?.id).toBe(next);

      // archivierte Person: kein Vorschlag
      await f.asOrg(org, (c) => c.query("update patients set archived_at = now() where id = $1", [p]));
      expect(await proposal.followUpProposal(auth, p, rec, now)).toBeNull();
    });

    it("Verordnung: eigene Frequenz, Katalog-Ersatz, Begrenzung des Wunsch-Intervalls, Bereich ausgeblendet", async () => {
      const org = await f.org();
      const user = await f.user(org);
      const p = await f.patient(org);
      const auth = authOf(org, user);
      const now = new Date("2026-03-04T10:00:00Z");
      const vo = (group: string, frequency: string | null) =>
        f.asOrg(org, async (c) => (await c.query("insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units, frequency_per_week) values ($1,$2,'2026-03-02',$3,6,$4) returning id", [org, p, group, frequency])).rows[0].id as string);
      const recordFor = async (group: string, frequency: string | null) => record(org, p, user, { prescription: await vo(group, frequency), treatedAt: now });
      const interval = (weeks: number | null) => f.asOrg(org, (c) => c.query("update patients set visit_interval_weeks = $2 where id = $1", [p, weeks]));

      const own = await recordFor("DF", "alle 3 Wochen");
      const catalog = await recordFor("DF", " ");
      const optional = await recordFor("UI1", "alle 3 Wochen");

      // ohne Wunsch-Intervall: eigene Frequenz bzw. Katalog-Frequenz (frühester Abstand)
      expect(await proposal.followUpProposal(auth, p, own, now)).toMatchObject({ frequency: "alle 3 Wochen", suggestion: { source: "verordnung", days: 21, date: "2026-03-25" } });
      expect(await proposal.followUpProposal(auth, p, catalog, now)).toMatchObject({ frequency: "1x alle 4-6 Wochen", suggestion: { source: "verordnung", days: 28, date: "2026-04-01" } });

      // Wunsch-Intervall außerhalb der bindenden Frequenz → angepasst; UI1 nicht bindend → bleibt
      await interval(8);
      expect(await proposal.followUpProposal(auth, p, catalog, now)).toMatchObject({ frequency: "1x alle 4-6 Wochen", suggestion: { source: "akte", days: 42, date: "2026-04-15", adjusted: true } });
      expect(await proposal.followUpProposal(auth, p, optional, now)).toMatchObject({ frequency: null, suggestion: { source: "akte", days: 56, adjusted: false } });

      // Praxis ohne Kassenzulassung: Verordnung bleibt außen vor
      const privateAuth = { ...(auth as object), organization: { id: org, name: "Testpraxis Fuß", state: "BB", billingMode: "private_only" } } as never;
      expect(await proposal.followUpProposal(privateAuth, p, catalog, now)).toMatchObject({ frequency: null, suggestion: { source: "akte", days: 56, adjusted: false } });
      await interval(null);
      expect(await proposal.followUpProposal(privateAuth, p, own, now)).toMatchObject({ frequency: null, suggestion: { source: "standard", days: 42 } });
    });

    it("nachgetragene Behandlung: vergangenes Datum wird auf den nächsten offenen Tag gesetzt", async () => {
      const org = await f.org();
      const user = await f.user(org);
      const p = await f.patient(org);
      const rec = await record(org, p, user, { treatedAt: new Date("2026-03-04T10:00:00Z") });
      // 6 Wochen → 15.04.2026; „heute“ ist der 1. Weihnachtstag (Freitag) → Montag, 28.12.
      expect((await proposal.followUpProposal(authOf(org, user), p, rec, new Date("2026-12-25T10:00:00Z")))?.suggestion).toMatchObject({ date: "2026-12-28", past: "2026-04-15" });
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
