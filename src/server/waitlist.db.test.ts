/**
 * Warteliste & Patientenportal-Buchung gegen PostgreSQL:
 *  - Absage → passende Einträge bekommen ein Angebot (nur mit Einwilligung), ohne Einwilligung → Vorschlag im Posteingang
 *  - wer zuerst annimmt, bekommt den Termin (parallel: genau eine Annahme), alle anderen „schon vergeben“
 *  - Portal-Buchung hängt an die Akte der Person, parallele Buchungen derselben Zeit → genau eine
 *  - Verschieben bis 24 h vorher (alter Termin abgesagt, neuer angelegt)
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { hashPortalToken, newPortalToken } from "@/lib/portal";
import { holidayOn } from "@/lib/holidays";
import { berlinDateIso, berlinToUtc } from "@/lib/format";
import type { MessagingPort } from "@/integrations/types";
import { fixtures, insertLegacy, TEST_DB } from "./__tests__/db-fixtures";

/** nächster Werktag (Di–Do) mindestens `minDays` Tage in der Zukunft (Berliner Datum) */
function futureWeekday(minDays: number) {
  let t = Date.now() + minDays * 86400_000;
  for (;;) {
    const iso = berlinDateIso(new Date(t));
    const wd = new Date(`${iso}T12:00:00Z`).getUTCDay();
    if (wd >= 2 && wd <= 4 && !holidayOn(iso, "BB")) return iso;
    t += 86400_000;
  }
}

