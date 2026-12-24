/** Passwortabfrage in den Einstellungen: Drosselung je Person, dauerhaft, auch parallel; Fehlversuche im Protokoll (echte DB). */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const st = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ requireAuth: async () => st.auth, revokeUserSessions: async () => 0 }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {}, notFound: () => {} }));
import { fixtures, TEST_DB } from "@/server/__tests__/db-fixtures";

vi.setConfig({ testTimeout: 60_000 });
const RIGHT = "Richtig-Erfunden-2026!";

(TEST_DB ? describe : describe.skip)("Passwortabfrage in den Einstellungen (DB)", () => {
  const f = fixtures(TEST_DB!);
  let actions: typeof import("@/app/(app)/einstellungen/actions");
  let dbm: typeof import("@/db");
  let users: typeof import("@/db/schema").users;
  let org: string, user: string, hash: string;
  const fd = (o: Record<string, string>) => { const x = new FormData(); for (const [k, v] of Object.entries(o)) x.set(k, v); return x; };
  const pw = (current: string) => actions.changePasswordAction(undefined, fd({ current, next: "kurz" }));
  const pin = (current: string) => actions.setUnlockPinAction(undefined, fd({ current, remove: "1" }));
  const failures = async () => (await f.asOrg(org, (c) => c.query("select action, meta->>'via' as via from audit_log where user_id = $1 and action like 'password.check%' order by at", [user]))).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    dbm = await import("@/db");
    users = (await import("@/db/schema")).users;
    actions = await import("@/app/(app)/einstellungen/actions");
    hash = await (await import("./password")).hashPassword(RIGHT);
    org = await f.org();
  });
  beforeEach(async () => {
    user = await f.user();
    await dbm.db.update(users).set({ passwordHash: hash }).where(eq(users.id, user));
    st.auth = { organization: { id: org }, user: { id: user }, sessionId: "x", can: () => true };
  });
  afterAll(async () => {
    await f.end();
    await (dbm.db.$client as { end: () => Promise<void> }).end();
  });

  it("nach fünf Fehlversuchen gesperrt – über Passwort und PIN gemeinsam, auch mit richtigem Passwort; nach 15 Minuten wieder frei", async () => {
    for (let i = 0; i < 3; i++) expect((await pw("falsch"))?.error).toBe("Aktuelles Passwort stimmt nicht.");
    expect((await pin("falsch"))?.error).toBe("Passwort stimmt nicht.");
    expect((await pin("falsch"))?.error).toMatch(/Zu viele Fehlversuche/);
    expect((await pw(RIGHT))?.error).toMatch(/Zu viele Fehlversuche/);
    expect((await failures()).map((r) => `${r.action}:${r.via}`)).toEqual([
      ...Array(3).fill("password.check_failed:password_change"),
      "password.check_failed:unlock_pin",
      "password.check_failed:unlock_pin",
      "password.check_locked:unlock_pin",
    ]);
    // Zählerstand steht in der Datenbank (überlebt Neustart) und läuft ab
    await dbm.db.update(users).set({ passwordCheckUntil: new Date(Date.now() - 1000) }).where(eq(users.id, user));
    expect((await pin(RIGHT))?.ok).toMatch(/PIN entfernt/);
  });

  it("richtiges Passwort setzt den Zähler zurück", async () => {
    for (let i = 0; i < 4; i++) await pw("falsch");
    expect((await pin(RIGHT))?.ok).toMatch(/PIN entfernt/);
    expect((await pw("falsch"))?.error).toBe("Aktuelles Passwort stimmt nicht.");
  });

  it("20 gleichzeitige Versuche: höchstens fünf werden geprüft", async () => {
    await Promise.all(Array.from({ length: 20 }, () => pw("falsch")));
    expect((await failures()).filter((r) => r.action === "password.check_failed")).toHaveLength(5);
  });
});
