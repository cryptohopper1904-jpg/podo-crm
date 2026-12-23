import { describe, expect, it } from "vitest";
import { evaluatePrescription, priceSnapshot, RULES_VERSION } from "./prescription";
import { bookableOn, type BackdatablePrescription } from "./prescription-bookable";
import { askTreatmentStart, startedElsewhereOn, treatmentStart, treatmentStartProblem, treatmentStartUnclear, withTreatmentStart } from "./treatment-start";
import { bildeAbrechnungsfall } from "@/lib/gkv302/adapter";
import { snapshotAus } from "@/lib/gkv302/direktabrechnung";

const VO = { rulesVersion: "import-tinana", issuedAt: "2026-12-10", importData: null as unknown };

describe("Behandlungsbeginn vor PodoHero", () => {
  it("liest nur gültige Angaben und behält die übrigen Herkunftsdaten", () => {
    expect(treatmentStart(null)).toBeNull();
    expect(treatmentStart({ treatmentStart: { on: "gestern" } })).toBeNull();
    expect(treatmentStart({ treatmentStart: { on: null } })).toEqual({ on: null });
    const data = withTreatmentStart({ source: "tinana" }, { on: "2026-12-15" });
    expect(data).toEqual({ source: "tinana", treatmentStart: { on: "2026-12-15" } });
    expect(startedElsewhereOn(data)).toBe("2026-12-15");
    expect(withTreatmentStart(data, null)).toEqual({ source: "tinana" });
    expect(withTreatmentStart({ treatmentStart: { on: null } }, null)).toBeNull();
  });

  it("unklar nur, wenn der Betrag wirklich davon abhängt", () => {
    expect(treatmentStartUnclear(VO, ["2027-01-14"], "2027-01-20")).toBe(true);
    expect(treatmentStartUnclear(VO, [], "2027-01-02")).toBe(true);
    expect(treatmentStartUnclear(VO, [], "2026-12-30")).toBe(false);
    expect(treatmentStartUnclear(VO, ["2026-12-20"], "2027-01-20")).toBe(false);
    expect(treatmentStartUnclear({ ...VO, issuedAt: "2027-01-02" }, ["2027-01-14"], "2027-01-20")).toBe(false);
    expect(treatmentStartUnclear({ ...VO, rulesVersion: RULES_VERSION }, ["2027-01-14"], "2027-01-20")).toBe(false);
    expect(treatmentStartUnclear({ ...VO, importData: { treatmentStart: { on: null } } }, ["2027-01-14"], "2027-01-20")).toBe(false);
  });

  it("prüft das Datum", () => {
    const p = (d: string) => treatmentStartProblem(d, VO, "2027-01-14", "2027-01-20");
    expect(p("2026-12-10")).toBeNull();
    expect(p("2027-01-14")).toBeNull();
    for (const bad of ["2026-02-30", "x", "2026-12-09", "2027-01-15", "2027-02-01"]) expect(p(bad)).toBeTruthy();
  });

  it("Befreiung und Alter für die Pauschale richten sich nach dem früheren Beginn", () => {
    const snap = (extra: object) => priceSnapshot({ positions: [{ position: "78020", label: "groß", units: 1 }], treatmentDates: ["2027-01-14"], birthDate: "1950-01-01", exemptions: [], computedOn: "2027-01-20", ...extra });
    expect(snap({})).toMatchObject({ flatFeeCents: 1500 });
    expect(snap({})).not.toHaveProperty("firstTreatmentOn");
    expect(snap({ startedOn: "2026-12-15" })).toMatchObject({ flatFeeCents: 1000, firstTreatmentOn: "2026-12-15" });
    expect(snap({ startedOn: "2027-01-14" })).not.toHaveProperty("firstTreatmentOn");
    expect(snap({ startedOn: "2026-12-15", exemptions: [{ validFrom: "2026-01-01", validTo: "2026-12-31" }] })).toMatchObject({ flatFeeCents: 0, copaymentCents: 519 });
    expect(snap({ startedOn: "2026-12-15", birthDate: "2009-01-01" })).toMatchObject({ flatFeeCents: 0, copaymentCents: 519 });
  });

  it("Beginn im anderen Programm wahrt die Beginnfrist, ein zu später Beginn fällt auf", () => {
    const base = { issuedAt: "2026-12-01", urgent: false, units: 3, status: "open", treatmentDates: [], today: "2027-01-10", rulesVersion: RULES_VERSION, importedOn: "2027-01-05" };
    expect(evaluatePrescription(base).expiry).toBe("start_missed");
    expect(evaluatePrescription({ ...base, startedOn: "2026-12-10" })).toMatchObject({ expiry: null, startState: "started" });
    expect(evaluatePrescription({ ...base, startedOn: "2027-01-08" })).toMatchObject({ light: "red", messages: expect.arrayContaining([expect.stringContaining("nach der Frist")]) });
    const vo: BackdatablePrescription = { id: "v", issuedAt: base.issuedAt, urgent: false, units: 3, status: "open", expiredReason: null, diagnosisGroup: "DF", frequency: null, startBy: null, reopenedAt: null, rulesVersion: RULES_VERSION, importedOn: base.importedOn, dates: [] };
    expect(bookableOn(vo, "2027-01-10", "2027-01-10")).toBeNull();
    expect(bookableOn({ ...vo, startedOn: "2026-12-10" }, "2027-01-10", "2027-01-10")).not.toBeNull();
  });

  it("§ 302: Gegenrechnung kennt den früheren Beginn (10 € statt 15 €)", () => {
    const fall = (startedOn?: string) =>
      bildeAbrechnungsfall(
        "1",
        { id: "v", issuedAt: "2026-12-10", doctorLanr: "123456601", doctorBsnr: "123456789", diagnosisGroup: "DF", icd10: "E11.74", homeVisit: false, urgent: false, copaymentExempt: false, therapyReportRequested: false, externalRef: null, source: "paper" },
        { lastName: "Musterfrau", firstName: "Erika", birthDate: "1950-01-01", street: "Weg 1", zip: "10115", city: "Berlin", insuranceNumber: "A000500015", insuranceStatus: "1", insurerIk: "109911114" } as never,
        snapshotAus(priceSnapshot({ positions: [{ position: "78020", label: "groß", units: 1 }], treatmentDates: ["2027-01-14"], birthDate: "1950-01-01", exemptions: [], computedOn: "2027-01-20", startedOn }))!,
        { verordnungsart: "03", leitsymptomatik: { art: "heilmittelrichtlinie", a: true, b: false, c: false, patientenindividuell: false }, befreiungszeitraeume: [] } as never,
      );
    expect(fall().abweichungen).toEqual([]);
    expect(fall("2026-12-15").abweichungen).toEqual([]);
    expect(fall("2026-12-15").fall?.behandlungsbeginn).toBe("2026-12-15");
  });

  it("§ 302: Befreiung wechselt nach dem früheren Beginn → Pauschale nach dem Stand am tatsächlichen Beginn", () => {
    const fall = (befreiungen: { validFrom: string; validTo: string }[], birthDate = "1950-01-01") =>
      bildeAbrechnungsfall(
        "1",
        { id: "v", issuedAt: "2026-12-10", doctorLanr: "123456601", doctorBsnr: "123456789", diagnosisGroup: "DF", icd10: "E11.74", homeVisit: false, urgent: false, copaymentExempt: false, therapyReportRequested: false, externalRef: null, source: "paper" },
        { lastName: "Musterfrau", firstName: "Erika", birthDate, street: "Weg 1", zip: "10115", city: "Berlin", insuranceNumber: "A000500015", insuranceStatus: "1", insurerIk: "109911114" } as never,
        snapshotAus(priceSnapshot({ positions: [{ position: "78020", label: "groß", units: 1 }], treatmentDates: ["2027-01-14"], birthDate, exemptions: befreiungen, computedOn: "2027-01-20", startedOn: "2026-12-15" }))!,
        { verordnungsart: "03", leitsymptomatik: { art: "heilmittelrichtlinie", a: true, b: false, c: false, patientenindividuell: false }, befreiungen } as never,
      );
    // befreit am Beginn, danach zuzahlungspflichtig: 10 % ohne Pauschale
    const bis = fall([{ validFrom: "2026-01-01", validTo: "2026-12-31" }]);
    expect(bis.abweichungen).toEqual([]);
    expect(bis.fall).toMatchObject({ zuzahlungskennzeichen: "5", pauschaleZuzahlung: false });
    // zuzahlungspflichtig am Beginn, danach befreit: nur Pauschale
    const ab = fall([{ validFrom: "2027-01-01", validTo: "2027-12-31" }]);
    expect(ab.abweichungen).toEqual([]);
    expect(ab.fall).toMatchObject({ zuzahlungskennzeichen: "4", pauschaleZuzahlung: true });
    // 18. Geburtstag dazwischen
    expect(fall([], "2009-01-01").abweichungen).toEqual([]);
  });

  it("„Korrektur nötig“: nach dem Beginn nur fragen, wenn der Betrag davon abhängt", () => {
    const vo = (issuedAt: string, status = "correction_needed") => ({ rulesVersion: "import-tinana", issuedAt, status, importData: null });
    const ask = (v: ReturnType<typeof vo>, dates: string[]) => askTreatmentStart(v, { unclear: treatmentStartUnclear(v, dates, "2027-02-01"), receipts: 0 });
    expect(ask(vo("2027-01-05"), ["2027-01-10"])).toBe(false);
    expect(ask(vo("2026-12-10"), ["2026-12-15"])).toBe(false);
    expect(ask(vo("2026-12-10"), ["2027-01-10"])).toBe(true);
    expect(ask(vo("2027-01-05", "active"), ["2027-01-10"])).toBe(true);
  });
});
