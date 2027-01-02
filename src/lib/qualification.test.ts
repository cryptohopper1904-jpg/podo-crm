import { describe, expect, it } from "vitest";
import { DEFAULT_REGULATIONS, imprintSettings, isKnownProfession } from "./imprint";
import { LIMITS } from "./practice-documents";
import { licenceImprintLine, needsPrescription, nextDocumentTitle, parseQualification, personTitle, QUALIFICATION_LIMITS, qualificationTitle, readQualification, signatureLine, titleConflict, type Qualification } from "./qualification";

const TODAY = "2027-01-02";
const input = { qualificationKind: "hp_podology", licenceHolder: " Mara Muster ", licenceTitleForm: "f", licenceAuthority: "Landkreis Musterland", licenceIssuedOn: "2025-03-01", licenceConfirmed: "on" };
const sectoral: Qualification = { kind: "hp_podology", holder: "Mara Muster", titleForm: "f", authority: "Landkreis Musterland", issuedOn: "2025-03-01" };

describe("Qualifikation (Heilpraktikergesetz)", () => {
  it("prüft die Angaben zur Erlaubnis", () => {
    expect(parseQualification(input, TODAY)).toEqual({ value: sectoral });
    expect(parseQualification({ qualificationKind: "podologist", licenceHolder: "egal" }, TODAY)).toEqual({ value: { kind: "podologist" } });
    for (const bad of [{ qualificationKind: "arzt" }, { licenceHolder: " " }, { licenceTitleForm: "x" }, { licenceAuthority: "" }, { licenceIssuedOn: "2027-01-03" }, { licenceIssuedOn: "2025-02-30" }, { licenceConfirmed: undefined }])
      expect(parseQualification({ ...input, ...bad }, TODAY)).toHaveProperty("error");
  });

  it("die beschränkte Erlaubnis steht nie ohne Zusatz", () => {
    for (const titleForm of ["f", "m", "n"] as const) expect(qualificationTitle({ ...sectoral, titleForm })).toMatch(/eingeschränkt auf das Gebiet der Podologie/);
    expect(qualificationTitle({ ...sectoral, kind: "hp_full" })).toBe("Mara Muster: Heilpraktikerin");
    expect(qualificationTitle({ kind: "podologist" })).toBeNull();
  });

  it("Belege: eigener Text bleibt, automatischer folgt der Auswahl", () => {
    const auto = qualificationTitle(sectoral);
    expect(nextDocumentTitle(null, null, sectoral)).toBe(auto);
    expect(nextDocumentTitle("Podologin (staatl. anerkannt)", null, sectoral)).toBe("Podologin (staatl. anerkannt)");
    expect(nextDocumentTitle(auto, sectoral, { kind: "podologist" })).toBeNull();
  });

  it("Unterschrift: Bezeichnung nur bei der Person mit Erlaubnis", () => {
    const auto = qualificationTitle(sectoral);
    expect(signatureLine("Max Muster", auto, sectoral)).toBe("Max Muster");
    expect(signatureLine("Mara Muster", auto, sectoral)).toBe(`Mara Muster, ${personTitle(sectoral)}`);
    expect(signatureLine("Max Muster", "Podologie-Team", sectoral)).toBe("Max Muster, Podologie-Team");
    expect(signatureLine(null, null, null)).toBe("");
  });

  it("eigener Text, der der Erlaubnis widerspricht, wird erkannt", () => {
    expect(titleConflict("Podologin und Heilpraktikerin", { kind: "podologist" })).toMatch(/keine angegeben/);
    expect(titleConflict("Podologin und Heilpraktikerin", sectoral)).toMatch(/Zusatz/);
    expect(titleConflict("Heilpraktikerin auf dem Gebiet der Podologie", sectoral)).toBeNull();
    expect(titleConflict(qualificationTitle(sectoral), sectoral)).toBeNull();
    expect(titleConflict("Podologin", { kind: "podologist" })).toBeNull();
    expect(titleConflict("Heilpraktikerin", null)).toBeNull();
  });

  it("längster Name passt samt Bezeichnung in die Fußzeile der Belege", () => {
    const holder = "x".repeat(QUALIFICATION_LIMITS.holder);
    for (const titleForm of ["f", "m", "n"] as const) expect(qualificationTitle({ ...sectoral, holder, titleForm })!.length).toBeLessThanOrEqual(LIMITS.qualification);
  });

  it("Berufsbezeichnung im Impressum: sektorale Bezeichnung ist auswählbar", () => {
    const profession = "Podologin & Heilpraktikerin eingeschränkt auf das Gebiet der Podologie (Sektorale Heilpraktikerin)";
    expect(isKnownProfession(profession)).toBe(true);
    expect(imprintSettings({ imprint: { profession } })).toMatchObject({ profession, regulations: DEFAULT_REGULATIONS });
    expect(titleConflict(profession, sectoral)).toBeNull();
    expect(titleConflict(profession, { kind: "podologist" })).toMatch(/keine angegeben/);
  });

  it("Impressum und Hinweis zur Verordnung", () => {
    const settings = { qualification: sectoral };
    expect(readQualification(settings)).toEqual(sectoral);
    expect(imprintSettings(settings).licence).toBe("Mara Muster: Erlaubnis zur Ausübung der Heilkunde nach § 1 Heilpraktikergesetz, beschränkt auf das Gebiet der Podologie, erteilt durch Landkreis Musterland. Regelungen: Heilpraktikergesetz und Erste Durchführungsverordnung, abrufbar unter gesetze-im-internet.de");
    expect(licenceImprintLine({})).toBe("");
    expect(licenceImprintLine({ qualification: { kind: "podologist" } })).toBe("");
    expect([needsPrescription(settings), needsPrescription({}), needsPrescription({ qualification: { kind: "podologist" } })]).toEqual([false, false, true]);
  });
});
