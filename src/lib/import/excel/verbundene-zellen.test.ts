/** Verbundene Datenzellen: jede Zeile bekommt den Wert (Excel speichert ihn nur in der ersten). Nur erfundene Daten. */
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { parseWorkbook } from "./parse";

async function parse(fill: (wb: ExcelJS.Workbook) => void) {
  const wb = new ExcelJS.Workbook();
  fill(wb);
  return parseWorkbook(new Uint8Array(await wb.xlsx.writeBuffer()), { today: "2026-12-24" });
}

const persons = (wb: ExcelJS.Workbook) => {
  const p = wb.addWorksheet("Patienten");
  p.addRow(["Patientenliste"]);
  p.mergeCells("A1:H1"); // Titelzeile über die ganze Breite
  p.addRow(["ID", "Nachname", "Vorname", "Straße", "PLZ", "Ort", "Geburtsdatum", "Hinweis"]);
  p.addRow([1, "Beispiel", "Erika", "Musterweg 1", "12345", "Musterstadt", new Date(Date.UTC(1950, 1, 1))]);
  p.addRow([2, null, "Max", null, null, null, null]);
  p.addRow([3, null, "Mia", null, null, null, "15.06.1960"]);
  p.addRow([4, "Allein", "Anna", "Weg 4", "54321", "Ort", null]);
  p.mergeCells("B3:B5");
  p.mergeCells("D3:F5"); // auch quer: der linke obere Wert gilt für alle drei Spalten
  p.mergeCells("G3:G4");
};

describe("Excel-Import: verbundene Zellen", () => {
  it("Personen: Nachname, Adresse und Geburtsdatum gelten für alle Zeilen des Verbunds", async () => {
    const r = await parse(persons);
    expect(r.patients.map((p) => [p.legacyId, p.lastName, p.firstName, p.street, p.birthDate])).toEqual([
      [1, "Beispiel", "Erika", "Musterweg 1", "1950-02-01"],
      [2, "Beispiel", "Max", "Musterweg 1", "1950-02-01"],
      [3, "Beispiel", "Mia", "Musterweg 1", "1960-06-15"],
      [4, "Allein", "Anna", "Weg 4", null],
    ]);
    expect(r.report.counts.Patienten).toMatchObject({ imported: 4, skippedInvalid: 0 });
  });

  it("Rechnungen: Patienten-ID, Name und Datum gelten für alle Zeilen des Verbunds", async () => {
    const r = await parse((wb) => {
      persons(wb);
      const l = wb.addWorksheet("Leistungen");
      l.addRow(["ID", "Code", "Bezeichnung", "Preis", "Steuer", "Dauer"]);
      l.addRow([1, "PK", "Komplexbehandlung", 65, 0, 40]);
      const i = wb.addWorksheet("Rechnungen");
      i.addRow(["ID", "Rechnungsnummer", "Datum", "Typ", "Patienten-ID", "Nachname", "Vorname", "Bezahlung", "Summe", "L1", "A1", "F1"]);
      i.addRow([1, "R-1", new Date(Date.UTC(2026, 0, 5)), "Rechnung", 2, "Beispiel", "Max", "Bar", 65, "PK", 1, 1]);
      i.addRow([2, "R-2", null, "Rechnung", null, null, null, "Bar", 65, "PK", 1, 1]);
      i.addRow([3, "R-3", "06.01.2026", "Rechnung", 4, "Allein", "Anna", "Bar", 65, "PK", 1, 1]);
      for (const c of ["C", "E", "F", "G"]) i.mergeCells(`${c}2:${c}3`);
    });
    expect(r.invoices.map((x) => [x.number, x.issuedAt, x.patientLegacyId, x.lastName, x.totalCents])).toEqual([
      ["R-1", "2026-01-05", 2, "Beispiel", 6500],
      ["R-2", "2026-01-05", 2, "Beispiel", 6500],
      ["R-3", "2026-01-06", 4, "Allein", 6500],
    ]);
  });
});
