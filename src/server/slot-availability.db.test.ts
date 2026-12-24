/**
 * Warteliste und Portal prüfen die Verfügbarkeit je Behandler:in. Vorher: Angebot für eine kranke Behandler:in,
 * Verschieben auf einen Abwesenheitstag, und in Praxen mit zwei Behandler:innen galt fast jede Zeit als „vergeben“.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { berlinDateIso, berlinToUtc } from "@/lib/format";
import { holidayOn } from "@/lib/holidays";
import type { MessagingPort } from "@/integrations/types";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

function workday(minDays: number) {
  for (let t = Date.now() + minDays * 86400_000; ; t += 86400_000) {
    const iso = berlinDateIso(new Date(t));
    const wd = new Date(`${iso}T12:00:00Z`).getUTCDay();
    if (wd >= 2 && wd <= 4 && !holidayOn(iso, "BB")) return iso;
  }
}

(TEST_DB ? describe : describe.skip)("Verfügbarkeit je Behandler:in: Warteliste und Portal (DB)", () => {
  const f = fixtures(TEST_DB!);
  let wl: typeof import("./waitlist");
  let pb: typeof import("./portal-booking");
  const sent: { to: string; body: string }[] = [];
  const port = { provider: "email_imap", isMock: true, send: async (m: { to: string; body: string }) => (sent.push(m), { externalId: `m-${sent.length}` }), parseInbound: () => [] } as unknown as MessagingPort;
  const deps = { getPort: async () => port, baseUrl: "https://praxis.test" };
  const token = () => sent.at(-1)!.body.match(/\/portal\/angebot\/([A-Za-z0-9_-]+)/)![1];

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

  const member = async (org: string) => {
    const u = await f.user();
    await f.pool.query("insert into memberships (organization_id, user_id, role) values ($1,$2,'therapist')", [org, u]);
    return u;
  };
  const appt = (org: string, o: { patient?: string | null; therapist: string | null; start: Date; status?: string; min?: number; source?: string }) =>
    f.asOrg(org, async (c) =>
      (await c.query("insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, source, title) values ($1,$2,$3,$4,$5,$6,$7,'Behandlung') returning id", [
        org, o.patient ?? null, o.therapist, o.start, new Date(o.start.getTime() + (o.min ?? 40) * 60_000), o.status ?? "planned", o.source ?? "manual",
      ])).rows[0].id as string,
    );
  const absent = (org: string, u: string, day: string) => f.asOrg(org, (c) => c.query("insert into absences (organization_id, user_id, starts_on, ends_on, kind) values ($1,$2,$3,$3,'sick')", [org, u, day]));
  const setup = async () => {
    const org = await f.org({ settings: { onlineBooking: { enabled: true } } });
    const a = await member(org);
    const b = await member(org);
    const waiting = await f.patient(org, { firstName: "Anna", email: "anna@example.org", preferredChannel: "email" });
    await f.consent(org, waiting, "email_reminders");
    await f.asOrg(org, (c) => c.query("insert into waitlist (organization_id, patient_id, service_ids, weekdays, dayparts) values ($1,$2,'{}','{}','{}')", [org, waiting]));
    return { org, a, b, waiting };
  };
  const day = workday(5);
  const ten = berlinToUtc(day, "10:00");

  it("Behandler:in krank, außerhalb der Arbeitszeit oder Zeit ohne Zuordnung belegt → kein Angebot", async () => {
    const sick = await setup();
    await absent(sick.org, sick.a, day);
    expect(await wl.offerFreedSlot(sick.org, await appt(sick.org, { therapist: sick.a, start: ten, status: "cancelled" }), deps)).toMatchObject({ offered: 0, skipped: "unavailable" });

    const off = await setup();
    await f.asOrg(off.org, (c) => c.query("insert into working_hours (organization_id, user_id, weekday, start_time, end_time) select $1,$2,g,'13:00','17:00' from generate_series(1,5) g", [off.org, off.a]));
    expect(await wl.offerFreedSlot(off.org, await appt(off.org, { therapist: off.a, start: ten, status: "cancelled" }), deps)).toMatchObject({ skipped: "unavailable" });

    const online = await setup();
    await appt(online.org, { therapist: null, start: ten, source: "online" });
    expect(await wl.offerFreedSlot(online.org, await appt(online.org, { therapist: online.a, start: ten, status: "cancelled" }), deps)).toMatchObject({ skipped: "taken" });
  });

  it("Absage-Meldung nennt den Grund, wenn nichts angeboten wird; Link nur ohne hinterlegte Zeiten und mit Recht", async () => {
    const url = { baseUrl: deps.baseUrl };
    const authOf = (org: string, can: (p: string) => boolean = () => true) => ({ organization: { id: org }, user: { id: "x", name: "Test" }, support: null, can }) as never;
    const s = await setup();
    const late = await appt(s.org, { therapist: s.a, start: berlinToUtc(day, "19:00"), status: "cancelled" });
    expect(await wl.previewFreedSlot(authOf(s.org), late, url)).toEqual({ offers: 0, calls: 0, blocked: "hours", hoursMissing: true });
    expect(await wl.previewFreedSlot(authOf(s.org, (p) => p !== "settings.manage"), late, url)).toEqual({ offers: 0, calls: 0, blocked: "hours" });
    await f.pool.query(`update organizations set settings = settings || '{"practiceHours":[{"weekday":1,"from":"08:00","to":"12:00"}]}'::jsonb where id = $1`, [s.org]);
    expect(await wl.previewFreedSlot(authOf(s.org), late, url)).toEqual({ offers: 0, calls: 0, blocked: "hours" });
    const sick = await setup();
    await absent(sick.org, sick.a, day);
    const freed = await appt(sick.org, { therapist: sick.a, start: ten, status: "cancelled" });
    expect(await wl.previewFreedSlot(authOf(sick.org), freed, url)).toEqual({ offers: 0, calls: 0, blocked: "absence" });
    // niemand wartet → keine Aussage
    await f.asOrg(sick.org, (c) => c.query("update waitlist set resolved_at = now() where organization_id = $1", [sick.org]));
    expect(await wl.previewFreedSlot(authOf(sick.org), freed, url)).toBeNull();
  });

  it("zwei Behandler:innen: ein Termin der anderen sperrt das Angebot nicht; Annahme behält die Behandler:in", async () => {
    const p = await setup();
    await appt(p.org, { therapist: p.b, start: ten });
    const id = await appt(p.org, { therapist: p.a, start: ten, status: "cancelled" });
    expect(await wl.offerFreedSlot(p.org, id, deps)).toMatchObject({ offered: 1 });
    expect((await wl.loadOffer(token())).state).toBe("valid");
    const res = await wl.acceptOffer(token());
    expect(res.ok).toBe(true);
    const [n] = (await f.asOrg(p.org, (c) => c.query("select therapist_id from appointments where organization_id = $1 and patient_id = $2", [p.org, p.waiting]))).rows;
    expect(n.therapist_id).toBe(p.a);
  });

  it("nach dem Angebot krank gemeldet → Annahme abgelehnt, kein Termin", async () => {
    const p = await setup();
    const id = await appt(p.org, { therapist: p.a, start: ten, status: "cancelled" });
    expect(await wl.offerFreedSlot(p.org, id, deps)).toMatchObject({ offered: 1 });
    await absent(p.org, p.a, day);
    expect(await wl.acceptOffer(token())).toMatchObject({ ok: false, state: "taken", error: expect.stringMatching(/nicht mehr verfügbar/) });
    expect((await f.asOrg(p.org, (c) => c.query("select count(*)::int n from appointments where organization_id = $1 and status <> 'cancelled'", [p.org]))).rows[0].n).toBe(0);
  });

  it("Portal: Verschieben nur auf Zeiten der eigenen Behandler:in; ihr Abwesenheitstag fehlt, die Kollegin stört nicht", async () => {
    const p = await setup();
    const next = workday(9);
    const other = berlinDateIso(new Date(berlinToUtc(next, "12:00").getTime() + 7 * 86400_000));
    const id = await appt(p.org, { patient: p.waiting, therapist: p.a, start: ten });
    await absent(p.org, p.a, next);
    const l = (await f.pool.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at) values ($1,$2,'portal',$3, now() + interval '1 day') returning id, expires_at", [p.org, p.waiting, crypto.randomUUID()])).rows[0];
    const link = { id: l.id as string, organizationId: p.org, patientId: p.waiting, purpose: "portal", expiresAt: new Date(l.expires_at), revokedAt: null };
    const opts = await pb.portalBookingOptions(link, { rescheduleId: id });
    expect(opts?.blocked).toBeNull();
    expect(opts!.days.find((d) => d.date === next)).toBeUndefined();
    expect(await pb.reschedulePortalAppointment(link, { appointmentId: id, startsAt: berlinToUtc(next, "10:00").toISOString() })).toMatchObject({ ok: false });
    if (!holidayOn(other, "BB")) {
      const target = berlinToUtc(other, "10:00");
      await appt(p.org, { therapist: p.b, start: target });
      expect(await pb.reschedulePortalAppointment(link, { appointmentId: id, startsAt: target.toISOString() })).toMatchObject({ ok: true });
      const [n] = (await f.asOrg(p.org, (c) => c.query("select therapist_id from appointments where organization_id = $1 and patient_id = $2 and status = 'planned'", [p.org, p.waiting]))).rows;
      expect(n.therapist_id).toBe(p.a);
    }
  });

  it("ohne Zuordnung: nur Zeiten, die EINE Person ganz abdeckt (nicht zwei nacheinander)", async () => {
    const p = await setup();
    await f.asOrg(p.org, async (c) => {
      await c.query("insert into working_hours (organization_id, user_id, weekday, start_time, end_time) select $1,$2,g,'08:00','12:00' from generate_series(1,5) g", [p.org, p.a]);
      await c.query("insert into working_hours (organization_id, user_id, weekday, start_time, end_time) select $1,$2,g,'12:00','16:00' from generate_series(1,5) g", [p.org, p.b]);
    });
    const free = (await pb.portalFreeSlots({ id: p.org, state: "BB", settings: {} }, { durationMin: 40, onlyDay: day })).flatMap((d) => d.slots.map((s) => s.toISOString()));
    expect(free).toContain(berlinToUtc(day, "11:00").toISOString());
    expect(free).not.toContain(berlinToUtc(day, "11:45").toISOString());
    expect(free).toContain(berlinToUtc(day, "12:00").toISOString());
  });
});
