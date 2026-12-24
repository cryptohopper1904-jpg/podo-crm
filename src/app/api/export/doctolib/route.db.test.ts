/**
 * Export der ganzen Patientenkartei: nur mit eigenem Recht patients.export (Inhaber:in), nicht mit bloßem Leserecht –
 * Podolog:in, Empfang und Azubi lesen einzelne Akten, nehmen aber nicht die Kartei mit. Echte DB, erfundene Daten.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuth: async () => state.auth }));
import { effectiveCan, type SupportContext } from "@/lib/auth/access";
import { can, type Permission, type Role, ROLES } from "@/lib/auth/permissions";
import { fixtures, TEST_DB } from "@/server/__tests__/db-fixtures";

describe("patients.export", () => {
  it("nur Inhaber:in; im Nur-Lesen-Modus weiter möglich, für den Support nie", () => {
    expect(ROLES.filter((r) => can(r, "patients.export"))).toEqual(["owner"]);
    expect(effectiveCan({ role: "owner", readOnly: true, mutating: false, support: null }, "patients.export")).toBe(true);
    const support: SupportContext = { grantId: "g", scope: "write", expiresAt: new Date(Date.now() + 60_000) };
    expect(effectiveCan({ role: "owner", readOnly: false, mutating: false, support }, "patients.export")).toBe(false);
  });
});

(TEST_DB ? describe : describe.skip)("GET /api/export/doctolib (DB)", () => {
  const f = fixtures(TEST_DB!);
  let GET: typeof import("./route").GET;
  let org: string;
  let user: string;
  const as = (role: Role) => {
    state.auth = { organization: { id: org }, user: { id: user }, role, support: null, can: (p: Permission) => can(role, p) };
  };
  const exports = async () => Number((await f.asOrg(org, (c) => c.query("select count(*) as n from audit_log where organization_id = $1 and action = 'patients.export.doctolib'", [org]))).rows[0].n);

  beforeAll(async () => {
    org = await f.org();
    user = await f.user(org);
    await f.patient(org, { lastName: "Exportbeispiel" });
    ({ GET } = await import("./route"));
  });
  afterAll(async () => {
    await f.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  it.each(["therapist", "reception", "trainee", "accountant"] as const)("%s: 403, kein Name, kein Protokolleintrag", async (role) => {
    as(role);
    const res = await GET();
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("Exportbeispiel");
    expect(await exports()).toBe(0);
  });

  it("Inhaber:in: Datei und Protokolleintrag mit Anzahl", async () => {
    as("owner");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Exportbeispiel");
    expect(await exports()).toBe(1);
  });
});
