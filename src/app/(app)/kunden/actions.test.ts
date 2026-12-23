import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }) }));
vi.mock("@/db", () => ({ withOrg: vi.fn(), db: {} }));
vi.mock("@/lib/auth/session", () => ({ requireAuth: async () => ({ organization: { id: "o" }, user: { id: "u" }, can: () => true }) }));
const archivePatient = vi.hoisted(() => vi.fn());
vi.mock("@/server/patient-archive", () => ({ archivePatient }));
for (const m of ["consents", "patient-deletion", "patients", "patient-deceased", "waitlist"]) vi.doMock(`@/server/${m}`, () => ({}));

describe("archivePatientAction", () => {
  it("gibt die Meldung zurück statt zu werfen (sonst nur allgemeine Fehlerseite)", async () => {
    const { archivePatientAction } = await import("./actions");
    const form = new FormData();
    form.set("id", "p");
    archivePatient.mockResolvedValueOnce({ ok: false, error: "Archivieren nicht möglich: Es gibt noch 1 geplanter Termin." });
    expect(await archivePatientAction(form)).toEqual({ error: expect.stringMatching(/Archivieren nicht möglich/) });
    archivePatient.mockResolvedValueOnce({ ok: true });
    await expect(archivePatientAction(form)).rejects.toThrow("redirect:/kunden");
  });
});
