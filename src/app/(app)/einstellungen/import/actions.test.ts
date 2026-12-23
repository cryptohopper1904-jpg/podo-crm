/** Excel-Import (alter Weg): Vorprüfung mit dem begrenzten Entpacker läuft VOR exceljs (Sicherheitsprüfung, Punkt 1). */
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/db", () => ({ withOrg: vi.fn(), db: {} }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/server/patient-limit", () => ({ assertPatientCapacity: vi.fn(), PatientLimitError: class extends Error {} }));
vi.mock("@/lib/auth/session", () => ({
  requireAuth: vi.fn(async () => ({ organization: { id: "11111111-1111-4111-8111-111111111111" }, user: { id: "22222222-2222-4222-8222-222222222222" } })),
}));
const parse = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/import/excel/parse", () => ({
  parseWorkbook: vi.fn(async () => {
    parse.calls++;
    throw new Error("parseWorkbook darf hier nicht laufen");
  }),
}));

import { buildZip } from "@/lib/import/uebernahme/zip";
import { XLSM_NOTE } from "@/lib/import/uebernahme/detect";
import { excelImportAction } from "./actions";

const form = (data: Uint8Array) => {
  const f = new FormData();
  f.set("file", new File([data as BlobPart], "liste.xlsx"));
  return f;
};

describe("excelImportAction – Vorprüfung", () => {
  it("Arbeitsmappe mit Makros wird abgelehnt, bevor exceljs sie liest", async () => {
    const zip = buildZip([{ path: "xl/vbaProject.bin", data: new Uint8Array([1, 2, 3]) }, { path: "xl/workbook.xml", data: new TextEncoder().encode("<workbook/>") }]);
    expect(await excelImportAction(undefined, form(zip))).toEqual({ error: XLSM_NOTE });
    expect(parse.calls).toBe(0);
  });

  it("kaputtes Archiv wird abgelehnt, bevor exceljs es liest", async () => {
    const bad = new Uint8Array(200).fill(7);
    bad.set([0x50, 0x4b, 0x03, 0x04]);
    const r = await excelImportAction(undefined, form(bad));
    expect(r?.error).toBeTruthy();
    expect(parse.calls).toBe(0);
  });
});
