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

async function parse(name: string): Promise<{ ms: number; bytes: number; patients: number | null; rejected: string | null; warnings: string[] }> {
  const { stdout } = await run(process.execPath, ["--max-old-space-size=1024", "--conditions=react-server", "--import", "tsx", CHILD, name], { timeout: 60_000, killSignal: "SIGKILL" });
  return JSON.parse(stdout.trim().split("\n").at(-1)!);
}

describe("Excel-Import: aufgeblähte Dateien", () => {
  it.each([
    ["normal", 1],
    ["mergeCells", 1],
    ["mergeCells-viele", 1],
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
});
