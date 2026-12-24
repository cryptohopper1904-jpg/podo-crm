/**
 * Kleine Excel-Dateien dürfen den Server nicht blockieren oder beenden (verbundene Zellen, benannte Bereiche, Spalten,
 * hohe Zeilennummern, wiederverwendete Texte …). Jeder Fall läuft in einem eigenen Prozess mit 1 GB Speicher.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const CHILD = path.join(__dirname, "aufblaehung.child.ts");

async function parse(name: string): Promise<{ ms: number; bytes: number; patients: number | null; rejected: string | null; direct?: string; warnings: string[] }> {
  const { stdout } = await run(process.execPath, ["--max-old-space-size=1024", "--conditions=react-server", "--import", "tsx", CHILD, name], { timeout: 60_000, killSignal: "SIGKILL" });
  return JSON.parse(stdout.trim().split("\n").at(-1)!);
}

describe("Excel-Import: aufgeblähte Dateien", () => {
  it.each([
    ["normal", 1],
    ["mergeCells", 1],
    ["mergeCells-viele", 1],
    ["mergeCells-gefuellt", 0],
    ["mergeCells-kleine", 50_001],
    ["mergeCells-rechts", 1],
    ["mergeCells-anzahl", 0],
    ["mergeCells-verdreht", 1],
    ["mergeCells-einspaltig", 0],
    ["mergeCells-ueberlappend", 0],
    ["mergeCells-eine-zeile", 1],
    ["spalte-xfd", 0],
    ["viele-zeilen", 0],
    ["viele-zellen", 0],
    ["leere-zellen", 0],
    ["viele-texte", 0],
    ["definedNames", 1],
    ["cols", 1],
    ["dimension", 1],
    ["dataValidations", 1],
    ["conditionalFormatting", 1],
    ["zeile-1048576", 2],
    ["relationship", 1],
    // unmögliche oder missbräuchliche Inhalte: mit Hinweis abgelehnt statt gelesen
    ["zeile-riesig", 0],
    ["text-geteilt", 0],
    ["text-formatiert", 0],
    ["zahlenformat", 0],
    ["tableParts", 1],
  ])("%s", async (name, patients) => {
    const r = await parse(name);
    expect(r.rejected).toBeNull();
    expect(r.patients, JSON.stringify(r)).toBe(patients);
    if (!patients) expect(r.warnings[0]).toMatch(/^Datei konnte nicht gelesen werden/);
    // gesund unter 0,5 s; großzügig, weil Rechner ausgelastet sein können (vorher: Minuten bzw. Absturz)
    expect(r.ms).toBeLessThan(10_000);
  }, 70_000);

  it.each(["zip-punktdatei", "zip-anzahl"])("%s: abgelehnt, bevor 300 MB entpackt werden", async (name) => {
    const r = await parse(name);
    expect(r.rejected).toMatch(/^Excel-Datei abgelehnt/);
    expect(r.direct).toMatch(/^Datei konnte nicht gelesen werden/);
    expect(r.ms).toBeLessThan(2_000);
  }, 70_000);

  it("Praxisdatei mit 20.000 Zeilen läuft weiter", async () => {
    const r = await parse("praxis-20000");
    expect(r).toMatchObject({ rejected: null, patients: 20_001 });
  }, 70_000);
});
