import { describe, expect, it } from "vitest";
import { correctionDiff, correctionProblem, type CorrectableValues } from "./prescription-correction";

const vo: CorrectableValues = {
  issuedAt: "2026-10-01", doctorLanr: "123456601", diagnosisGroup: "DF", icd10: "E11.74", units: 6, homeVisit: false, urgent: true, copaymentExempt: false, therapyReportRequested: false,
  positions: [{ label: "groß", units: 6 }], insurerIk: "109911114", accident: false, bvg: false, doctorSigned: null, frequencyPerWeek: "1x alle 4-6 Wochen",
};
const doctor = (o: Partial<CorrectableValues>) => correctionDiff(vo, { ...vo, ...o }).doctor;

describe("Korrektur der Abrechnungsangaben (Anlage 3 Ziff. 5)", () => {
  it("nur ärztlich änderbar: Kasse, KVNR, LANR, Datum, Diagnose, Gruppe, Einheiten, Heilmittel, Hausbesuch auf ja, Dringlichkeit weg", () => {
    expect(doctor({ insurerIk: "104940005", icd10: "E11.75", units: 5, issuedAt: "2026-10-02", doctorLanr: "999999901", diagnosisGroup: "NF" })).toEqual(["Ausstellungsdatum", "LANR", "Diagnosegruppe", "ICD-10", "Einheiten", "IK der Krankenkasse"]);
    expect(doctor({ homeVisit: true, urgent: false })).toEqual(["Hausbesuch", "Dringlichkeit"]);
    expect(correctionDiff({ ...vo, homeVisit: true, urgent: false }, { ...vo, homeVisit: false, urgent: true }).doctor).toEqual([]);
    expect(doctor({ positions: [{ position: "78010", label: "klein", units: 6 }] })).toEqual(["Heilmittelpositionen"]);
  });

  it("durch die Praxis: BSNR, Status, Frequenz, Leitsymptomatik, fehlende Positionsnummer", () => {
    const d = correctionDiff(vo, { ...vo, doctorBsnr: "123456789", insuredStatus: "1", leitsymptomatik: "a", frequencyPerWeek: "6-wöchentlich", positions: [{ position: "78020", label: "groß", units: 6 }] });
    expect(d.doctor).toEqual([]);
    expect(d.price).toBe(true);
    expect(d.labels).toHaveLength(5);
    expect(d.values.find((v) => v.key === "frequencyPerWeek")).toEqual({ key: "frequencyPerWeek", label: "Frequenz", old: "1x alle 4-6 Wochen", new: "6-wöchentlich" });
    expect(correctionDiff({ ...vo, scanMediaId: "a" }, { ...vo, scanMediaId: "b" })).toMatchObject({ keys: ["scanMediaId"], doctor: [], price: false });
    // leer, null und „nein“ sind keine Änderung
    expect(correctionDiff(vo, { ...vo, doctorSigned: false, doctorBsnr: "", icd10Second: null }).keys).toEqual([]);
  });

  it("verlangt Begründung und bei ärztlichen Angaben das Datum der Änderung oder „Tippfehler“", () => {
    const icd = correctionDiff(vo, { ...vo, icd10: "E11.75" });
    const ctx = { issuedAt: vo.issuedAt, today: "2026-12-15" };
    expect(correctionProblem(correctionDiff(vo, vo), { note: "Begründung" }, ctx)).toMatch(/nichts geändert/);
    expect(correctionProblem(icd, { note: "x" }, ctx)).toMatch(/begründen/);
    expect(correctionProblem(icd, { note: "Code falsch" }, ctx)).toMatch(/nur die Ärztin/);
    expect(correctionProblem(icd, { note: "Code falsch", basis: "typo" }, ctx)).toBeNull();
    for (const on of ["", "2026-09-30", "2026-12-16", "2026-11-31"]) expect(correctionProblem(icd, { note: "Code falsch", basis: "doctor", doctorChangedOn: on }, ctx), on).not.toBeNull();
    expect(correctionProblem(icd, { note: "Code falsch", basis: "doctor", doctorChangedOn: "2026-11-20" }, ctx)).toBeNull();
  });
});
