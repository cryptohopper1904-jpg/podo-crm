import { describe, expect, it } from "vitest";
import { bildeAbrechnungsfall, type PodoHeroPatient, type PodoHeroVerordnung, type PreisSnapshot, type PreisSnapshotZeile } from "./adapter";
import { fallBetraege, pauschaleFuerFall } from "./betraege";
import { erzeugeNutzdatendatei, pruefeNutzdatendatei } from "./index";
import { TEST_IK, testDatei, testFall1 } from "./fixtures/testdaten";

/**
 * § 302-Export nach dem 01.01.2027: Pauschale je Verordnung 15 € statt 10 € (§ 61 Satz 3 SGB V i. d. F. BGBl. 2026 I
 * Nr. 228), maßgeblich der erste Behandlungstag (Vertrag Podologie § 8 Abs. 2 Satz 3). Eine Datei kann beide Beträge
 * enthalten – die Pauschale wird deshalb je Fall aus dem frühesten Leistungsdatum abgeleitet.
 */
const fallMit = (belegnummer: string, daten: string[]) => {
  const f = testFall1();
  f.belegnummer = belegnummer;
  f.leistungen = daten.map((datum) => ({ positionsnummer: "99901", anzahl: 1, einzelpreisCent: 3555, datum, zuzahlungsfaehig: true }));
  return f;
};

describe("Pauschale je Fall nach dem ersten Leistungsdatum", () => {
  it("pauschaleFuerFall: frühestes Leistungsdatum entscheidet (31.12.2026 → 10 €, 01.01.2027 → 15 €)", () => {
    expect(pauschaleFuerFall(fallMit("1", ["2026-12-31"]))).toBe(1000);
    expect(pauschaleFuerFall(fallMit("1", ["2027-01-01"]))).toBe(1500);
    expect(pauschaleFuerFall(fallMit("1", ["2027-01-12", "2026-12-29"]))).toBe(1000);
    expect(pauschaleFuerFall(fallMit("1", ["2027-01-04", "2027-02-01"]))).toBe(1500);
    expect(pauschaleFuerFall({ leistungen: [] })).toBe(1000);
  });

  it("fallBetraege ohne Angabe: gesetzliche Pauschale je Fall; mit Angabe übersteuert", () => {
    const dez = fallBetraege(fallMit("1", ["2026-12-29", "2027-01-12"]), 10, undefined);
    expect(dez).toMatchObject({ bruttoCent: 7110, prozentualeZuzahlungCent: 712, pauschaleZuzahlungCent: 1000, gesetzlicheZuzahlungCent: 1712 });
    const jan = fallBetraege(fallMit("2", ["2027-01-04", "2027-02-01"]), 10, undefined);
    expect(jan).toMatchObject({ bruttoCent: 7110, prozentualeZuzahlungCent: 712, pauschaleZuzahlungCent: 1500, gesetzlicheZuzahlungCent: 2212 });
    expect(fallBetraege(fallMit("2", ["2027-01-04"]), 10, 1000).pauschaleZuzahlungCent).toBe(1000);
  });

  it("Deckelung 2027: höchstens Brutto − prozentuale Zuzahlung (12,00 € Brutto → 10,80 €)", () => {
    const f = fallMit("1", ["2027-01-04"]);
    f.leistungen[0].einzelpreisCent = 1200;
    expect(fallBetraege(f, 10, undefined)).toMatchObject({ prozentualeZuzahlungCent: 120, pauschaleZuzahlungCent: 1080 });
    f.leistungen[0].datum = "2026-12-30";
    expect(fallBetraege(f, 10, undefined)).toMatchObject({ prozentualeZuzahlungCent: 120, pauschaleZuzahlungCent: 1000 });
  });

  it("Zuzahlungsbefreit (ZK 1) bleibt ohne Pauschale", () => {
    const f = fallMit("1", ["2027-01-04"]);
    f.zuzahlungskennzeichen = "1";
    expect(fallBetraege(f, 10, undefined).gesetzlicheZuzahlungCent).toBe(0);
  });
});