(TEST_DB ? describe : describe.skip)("Warteliste & Portal-Buchung (DB)", () => {
  const f = fixtures(TEST_DB!);
  let wl: typeof import("./waitlist");
  let pb: typeof import("./portal-booking");
  const sent: { to: string; body: string }[] = [];
  const port: MessagingPort = {
    provider: "email_imap",
    isMock: true,
    async send(m: { to: string; body: string }) {
      sent.push({ to: m.to, body: m.body });
      return { externalId: `mock-${sent.length}` };
    },
    parseInbound: () => [],
  } as unknown as MessagingPort;
  const deps = { getPort: async () => port, baseUrl: "https://praxis.test" };

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    wl = await import("./waitlist");
    pb = await import("./portal-booking");
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  async function service(org: string, code = "PK", durationMin = 40) {
    return (await f.asOrg(org, (c) => c.query("insert into services (organization_id, code, name, price_cents, duration_min, category) values ($1,$2,$3,4500,$4,'treatment') returning id", [org, code, `Leistung ${code}`, durationMin]))).rows[0].id as string;
  }
  async function appt(org: string, patientId: string | null, start: Date, min: number, status = "planned", serviceId?: string) {
    return f.asOrg(org, async (c) => {
      const id = (await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status, source) values ($1,$2,$3,$4,$5,'manual') returning id", [org, patientId, start, new Date(start.getTime() + min * 60_000), status])).rows[0].id as string;
      if (serviceId) await c.query("insert into appointment_services (organization_id, appointment_id, service_id) values ($1,$2,$3)", [org, id, serviceId]);
      return id;
    });
  }
  type Wish = { serviceIds?: string[]; weekdays?: number[]; dayparts?: string[] } | string | null;
  /** Wartelisten-Eintrag: Objekt → strukturierte Spalten, Text → Altbestand (Freitext in „wishes“) */
  async function waitFor(org: string, patientId: string, wish: Wish, ageDays: number) {
    const w = typeof wish === "object" && wish ? wish : {};
    await f.asOrg(org, (c) =>
      c.query(
        "insert into waitlist (organization_id, patient_id, wishes, service_ids, weekdays, dayparts, created_at) values ($1,$2,$3,$4,$5,$6, now() - ($7 || ' days')::interval)",
        [org, patientId, typeof wish === "string" ? wish : null, w.serviceIds ?? [], w.weekdays ?? [], w.dayparts ?? [], String(ageDays)],
      ),
    );
  }
  async function portalLink(org: string, patientId: string) {
    const token = newPortalToken();
    const r = await f.pool.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,'portal',$3, now() + interval '1 day') returning id, organization_id, patient_id, purpose, expires_at, revoked_at", [org, patientId, hashPortalToken(token)]);
    const l = r.rows[0];
    return { id: l.id as string, organizationId: org, patientId, purpose: "portal", expiresAt: new Date(l.expires_at), revokedAt: null };
  }
  /** Token aus der (Mock-)Nachricht an eine Adresse – das Ergebnis von offerFreedSlot enthält keine Links */
  const tokenFor = (to: string) => sent.filter((m) => m.to === to).pop()!.body.match(/\/portal\/angebot\/([A-Za-z0-9_-]+)/)![1];

  it("Eintragen hält den Wunsch nach einer Nachricht fest; ohne Wunsch nur Anruf-Vorschlag, Altbestand (nicht festgehalten) unverändert", async () => {
    const org = await f.org();
    const user = await f.user(org);
    const { can } = await import("@/lib/auth/permissions");
    const auth = { user: { id: user }, organization: { id: org }, role: "owner", can: (x: Parameters<typeof can>[1]) => can("owner", x), readOnly: false } as unknown as Parameters<typeof wl.addWaitlistEntry>[0];
    const [yes, no, before] = [await f.patient(org, { firstName: "Ja", email: "ja@example.org" }), await f.patient(org, { firstName: "Nein", email: "nein@example.org" }), await f.patient(org, { firstName: "Alt", email: "alt@example.org" })];
    for (const p of [yes, no, before]) await f.consent(org, p, "email_reminders");
    await wl.addWaitlistEntry(auth, yes, {}, true);
    await wl.addWaitlistEntry(auth, no, {}, false);
    await waitFor(org, before, null, 3);
    expect(Object.fromEntries((await wl.waitlistOverview(auth)).map((e) => [e.patientId, e.notifyWanted]))).toEqual({ [yes]: true, [no]: false, [before]: null });
    const id = await appt(org, null, berlinToUtc(futureWeekday(3), "10:00"), 40, "cancelled");
    sent.length = 0;
    expect(await wl.offerFreedSlot(org, id, deps)).toMatchObject({ offered: 2, manual: 1 });
    expect(sent.map((s) => s.to).sort()).toEqual(["alt@example.org", "ja@example.org"]);
    const call = (await f.asOrg(org, (c) => c.query("select patient_id, body from messages where organization_id=$1 and status='suggested'", [org]))).rows;
    expect(call).toHaveLength(1);
    expect(call[0].patient_id).toBe(no);
  });

  it("Absage → Angebot an passende Personen mit Einwilligung; erste Annahme gewinnt, andere „schon vergeben“", async () => {
    const org = await f.org();
    const pk = await service(org, "PK");
    const fp = await service(org, "FP");
    const day = futureWeekday(3);
    const start = berlinToUtc(day, "10:00");
    const owner = await f.patient(org, { firstName: "Absagend" });
    const a = await f.patient(org, { firstName: "Anna", email: "anna@example.org", preferredChannel: "email" });
    const b = await f.patient(org, { firstName: "Bernd", email: "bernd@example.org", preferredChannel: "email" });
    const noConsent = await f.patient(org, { firstName: "Carla", lastName: "Ohne", phoneMobile: "0151 2222222" });
    const wrongTime = await f.patient(org, { firstName: "Dora", email: "dora@example.org" });
    const wrongService = await f.patient(org, { firstName: "Emil", email: "emil@example.org" });
    for (const p of [a, b, wrongTime, wrongService]) await f.consent(org, p, "email_reminders");
    await waitFor(org, b, { dayparts: ["morning"] }, 5);
    await waitFor(org, a, { serviceIds: [pk] }, 10);
    await waitFor(org, noConsent, null, 7);
    await waitFor(org, wrongTime, { dayparts: ["evening"] }, 20);
    await waitFor(org, wrongService, { serviceIds: [fp] }, 20);
    await waitFor(org, owner, null, 30); // die absagende Person selbst bekommt kein Angebot

    const id = await appt(org, owner, start, 40, "planned", pk);
    // noch nicht abgesagt → nichts
    expect((await wl.offerFreedSlot(org, id, deps)).skipped).toBe("not_cancelled");
    await f.asOrg(org, (c) => c.query("update appointments set status='cancelled' where id=$1", [id]));
    sent.length = 0;
    const r = await wl.offerFreedSlot(org, id, deps);
    expect(r.offered).toBe(2);
    expect(r.manual).toBe(1);
    expect(r).not.toHaveProperty("urls"); // keine Tokens im Rückgabewert
    expect(sent.map((s) => s.to).sort()).toEqual(["anna@example.org", "bernd@example.org"]);
    expect(sent[0].body).toContain("https://praxis.test/portal/angebot/");
    // erneuter Aufruf: niemand doppelt
    expect((await wl.offerFreedSlot(org, id, deps)).offered).toBe(0);
    // Posteingang: Angebotsübersicht + Anruf-Vorschlag; im Verlauf kein Klartext-Link
    const inbox = (await f.asOrg(org, (c) => c.query("select subject, body, status, direction, patient_id from messages where organization_id=$1 order by received_at", [org]))).rows;
    const summary = inbox.find((m) => m.subject.startsWith("Warteliste: freier Termin"));
    expect(summary?.body).not.toContain("Carla");
    // Testmodus: nichts wurde wirklich verschickt – das steht auch so da
    expect(summary?.body).toContain("Testmodus, nicht versendet: ");
    expect(summary?.body).not.toMatch(/verschickt|wurde der Warteliste angeboten/);
    expect(summary?.body).toContain("1 passende Person(en) ohne Einwilligung");
    // Anruf-Vorschlag an der Akte – ohne Telefonnummer als Kopie
    const call = inbox.find((m) => m.subject.startsWith("Warteliste: bitte anrufen"));
    expect(call?.patient_id).toBe(noConsent);
    expect(call?.status).toBe("suggested");
    expect(call?.body).toContain("Carla Ohne");
    expect(call?.body).not.toContain("2222222");
    // Link ↔ freier Termin direkt am Link
    const links = (await f.pool.query("select appointment_id from patient_links where organization_id=$1 and purpose='waitlist_offer'", [org])).rows;
    expect(links.map((x) => x.appointment_id)).toEqual([id, id]);
    expect(inbox.filter((m) => m.direction === "outbound").every((m) => !m.body.includes("/portal/angebot/"))).toBe(true);

    // Anzeige öffnet nichts; dann parallele Annahme → genau einer gewinnt
    const [ta, tb] = ["anna@example.org", "bernd@example.org"].map(tokenFor);
    expect((await wl.loadOffer(ta)).state).toBe("valid");
    const results = await Promise.all([wl.acceptOffer(ta), wl.acceptOffer(tb)]);
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    const loser = results.find((x) => !x.ok)!;
    expect(!loser.ok && loser.state).toBe("taken");
    expect(!loser.ok && loser.error).toMatch(/schon vergeben/);
    const booked = (await f.asOrg(org, (c) => c.query("select patient_id, status, starts_at, source from appointments where organization_id=$1 and status <> 'cancelled'", [org]))).rows;
    expect(booked).toHaveLength(1);
    expect(booked[0].source).toBe("portal");
    expect([a, b]).toContain(booked[0].patient_id);
    expect(new Date(booked[0].starts_at).getTime()).toBe(start.getTime());
    // Verlierer-Link zeigt „schon vergeben“, Gewinner „angenommen“, Wartelisten-Eintrag erledigt
    const winnerToken = results[0].ok ? ta : tb;
    const loserToken = results[0].ok ? tb : ta;
    expect((await wl.loadOffer(loserToken)).state).toBe("taken");
    expect((await wl.loadOffer(winnerToken)).state).toBe("accepted");
    expect((await wl.acceptOffer(winnerToken)).ok).toBe(false);
    const open = (await f.asOrg(org, (c) => c.query("select count(*)::int n from waitlist where patient_id=$1 and resolved_at is null", [booked[0].patient_id]))).rows[0].n;
    expect(open).toBe(0);
    expect((await wl.loadOffer(newPortalToken())).state).toBe("invalid");
  });

  it("Versand gelungen, Speichern danach gescheitert oder Ausgang unklar → Link bleibt gültig, Angebot gilt nicht als fehlgeschlagen", async () => {
    const { DeliveryUnclearError } = await import("@/integrations/errors");
    const cases = [
      // NUL-Zeichen in der Kennung: Verlauf und Versandnachweis lassen sich nicht speichern
      { key: "speichern", send: async () => ({ externalId: "x\u0000" }), valid: "valid", status: "unclear", summary: "Angebot verschickt an", offered: 1 },
      { key: "unklar", send: async () => Promise.reject(new DeliveryUnclearError("Zeitüberschreitung")), valid: "valid", status: "unclear", summary: "Versand unklar", offered: 0 },
      { key: "abgelehnt", send: async () => Promise.reject(new Error("Adresse abgelehnt")), valid: "invalid", status: "failed", summary: "Versand fehlgeschlagen", offered: 0 },
    ];
    for (const c of cases) {
      const org = await f.org();
      const owner = await f.patient(org, { firstName: "Absagend" });
      const p = await f.patient(org, { firstName: "Anna", email: `${c.key}@example.org`, preferredChannel: "email" });
      await f.consent(org, p, "email_reminders");
      await waitFor(org, p, null, 5);
      const id = await appt(org, owner, berlinToUtc(futureWeekday(3), "10:00"), 40, "cancelled");
      let body = "";
      const failing = { ...port, isMock: false, send: async (m: { body: string }) => ((body = m.body), c.send()) } as unknown as MessagingPort;
      const res = await wl.offerFreedSlot(org, id, { ...deps, getPort: async () => failing });
      expect(res.offered, c.key).toBe(c.offered);
      const token = body.match(/\/portal\/angebot\/([A-Za-z0-9_-]+)/)![1];
      const state = (await wl.loadOffer(token)).state;
      if (c.valid === "valid") expect(state, c.key).toBe("valid");
      else expect(state, c.key).not.toBe("valid");
      const rows = await f.asOrg(org, async (q) => ({
        log: (await q.query("select status from reminder_log where organization_id=$1", [org])).rows,
        inbox: (await q.query("select body from messages where organization_id=$1 and direction='inbound'", [org])).rows,
      }));
      expect(rows.log, c.key).toEqual([{ status: c.status }]);
      expect(rows.inbox[0].body, c.key).toContain(c.summary);
      if (c.key === "abgelehnt") expect(rows.inbox[0].body).toMatch(/Grund: .+ Bitte ruf diese Personen an\./);
    }
  });

  it("Posteingang: echter Versand → „Angebot verschickt an“; nur Anruf-Vorschläge → kein „angeboten“", async () => {
    const org = await f.org();
    const pk = await service(org, "PK");
    const a = await f.patient(org, { firstName: "Anna", email: "anna@example.org", preferredChannel: "email" });
    await f.consent(org, a, "email_reminders");
    await waitFor(org, a, null, 5);
    const first = await appt(org, null, berlinToUtc(futureWeekday(3), "10:00"), 40, "cancelled", pk);
    await wl.offerFreedSlot(org, first, { ...deps, getPort: async () => ({ ...port, isMock: false }) as MessagingPort });
    const summaries = async () =>
      (await f.asOrg(org, (c) => c.query("select body from messages where organization_id=$1 and subject like 'Warteliste: freier Termin%' order by received_at", [org]))).rows.map((r) => r.body as string);
    expect((await summaries())[0]).toMatch(/wurde der Warteliste angeboten[\s\S]*Angebot verschickt an: Anna/);
    expect((await summaries())[0]).not.toContain("Testmodus");

    const org2 = await f.org();
    const only = await f.patient(org2, { firstName: "Carla", phoneMobile: "0151 2222222" });
    await waitFor(org2, only, null, 5);
    await wl.offerFreedSlot(org2, await appt(org2, null, berlinToUtc(futureWeekday(3), "10:00"), 40, "cancelled", await service(org2, "PK")), deps);
    const body = (await f.asOrg(org2, (c) => c.query("select body from messages where organization_id=$1 and subject like 'Warteliste: freier Termin%'", [org2]))).rows[0].body as string;
    expect(body).toContain("1 passende Person(en) ohne Einwilligung");
    expect(body).not.toContain("angeboten");
  });

  it("Annahme übernimmt die Behandler:in nur, wenn sie weiterhin einen eigenen Kalender hat", async () => {
    const org = await f.org();
    for (const [role, keep, hour] of [["therapist", true, "09:00"], ["reception", false, "15:00"]] as const) {
      const u = await f.user();
      await f.pool.query("insert into memberships (organization_id, user_id, role) values ($1,$2,$3)", [org, u, role]);
      const email = `tp-${role}@example.org`;
      const p = await f.patient(org, { email, preferredChannel: "email" });
      await f.consent(org, p, "email_reminders");
      await waitFor(org, p, null, 1);
      const id = await appt(org, null, berlinToUtc(futureWeekday(5), hour), 30, "cancelled");
      await f.asOrg(org, (c) => c.query("update appointments set therapist_id = $2 where id = $1", [id, u]));
      expect((await wl.offerFreedSlot(org, id, deps)).offered).toBe(1);
      expect((await wl.acceptOffer(tokenFor(email))).ok).toBe(true);
      const [row] = (await f.asOrg(org, (c) => c.query("select therapist_id from appointments where organization_id=$1 and patient_id=$2 and status='planned'", [org, p]))).rows;
      expect(row.therapist_id).toBe(keep ? u : null);
    }
  });

  it("Praxis bucht die Zeit selbst → offenes Angebot ist „schon vergeben“", async () => {
    const org = await f.org();
    const start = berlinToUtc(futureWeekday(4), "14:00");
    const p = await f.patient(org, { email: "p@example.org", preferredChannel: "email" });
    await f.consent(org, p, "email_reminders");
    await waitFor(org, p, null, 1);
    const id = await appt(org, null, start, 30, "cancelled");
    const r = await wl.offerFreedSlot(org, id, deps);
    expect(r.offered).toBe(1);
    await appt(org, null, start, 30, "planned");
    const t = tokenFor("p@example.org");
    expect((await wl.loadOffer(t)).state).toBe("taken");
    const acc = await wl.acceptOffer(t);
    expect(!acc.ok && acc.state).toBe("taken");
  });

  it("Portal-Buchung: an die eigene Akte, parallele Buchung derselben Zeit → genau eine", async () => {
    const org = await f.org();
    const pk = await service(org, "PK", 40);
    const me = await f.patient(org, { firstName: "Ich" });
    const other = await f.patient(org, { firstName: "Andere" });
    const day = futureWeekday(5);
    const l1 = await portalLink(org, me);
    const opts = await pb.portalBookingOptions(l1);
    expect(opts?.blocked).toBeNull();
    expect(opts?.services.map((s) => s.id)).toEqual([pk]);
    expect(opts?.days.length).toBeGreaterThan(20); // ~6 Wochen Werktage
    const slot = opts!.days.find((d) => d.date === day)!.slots[40][0];
    const l2 = await portalLink(org, other);
    const res = await Promise.all([pb.bookPortalAppointment(l1, { serviceId: pk, startsAt: slot }), pb.bookPortalAppointment(l2, { serviceId: pk, startsAt: slot })]);
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    const rows = (await f.asOrg(org, (c) => c.query("select patient_id, status, source, external_id from appointments where organization_id=$1", [org]))).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("planned");
    expect(rows[0].external_id).toMatch(/^portal:/);
    expect(rows[0].source).toBe("portal");
    // nicht freigegebene Zeit / außerhalb der Öffnungszeit
    expect((await pb.bookPortalAppointment(l1, { serviceId: pk, startsAt: berlinToUtc(day, "21:00").toISOString() })).ok).toBe(false);
    const inbox = (await f.asOrg(org, (c) => c.query("select subject from messages where organization_id=$1", [org]))).rows;
    expect(inbox.map((m) => m.subject)).toContain("Neue Buchung über das Patientenportal");
  });

  it("Tageslimit und Vorlaufzeit aus den Einstellungen", async () => {
    const org = await f.org({ settings: { onlineBooking: { maxPerDay: 1, leadHours: 24 * 3 } } });
    const pk = await service(org, "PK", 30);
    const me = await f.patient(org);
    const l = await portalLink(org, me);
    const opts = (await pb.portalBookingOptions(l))!;
    const first = opts.days.flatMap((d) => d.slots[30])[0];
    expect(new Date(first).getTime()).toBeGreaterThanOrEqual(Date.now() + 72 * 3600_000 - 60_000);
    const day = opts.days.find((d) => d.slots[30].length >= 2)!;
    expect((await pb.bookPortalAppointment(l, { serviceId: pk, startsAt: day.slots[30][0] })).ok).toBe(true);
    const second = await pb.bookPortalAppointment(l, { serviceId: pk, startsAt: day.slots[30][day.slots[30].length - 1] });
    expect(second.ok).toBe(false);
  });

  it("Verschieben: bis 24 h vorher, alter Termin abgesagt, neuer mit gleichen Leistungen", async () => {
    const org = await f.org();
    const pk = await service(org, "PK", 40);
    const me = await f.patient(org);
    const l = await portalLink(org, me);
    const oldStart = berlinToUtc(futureWeekday(6), "09:00");
    const id = await appt(org, me, oldStart, 40, "confirmed", pk);
    const opts = (await pb.portalBookingOptions(l, { rescheduleId: id }))!;
    expect(opts.reschedule?.durationMin).toBe(40);
    const target = opts.days.flatMap((d) => d.slots[40]).find((s) => new Date(s).getTime() > oldStart.getTime() + 86400_000)!;
    const r = await pb.reschedulePortalAppointment(l, { appointmentId: id, startsAt: target });
    expect(r.ok).toBe(true);
    const rows = (await f.asOrg(org, (c) => c.query("select a.id, a.status, a.starts_at, (select count(*)::int from appointment_services s where s.appointment_id=a.id) n from appointments a where a.organization_id=$1 order by a.created_at", [org]))).rows;
    expect(rows.map((x) => x.status)).toEqual(["cancelled", "planned"]);
    expect(rows[1].n).toBe(1);
    // zu kurzfristig (< 24 h) → abgelehnt
    const soon = await appt(org, me, new Date(Date.now() + 5 * 3600_000), 40, "planned", pk);
    const late = await pb.reschedulePortalAppointment(l, { appointmentId: soon, startsAt: target });
    expect(late.ok).toBe(false);
    // fremder Termin → abgelehnt
    const foreign = await appt(org, await f.patient(org), berlinToUtc(futureWeekday(8), "09:00"), 40, "planned", pk);
    expect((await pb.reschedulePortalAppointment(l, { appointmentId: foreign, startsAt: target })).ok).toBe(false);
  });

  it("Portal beachtet die Sperren der Praxis: Doctolib/Kalender-Abo, abgerechnet, Anzahlung → nicht verschieben (L-7)", async () => {
    const org = await f.org();
    const pk = await service(org, "PK", 40);
    const me = await f.patient(org);
    const l = await portalLink(org, me);
    const mk = async (dayOffset: number, source: string | null) => {
      const id = await appt(org, me, berlinToUtc(futureWeekday(dayOffset), "09:00"), 40, "confirmed", pk);
      if (source) await f.asOrg(org, (c) => c.query("update appointments set source = $2 where id = $1", [id, source]));
      return id;
    };
    const doctolib = await mk(6, "doctolib");
    const extern = await mk(7, "extern");
    const deposit = await mk(8, null);
    await f.asOrg(org, async (c) => {
      const inv = (await c.query("insert into invoices (organization_id, patient_id, status, kind) values ($1,$2,'draft','deposit') returning id", [org, me])).rows[0].id;
      await c.query("insert into invoice_lines (organization_id, invoice_id, appointment_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1,$2,$3,'Anzahlung',2000,2000,0,1)", [org, inv, deposit]);
      await c.query("update invoices set status='issued', number=$2, issued_at=current_date, due_at=current_date, total_cents=2000, net_cents=2000 where id=$1", [inv, `AZ${Math.random().toString(36).slice(2, 8)}`]);
    });
    const free = await mk(9, null);
    const target = (await pb.portalBookingOptions(l, { rescheduleId: free }))!.days.flatMap((d) => d.slots[40]).find((s) => new Date(s).getTime() > berlinToUtc(futureWeekday(12), "00:00").getTime())!;
    expect(target).toBeTruthy();
    for (const id of [doctolib, extern, deposit]) {
      const opts = (await pb.portalBookingOptions(l, { rescheduleId: id }))!;
      expect(opts.blocked).toMatch(/Bitte rufen Sie die Praxis an: 030 1234567/);
      expect(opts.days).toEqual([]);
      const r = await pb.reschedulePortalAppointment(l, { appointmentId: id, startsAt: target });
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/kann online nicht .* Bitte rufen Sie die Praxis an/), phone: "030 1234567" });
    }
    const rows = (await f.asOrg(org, (c) => c.query("select status from appointments where organization_id=$1", [org]))).rows;
    expect(rows.map((x) => x.status)).toEqual(["confirmed", "confirmed", "confirmed", "confirmed"]);
    // Gegenprobe: gewöhnlicher Termin lässt sich weiter verschieben
    expect((await pb.reschedulePortalAppointment(l, { appointmentId: free, startsAt: target })).ok).toBe(true);
  });

  it("Verschieben: Behandler:in bleibt nur, wenn sie aktiv im Kalender der Praxis ist (Altdaten: Person außerhalb der Praxis)", async (ctx) => {
    const org = await f.org();
    const pk = await service(org, "PK", 40);
    const me = await f.patient(org);
    const l = await portalLink(org, me);
    const therapist = await f.user(org, "therapist");
    const other = await f.org();
    const stranger = await f.user(other, "therapist");
    // Altbestand nachstellen braucht einen Superuser (Trigger aus)
    if (!(await insertLegacy("select 1", []))) ctx.skip();
    const move = async (therapistId: string, legacy: boolean, weekday: number) => {
      const start = berlinToUtc(futureWeekday(weekday), "09:00");
      const id = await appt(org, me, start, 40, "confirmed", pk);
      if (legacy) {
        // Altbestand vor dem Trigger podo_user_in_org: Termin zeigt auf eine Person einer anderen Praxis
        await insertLegacy("update appointments set therapist_id = $2 where id = $1", [id, therapistId]);
      } else {
        await f.asOrg(org, (c) => c.query("update appointments set therapist_id = $2 where id = $1", [id, therapistId]));
      }
      const opts = (await pb.portalBookingOptions(l, { rescheduleId: id }))!;
      const target = opts.days.flatMap((d) => d.slots[40]).find((x) => new Date(x).getTime() > start.getTime() + 86400_000)!;
      const r = await pb.reschedulePortalAppointment(l, { appointmentId: id, startsAt: target });
      expect(r.ok).toBe(true);
      return (await f.asOrg(org, (c) => c.query("select therapist_id, notes from appointments where organization_id = $1 and status = 'planned' and starts_at = $2", [org, target]))).rows[0] as {
        therapist_id: string | null;
        notes: string;
      };
    };
    const kept = await move(therapist, false, 6);
    expect(kept.therapist_id).toBe(therapist);
    expect(kept.notes).not.toMatch(/neu zuordnen/);
    // Praxis sieht im Termin, dass die Zuordnung fehlt
    const dropped = await move(stranger, true, 9);
    expect(dropped.therapist_id).toBeNull();
    expect(dropped.notes).toMatch(/Behandler:in nicht mehr verfügbar – bitte neu zuordnen\./);
  });

  it("Regression: Ursprungstermin wird reaktiviert/verschoben → Annahme vergibt ihn nicht doppelt", async () => {
    const org = await f.org();
    const start = berlinToUtc(futureWeekday(4), "11:00");
    const p = await f.patient(org, { email: "re@example.org", preferredChannel: "email" });
    await f.consent(org, p, "email_reminders");
    await waitFor(org, p, null, 1);
    const owner = await f.patient(org);
    const id = await appt(org, owner, start, 30, "cancelled");
    expect((await wl.offerFreedSlot(org, id, deps)).offered).toBe(1);
    const t = tokenFor("re@example.org");
    // Praxis reaktiviert den abgesagten Termin, bevor jemand annimmt
    await f.asOrg(org, (c) => c.query("update appointments set status='planned' where id=$1", [id]));
    const acc = await wl.acceptOffer(t);
    expect(!acc.ok && acc.state).toBe("taken");
    const active = (await f.asOrg(org, (c) => c.query("select count(*)::int n from appointments where organization_id=$1 and status <> 'cancelled'", [org]))).rows[0].n;
    expect(active).toBe(1);
  });

  it("Regression: ohne HTTPS-Basis-URL keine Angebots-Links", async () => {
    expect(wl.offerBaseUrl("http://praxis.example.org")).toBeNull();
    expect(wl.offerBaseUrl("")).toBeNull();
    expect(wl.offerBaseUrl("https://user:pw@praxis.example.org")).toBeNull();
    expect(wl.offerBaseUrl("https://praxis.example.org/")).toBe("https://praxis.example.org");
    expect(wl.offerBaseUrl("http://localhost:3117")).toBe("http://localhost:3117");
    const org = await f.org();
    const p = await f.patient(org, { email: "x@example.org", preferredChannel: "email" });
    await f.consent(org, p, "email_reminders");
    await waitFor(org, p, null, 1);
    const id = await appt(org, null, berlinToUtc(futureWeekday(4), "15:00"), 30, "cancelled");
    expect((await wl.offerFreedSlot(org, id, { ...deps, baseUrl: "http://praxis.example.org" })).skipped).toBe("no_https_url");
    const n = (await f.pool.query("select count(*)::int n from patient_links where organization_id=$1", [org])).rows[0].n;
    expect(n).toBe(0);
  });

  it("AppSec L1: Portal-Buchung, Verschieben und Wartelisten-Angebot gesperrt bei abgelaufener Testphase bzw. beantragter Löschung", async () => {
    for (const block of ["update organizations set plan = 'trial', subscription_status = 'trialing', trial_ends_at = now() - interval '1 day' where id = $1", "update organizations set deletion_requested_at = now() where id = $1"]) {
      const org = await f.org();
      const pk = await service(org, "PK", 40);
      const me = await f.patient(org, { firstName: "Ich", email: `l1-${org}@example.org`, preferredChannel: "email" });
      await f.consent(org, me, "email_reminders");
      const l = await portalLink(org, me);
      const day = futureWeekday(5);
      const slot = (await pb.portalBookingOptions(l))!.days.find((d) => d.date === day)!.slots[40][0];
      const mine = await appt(org, me, berlinToUtc(futureWeekday(8), "10:00"), 40, "planned", pk);
      // Angebot vorher verschicken (Praxis war noch aktiv)
      await waitFor(org, me, null, 1);
      const freed = await appt(org, null, berlinToUtc(futureWeekday(6), "15:00"), 40, "cancelled");
      expect((await wl.offerFreedSlot(org, freed, deps)).offered).toBe(1);
      const token = tokenFor(`l1-${org}@example.org`);

      await f.pool.query(block, [org]);
      const opts = await pb.portalBookingOptions(l);
      expect(opts?.blocked).toBe("Die Online-Buchung ist derzeit nicht verfügbar.");
      expect(opts?.days).toEqual([]);
      expect((await pb.bookPortalAppointment(l, { serviceId: pk, startsAt: slot })).ok).toBe(false);
      expect((await pb.reschedulePortalAppointment(l, { appointmentId: mine, startsAt: slot })).ok).toBe(false);
      expect((await wl.loadOffer(token)).state).toBe("expired");
      const acc = await wl.acceptOffer(token);
      expect(!acc.ok && acc.state).toBe("expired");
      const booked = (await f.asOrg(org, (c) => c.query("select count(*)::int n from appointments where organization_id=$1 and status='planned' and id <> $2", [org, mine]))).rows[0].n;
      expect(booked).toBe(0);
    }
  });

  it("kein E-Mail-Konto: Anruf-Vorschlag mit Grund statt Fehlversand; Vorschau zählt gleich", async () => {
    const org = await f.org();
    const p = await f.patient(org, { firstName: "Olga", lastName: "Ohnepostfach", email: "olga@example.org", phoneMobile: "0151 4444444", preferredChannel: "email" });
    await f.consent(org, p, "email_reminders");
    // SMS erlaubt, aber nur im Testmodus: zählt nicht als eingerichtet
    await f.consent(org, p, "sms_reminders");
    await f.asOrg(org, (c) => c.query("insert into integration_connections (organization_id, provider, status) values ($1,'sms','mock')", [org]));
    await waitFor(org, p, null, 3);
    const auth = { organization: { id: org }, user: { id: "x", name: "Test" }, support: null, can: () => true } as never;
    const bodies = async () => (await f.asOrg(org, (c) => c.query("select body from messages where organization_id = $1", [org]))).rows.map((r) => r.body as string).join("\n");
    const freed = await appt(org, null, berlinToUtc(futureWeekday(4), "10:00"), 40, "cancelled");
    vi.stubEnv("INTEGRATIONS_MODE", "");
    vi.stubEnv("SMTP_URL", "smtps://u:p@mail.example:465");
    vi.stubEnv("SMTP_FROM", "noreply@example.org");
    vi.stubEnv("PATIENT_MAIL_VIA_PLATFORM", "");
    try {
      expect(await wl.previewFreedSlot(auth, freed, { baseUrl: deps.baseUrl })).toEqual({ offers: 0, calls: 1 });
      expect(await wl.offerFreedSlot(org, freed, { baseUrl: deps.baseUrl })).toMatchObject({ offered: 0, manual: 1 });
    } finally {
      vi.unstubAllEnvs();
    }
    const text = await bodies();
    expect(text).toMatch(/eigenes E-Mail-Konto/);
    expect(text).toMatch(/anrufen/);
    expect(text).not.toMatch(/keine Einwilligung/);

    // SMS eingerichtet und erlaubt: Angebot geht dorthin
    const second = await appt(org, null, berlinToUtc(futureWeekday(5), "10:00"), 40, "cancelled");
    sent.length = 0;
    expect(await wl.offerFreedSlot(org, second, { ...deps, available: new Set(["sms"]) })).toMatchObject({ offered: 1 });
    expect(sent.at(-1)?.to).toMatch(/4444444/);
  });

  it("A-01/A-02: Vorschau nach der Absage trifft dieselbe Auswahl wie der Versand; Übersicht zeigt Wartende und laufende Angebote", async () => {
    const org = await f.org();
    const other = await f.org();
    const authOf = (o: string, can: (p: string) => boolean = () => true) => ({ organization: { id: o }, user: { id: "x", name: "Test" }, support: null, can }) as never;
    const auth = authOf(org);
    const url = { baseUrl: deps.baseUrl };
    const mail = await f.patient(org, { firstName: "Mia", lastName: "Mail", email: "mia@example.org", preferredChannel: "email" });
    const call = await f.patient(org, { firstName: "Tom", lastName: "Telefon", phoneMobile: "0151 3333333" });
    const gone = await f.patient(org, { firstName: "Arno", lastName: "Archiv", email: "arno@example.org", preferredChannel: "email" });
    await f.consent(org, mail, "email_reminders");
    await f.consent(org, gone, "email_reminders");
    await f.asOrg(org, (c) => c.query("update patients set archived_at = now() where id = $1", [gone]));
    const id = await appt(org, null, berlinToUtc(futureWeekday(4), "10:00"), 40);
    // leere Warteliste bzw. nicht abgesagt → keine Aussage
    expect(await wl.previewFreedSlot(auth, id, url)).toBeNull();
    await waitFor(org, mail, { dayparts: ["morning"] }, 9);
    await waitFor(org, call, null, 4);
    await waitFor(org, gone, null, 20);
    expect(await wl.previewFreedSlot(auth, id, url)).toBeNull();
    await f.asOrg(org, (c) => c.query("update appointments set status='cancelled' where id=$1", [id]));
    sent.length = 0;
    expect(await wl.previewFreedSlot(auth, id, url)).toEqual({ offers: 1, calls: 1 });
    // ohne HTTPS-Adresse wird nichts verschickt → nichts ankündigen; fremde Praxis sieht den Termin nicht
    expect(await wl.previewFreedSlot(auth, id, { baseUrl: "http://praxis.test" })).toBeNull();
    expect(await wl.previewFreedSlot(authOf(other), id, url)).toBeNull();
    await expect(wl.previewFreedSlot(authOf(org, () => false), id, url)).rejects.toThrow();
    // nur gelesen: nichts verschickt, keine Links, keine Protokolleinträge
    expect(sent).toHaveLength(0);
    expect((await f.pool.query("select 1 from patient_links where organization_id = $1", [org])).rowCount).toBe(0);
    expect((await f.asOrg(org, (c) => c.query("select 1 from reminder_log where organization_id = $1", [org]))).rowCount).toBe(0);

    expect((await wl.waitlistOverview(auth)).map((e) => [e.name, e.phone])).toEqual([["Mia Mail", null], ["Tom Telefon", "0151 3333333"]]);
    expect((await wl.waitlistOverview(authOf(org, (p) => p === "appointments.write"))).every((e) => e.phone === null)).toBe(true);
    expect(await wl.waitlistOverview(authOf(other))).toEqual([]);
    expect(await wl.openOffers(auth)).toEqual([]);

    expect(await wl.offerFreedSlot(org, id, deps)).toMatchObject({ offered: 1, manual: 1 });
    expect(await wl.openOffers(auth)).toMatchObject([{ patientId: mail, appointmentId: id, channel: "email", status: "sent" }]);
    expect(await wl.openOffers(authOf(other))).toEqual([]);
    // schon angeboten → niemand Neues passt
    expect(await wl.previewFreedSlot(auth, id, url)).toEqual({ offers: 0, calls: 0 });
    // Praxis vergibt die Zeit selbst wieder → kein laufendes Angebot mehr
    await f.asOrg(org, (c) => c.query("update appointments set status='planned' where id=$1", [id]));
    expect(await wl.openOffers(auth)).toEqual([]);
  });

  it("AppSec N2: keine neuen Wartelisten-Angebote im Nur-Lesen-Modus oder nach Löschantrag", async () => {
    for (const block of ["update organizations set plan = 'trial', subscription_status = 'trialing', trial_ends_at = now() - interval '1 day' where id = $1", "update organizations set deletion_requested_at = now() where id = $1"]) {
      const org = await f.org();
      const p = await f.patient(org, { email: `n2-${org}@example.org`, preferredChannel: "email" });
      await f.consent(org, p, "email_reminders");
      await waitFor(org, p, null, 1);
      const id = await appt(org, null, berlinToUtc(futureWeekday(5), "15:00"), 30, "cancelled");
      await f.pool.query(block, [org]);
      const before = sent.length;
      expect(await wl.offerFreedSlot(org, id, deps)).toEqual({ offered: 0, manual: 0, skipped: "org" });
      expect(sent.length).toBe(before);
    }
  });

  it("Zahlungsverzug (#133): nach Ablauf der 14-Tage-Frist keine Angebote und keine Ankündigung, davor schon", async () => {
    for (const [days, offered] of [[15, 0], [13, 1]] as const) {
      const org = await f.org();
      const p = await f.patient(org, { email: `pd-${org}@example.org`, preferredChannel: "email" });
      await f.consent(org, p, "email_reminders");
      await waitFor(org, p, null, 1);
      const id = await appt(org, null, berlinToUtc(futureWeekday(5), "15:00"), 30, "cancelled");
      // Stripe setzt den neuen Zeitraum schon beim fehlgeschlagenen Einzug: maßgeblich ist past_due_since, nicht das Periodenende
      await f.pool.query("update organizations set plan = 'praxis', subscription_status = 'past_due', current_period_end = now() + interval '15 days', past_due_since = now() - ($2 || ' days')::interval where id = $1", [org, String(days)]);
      const before = sent.length;
      const preview = await wl.previewFreedSlot({ organization: { id: org }, user: { id: randomUUID() }, can: () => true } as never, id, { baseUrl: deps.baseUrl });
      expect(preview?.offers ?? 0, `${days} Tage`).toBe(offered);
      expect((await wl.offerFreedSlot(org, id, deps)).offered, `${days} Tage`).toBe(offered);
      expect(sent.length - before).toBe(offered);
    }
  });

  it("AppSec H-2: Patientenportal behält die Freischaltung „portal“ (Basis-Tarif → gesperrt)", async () => {
    const org = await f.org();
    await f.pool.query("update organizations set plan = 'starter', subscription_status = 'active' where id = $1", [org]);
    const pk = await service(org, "PK", 40);
    const me = await f.patient(org, { firstName: "Ich" });
    const l = await portalLink(org, me);
    const opts = await pb.portalBookingOptions(l);
    expect(opts?.blocked).toBe("Die Online-Buchung ist derzeit nicht verfügbar.");
    expect((await pb.bookPortalAppointment(l, { serviceId: pk, startsAt: berlinToUtc(futureWeekday(5), "10:00").toISOString() })).ok).toBe(false);
  });
});
