import { describe, expect, it } from "vitest";
import { withoutMedicalNotes } from "./appointment-medical";

const TRAVEL = "Anfahrt 10 Min./5 km, Rückfahrt – Min./– km";

describe("Terminnotiz ohne medizinische Teile", () => {
  it("bisherige Reihenfolge: Heilmittel und mehrzeilige Dokumentation fallen weg, feste Zeilen bleiben", () => {
    const alt = `Bitte klingeln\nHeilmittel (Tinana): Erfundenes Mittel\nDokumentation (Tinana): Zeile 1\n\nBefund erfunden\n${TRAVEL}\nStatus in Tinana: „Geplant“\nÜbernommen aus Tinana`;
    expect(withoutMedicalNotes(alt)).toBe(`Bitte klingeln\n${TRAVEL}\nStatus in Tinana: „Geplant“\nÜbernommen aus Tinana`);
  });
  it("neue Reihenfolge, gekürzte Notiz und Präfix aus dem Patientenportal", () => {
    expect(withoutMedicalNotes("Über das Patientenportal verschoben.\nÜbernommen aus Tinana\nDokumentation (Tinana): Befund erfunden, abgeschn")).toBe("Über das Patientenportal verschoben.\nÜbernommen aus Tinana");
    expect(withoutMedicalNotes("Dokumentation (Tinana): Befund")).toBeNull();
  });
  it("andere Notizen bleiben unverändert", () => {
    for (const n of [null, "", "Ruft zurück", "Leistungen (Pododesk): Fußpflege\nÜbernommen aus Pododesk"]) expect(withoutMedicalNotes(n)).toBe(n);
  });
});
