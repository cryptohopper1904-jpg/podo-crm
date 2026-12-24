/** Hinweis „E-Mail-Erinnerungen gehen nicht raus“ und Protokolltext bei gesperrtem Plattform-Server (erfundene Daten). */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { AuthContext } from "@/lib/auth/session";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

(TEST_DB ? describe : describe.skip)("Patientenmails über den Plattform-Server gesperrt (DB)", () => {
  const f = fixtures(TEST_DB!);
  let status: typeof import("./mail-status");
  let reminders: typeof import("./reminders");
  const auth = (id: string, can = true) => ({ organization: { id }, can: () => can }) as unknown as AuthContext;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    status = await import("./mail-status");
    reminders = await import("./reminders");
  });
  beforeEach(() => {
    vi.stubEnv("INTEGRATIONS_MODE", "");
    vi.stubEnv("SMTP_URL", "smtps://u:p@mail.example:465");
    vi.stubEnv("SMTP_FROM", "noreply@example.org");
    vi.stubEnv("PATIENT_MAIL_VIA_PLATFORM", "");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it("Hinweis nur bei eingeschalteten Erinnerungen, fehlendem E-Mail-Konto und passendem Recht", async () => {
    const on = await f.org({ settings: { reminders: { r24: true } } });
    const off = await f.org({ settings: { reminders: { r24: false, recall: false, braceCheck: false } } });
    expect(await status.remindersWithoutMail(auth(on))).toBe(true);
    expect(await status.remindersWithoutMail(auth(on, false))).toBe(false);
    expect(await status.remindersWithoutMail(auth(off))).toBe(false);
    vi.stubEnv("PATIENT_MAIL_VIA_PLATFORM", "1");
    expect(await status.remindersWithoutMail(auth(on))).toBe(false);
  });

  it("Erinnerungslauf: nichts versendet, Protokoll nennt den nächsten Schritt", async () => {
    const org = await f.org({ settings: { reminders: { r24: true } } });
    const p = await f.patient(org, { email: "erika@example.org" });
    await f.consent(org, p, "email_reminders");
    const start = new Date(Date.now() + 24 * 3600_000);
    await f.asOrg(org, (c) => c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3,$4,'planned')", [org, p, start, new Date(start.getTime() + 30 * 60_000)]));
    const r = await reminders.runRemindersForOrg({ id: org, name: "Testpraxis Fuß", phone: "030 1234567", settings: { reminders: { r24: true } } }, new Date());
    expect(r).toMatchObject({ sent: 0, failed: 1 });
    const [row] = await reminders.reminderLogFor(org);
    expect(row.log).toMatchObject({ status: "failed", detail: expect.stringContaining("eigenes E-Mail-Konto") });
  });
});
