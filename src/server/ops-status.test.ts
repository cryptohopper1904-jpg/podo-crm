/**
 * Zeitstempel-Prüfung für /api/health/deep: Cron „Ende des Nur-Lesen-Modus“ ohne Status-Datei bzw. abgeschaltet.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: {} }));

describe("checkTimestamps: cronNurLesen", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "podo-status-"));
    process.env.STATUS_DIR = dir;
  });
  afterEach(async () => {
    delete process.env.STATUS_DIR;
    delete process.env.READONLY_EXPIRY_ENABLED;
    await rm(dir, { recursive: true, force: true });
  });

  it("abgeschaltet: „deaktiviert“ (skipped), auch ohne Datei und ohne STATUS_DIR", async () => {
    const { checkTimestamps } = await import("./ops-status");
    expect((await checkTimestamps()).cronNurLesen).toMatchObject({ status: "skipped", hint: expect.stringMatching(/deaktiviert/) });
    delete process.env.STATUS_DIR;
    expect((await checkTimestamps()).cronNurLesen).toMatchObject({ status: "skipped", hint: expect.stringMatching(/deaktiviert/) });
  });

  it("eingeschaltet: ohne Datei warn, mit frischem Zeitstempel ok", async () => {
    process.env.READONLY_EXPIRY_ENABLED = "1";
    const { checkTimestamps } = await import("./ops-status");
    expect((await checkTimestamps()).cronNurLesen.status).toBe("warn");
    await writeFile(path.join(dir, "cron-nur-lesen.last"), `${Math.floor(Date.now() / 1000) - 60}\n`);
    expect((await checkTimestamps()).cronNurLesen.status).toBe("ok");
  });
});

describe("checkStripeCustomerIndex (AppSec L-1)", () => {
  it("fehlender Unique-Index auf stripe_customer_id → fail, vorhanden → ok, nicht lesbar → fail", async () => {
    const { db } = (await import("@/db")) as unknown as { db: { execute?: () => Promise<unknown> } };
    const { checkStripeCustomerIndex } = await import("./ops-status");
    db.execute = async () => ({ rows: [] });
    expect(await checkStripeCustomerIndex()).toMatchObject({ status: "fail", hint: expect.stringMatching(/organizations_stripe_customer_id/) });
    db.execute = async () => ({ rows: [{ x: 1 }] });
    expect(await checkStripeCustomerIndex()).toEqual({ status: "ok" });
    db.execute = async () => {
      throw new Error("weg");
    };
    expect((await checkStripeCustomerIndex()).status).toBe("fail");
    delete db.execute;
  });
});

describe("checkOverdueDeletions (Recht R-8)", () => {
  it("überfällige Löschanträge → warn mit Anzahl (ohne IDs/Namen), keine → ok, nicht lesbar → fail; Stichtag Antrag + 44 Tage", async () => {
    const { db } = (await import("@/db")) as unknown as { db: { execute?: (q: unknown) => Promise<unknown> } };
    const { checkOverdueDeletions } = await import("./ops-status");
    const { overdueCutoff } = await import("@/lib/org-deletion");
    const now = new Date("2026-11-14T12:00:00Z");
    expect(overdueCutoff(now).toISOString()).toBe("2026-10-01T12:00:00.000Z");
    let params: unknown[] = [];
    db.execute = async (q: unknown) => {
      params = (q as { queryChunks?: unknown[] }).queryChunks ?? [];
      return { rows: [{ n: 2 }] };
    };
    const r = await checkOverdueDeletions(now);
    expect(r).toEqual({ status: "warn", overdue: 2, hint: expect.stringMatching(/überfällig/) });
    expect(JSON.stringify(params)).toContain("2026-10-01T12:00:00.000Z");
    db.execute = async () => ({ rows: [{ n: 0 }] });
    expect(await checkOverdueDeletions(now)).toEqual({ status: "ok", overdue: 0 });
    db.execute = async () => {
      throw new Error("weg");
    };
    expect((await checkOverdueDeletions(now)).status).toBe("fail");
    delete db.execute;
  });
});

describe("Datenbank-Rolle und Testmodus (Sicherheitsprüfung M4/N3)", () => {
  it("evaluateDbRole: Superuser oder BYPASSRLS → fail, normale Rolle → ok, nicht lesbar → fail", async () => {
    const { evaluateDbRole } = await import("@/lib/ops-health");
    expect(evaluateDbRole({ rolsuper: true, rolbypassrls: false }).status).toBe("fail");
    expect(evaluateDbRole({ rolsuper: false, rolbypassrls: true }).status).toBe("fail");
    expect(evaluateDbRole({ rolsuper: false, rolbypassrls: false, ownsorganizations: false })).toMatchObject({ status: "ok" });
    // Eigentümerin der Tabellen (oder Mitglied davon): könnte RLS/Trigger abschalten; unbekannt → fail
    expect(evaluateDbRole({ rolsuper: false, rolbypassrls: false, ownsorganizations: true })).toMatchObject({ status: "fail", tableOwner: true });
    expect(evaluateDbRole({ rolsuper: false, rolbypassrls: false }).status).toBe("fail");
    expect(evaluateDbRole(undefined).status).toBe("fail");
  });

  it("checkDbRole liest die Rolle der App-Verbindung; Fehler → fail", async () => {
    const dbm = (await import("@/db")) as unknown as { db: { execute?: unknown } };
    const { checkDbRole } = await import("./ops-status");
    dbm.db.execute = async () => ({ rows: [{ rolsuper: true, rolbypassrls: true }] });
    expect(await checkDbRole()).toMatchObject({ status: "fail", superuser: true, bypassRls: true });
    dbm.db.execute = async () => ({ rows: [{ rolsuper: false, rolbypassrls: false, ownsorganizations: false }] });
    expect((await checkDbRole()).status).toBe("ok");
    dbm.db.execute = async () => {
      throw new Error("weg");
    };
    expect((await checkDbRole()).status).toBe("fail");
  });

  it("Datenbank-Protokoll: nur „terse“ ist in Ordnung; nicht lesbar → fail", async () => {
    const dbm = (await import("@/db")) as unknown as { db: { execute?: unknown } };
    const { checkDbLog } = await import("./ops-status");
    dbm.db.execute = async () => ({ rows: [{ v: "terse" }] });
    expect(await checkDbLog()).toEqual({ status: "ok", verbosity: "terse" });
    dbm.db.execute = async () => ({ rows: [{ v: "default" }] });
    expect(await checkDbLog()).toMatchObject({ status: "warn", verbosity: "default" });
    dbm.db.execute = async () => {
      throw new Error("weg");
    };
    expect((await checkDbLog()).status).toBe("fail");
  });

  it("Testmodus: nur INTEGRATIONS_MODE=mock in Produktion warnt", async () => {
    const { evaluateIntegrationsMode } = await import("@/lib/ops-health");
    expect(evaluateIntegrationsMode("mock", "production")).toMatchObject({ status: "warn", mode: "mock" });
    expect(evaluateIntegrationsMode("mock", "test").status).toBe("ok");
    expect(evaluateIntegrationsMode("live", "production")).toMatchObject({ status: "ok", mode: "live" });
    expect(evaluateIntegrationsMode(undefined, "production").status).toBe("ok");
  });
});