describe("Nutzdatendatei Januar 2027 mit gemischten Fällen", () => {
  it("eine Datei: Verordnung mit Beginn im Dezember (BES 10,00) neben Beginn im Januar (BES 15,00)", () => {
    const d = testDatei({ erstellt: { datum: "2027-02-01", uhrzeit: "09:30" }, abrechnungsmonat: 1 });
    expect(d.zuzahlungPauschaleCent).toBeUndefined();
    d.leistungserbringer[0].kostentraeger[0].rechnungen = [
      { kasseIk: TEST_IK.kasse, kasseName: "Testkasse Nord", rechnungsnummer: "2027-01/0001", rechnungsdatum: "2027-02-01", verarbeitungskennzeichen: "01", faelle: [fallMit("1", ["2026-12-29", "2027-01-12"]), fallMit("2", ["2027-01-04", "2027-01-25"])] },
    ];
    expect(pruefeNutzdatendatei(d)).toEqual([]);
    const r = erzeugeNutzdatendatei(d);
    // BES: Brutto + gesetzliche Zuzahlung + prozentuale Zuzahlung + pauschaler Zuzahlungsbetrag
    expect(r.text).toContain("BES+71,10+17,12+7,12+10,00'");
    expect(r.text).toContain("BES+71,10+22,12+7,12+15,00'");
    // Rechnungsbetrag = Brutto − Zuzahlung über beide Fälle: 142,20 − 39,24
    expect(r.gesamtrechnungen[0].summen[0]).toEqual({ status: "00", rechnungsbetragCent: 14220 - 3924, bruttoCent: 14220, zuzahlungCent: 3924 });
  });
});

describe("Adapter: Gegenrechnung des Preis-Snapshots mit 10 € / 15 €", () => {
  const vo: PodoHeroVerordnung = { id: "v1", issuedAt: "2026-12-22", diagnosisGroup: "DF", icd10: "E11.74", homeVisit: false, urgent: false, copaymentExempt: false, therapyReportRequested: false, source: "paper" };
  const patient: PodoHeroPatient = { lastName: "Test", firstName: "Toni", birthDate: "1960-01-01", insuranceNumber: "X000000003", insuranceStatus: "1000000", insurerIk: "990020015" };
  const ergaenzung = { verordnungsart: "03" as const, leitsymptomatik: { art: "heilmittelrichtlinie" as const, a: true, b: false, c: false, patientenindividuell: false } };
  const P78020 = (date: string): PreisSnapshotZeile => ({ date, position: "78020", units: 1, priceCents: 5192, copayCents: 519, minor: false, exempt: false });
  const snapshot = (lines: PreisSnapshotZeile[], flatFeeCents: number): PreisSnapshot => ({ lines, flatFeeCents, complete: true });

  it("Verordnung vom 22.12.2026, Beginn 04.01.2027, Snapshot mit 1500 Cent → keine Abweichung", () => {
    const r = bildeAbrechnungsfall("1", vo, patient, snapshot([P78020("2027-01-04"), P78020("2027-02-01")], 1500), ergaenzung);
    expect(r.fehlendeAngaben).toEqual([]);
    expect(r.abweichungen).toEqual([]);
    expect(fallBetraege(r.fall, 10, undefined)).toMatchObject({ prozentualeZuzahlungCent: 1038, pauschaleZuzahlungCent: 1500, gesetzlicheZuzahlungCent: 2538 });
  });

  it("Beginn 29.12.2026, Rest im Januar, Snapshot mit 1000 Cent → keine Abweichung", () => {
    const r = bildeAbrechnungsfall("1", vo, patient, snapshot([P78020("2026-12-29"), P78020("2027-01-26")], 1000), ergaenzung);
    expect(r.abweichungen).toEqual([]);
    expect(fallBetraege(r.fall, 10, undefined).pauschaleZuzahlungCent).toBe(1000);
  });

  it("falscher Betrag im Snapshot wird gemeldet (Beginn 2027 mit 1000 Cent; Beginn 2026 mit 1500 Cent)", () => {
    const zuWenig = bildeAbrechnungsfall("1", vo, patient, snapshot([P78020("2027-01-04")], 1000), ergaenzung);
    expect(zuWenig.abweichungen).toContainEqual("Pauschale im Preis-Snapshot 1000 Cent, berechnet 1500 Cent.");
    const zuViel = bildeAbrechnungsfall("1", vo, patient, snapshot([P78020("2026-12-29")], 1500), ergaenzung);
    expect(zuViel.abweichungen).toContainEqual("Pauschale im Preis-Snapshot 1500 Cent, berechnet 1000 Cent.");
  });
});
