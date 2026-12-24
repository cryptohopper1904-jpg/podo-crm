import { describe, expect, it } from "vitest";
import { copaymentBreakdown, copaymentCollectedLabel, copaymentExpectedNote, copaymentFormVisible, copaymentReceiptLines, copaymentStateLabel, legacyCopayment, legacyCopaymentNote, legacyEndedText } from "./copayment";
import { priceSnapshot } from "./prescription";
import { priceFor } from "./podologie-verguetung";

const day = "2026-08-03";

describe("Zuzahlungsquittung: Aufteilung je Position + Pauschale", () => {
  it("summiert den 10-%-Anteil je Position aus dem Snapshot, Pauschale gedeckelt wie dort", () => {
    const snap = priceSnapshot({
      positions: [{ position: "78020", label: "groß", units: 2 }, { position: "79933", label: "Hausbesuch", units: 2 }],
      treatmentDates: [day, "2026-09-01"],
      birthDate: "1950-01-01",
      exemptions: [],
      computedOn: day,
    });
    const b = copaymentBreakdown(snap);
    expect(b.positions.map((p) => p.position)).toEqual(["78020", "79933"]);
    expect(b.positions[0]).toEqual({ position: "78020", units: 2, cents: 2 * priceFor("78020", day)!.copayCents! });
    expect(b.flatCents).toBe(1000);
    expect(b.totalCents).toBe(snap.copaymentCents);
  });

  it("Position ohne Zuzahlung (78530) und befreite Tage tauchen nicht auf", () => {
    const snap = priceSnapshot({
      positions: [{ position: "78610", label: "Spange", units: 1 }, { position: "78530", label: "Therapiebericht", units: 1 }],
      treatmentDates: [day],
      birthDate: "1950-01-01",
      exemptions: [],
      computedOn: day,
    });
    const b = copaymentBreakdown(snap);
    expect(b.positions.map((p) => p.position)).toEqual(["78610"]);
    const exempt = copaymentBreakdown(priceSnapshot({ positions: [{ position: "78020", label: "groß", units: 1 }], treatmentDates: [day], birthDate: "1950-01-01", exemptions: [{ validFrom: "2026-01-01", validTo: "2026-12-31" }], computedOn: day }));
    expect(exempt).toEqual({ positions: [], flatCents: 0, totalCents: 0 });
  });

  it("Quittungszeilen: genau die berechnete Zuzahlung → je Position + Pauschale, sonst eine Zeile; Hinweis bei Teilbetrag", () => {
    const b = { positions: [{ position: "78020", units: 2, cents: 1000 }], flatCents: 1000, totalCents: 2000 };
    expect(copaymentReceiptLines(b, 2000, { prescriptionLabel: "Heilmittelverordnung vom 01.08.2026", positionLabel: () => "Podologische Behandlung (groß)" })).toEqual([
      { description: "Zuzahlung 10 % – Pos. 78020 Podologische Behandlung (groß) (2 Einheiten)", cents: 1000 },
      { description: "Zuzahlung je Verordnung (Verordnungsblattgebühr)", cents: 1000 },
    ]);
    expect(copaymentReceiptLines(b, 500, { prescriptionLabel: "Heilmittelverordnung vom 01.08.2026" })).toEqual([{ description: "Zuzahlung zur Heilmittelverordnung vom 01.08.2026", cents: 500 }]);
    expect(copaymentReceiptLines(null, 500, { prescriptionLabel: "X" })).toHaveLength(1);
    expect(copaymentExpectedNote(b, 2000, 0)).toBeNull();
    expect(copaymentExpectedNote(b, 500, 0)).toBe("Berechnete Zuzahlung 20,00 € (Pos. 78020: 10,00 €, je Verordnung: 10,00 €), offen nach dieser Zahlung 15,00 €.");
    expect(copaymentExpectedNote(b, 500, 1500)).toBe("Berechnete Zuzahlung 20,00 € (Pos. 78020: 10,00 €, je Verordnung: 10,00 €), bereits quittiert 15,00 €.");
  });
});

describe("Paket-B-Nachzug: Altvermerk und quittierte Beträge getrennt", () => {
  const b = { positions: [{ position: "78020", units: 2, cents: 1000 }], flatCents: 1000, totalCents: 2000 };
  it("Hinweis auf der Quittung: „bereits quittiert“ nur für ZZ-Belege, Altvermerk gesondert", () => {
    expect(copaymentExpectedNote(b, 500, 1000, 500)).toBe("Berechnete Zuzahlung 20,00 € (Pos. 78020: 10,00 €, je Verordnung: 10,00 €), bereits quittiert 10,00 €, Altvermerk 5,00 €.");
    expect(copaymentExpectedNote(b, 500, 0, 500)).toBe("Berechnete Zuzahlung 20,00 € (Pos. 78020: 10,00 €, je Verordnung: 10,00 €), Altvermerk 5,00 €, offen nach dieser Zahlung 10,00 €.");
    expect(copaymentExpectedNote(b, 1500, 0, 500)).toBe("Berechnete Zuzahlung 20,00 € (Pos. 78020: 10,00 €, je Verordnung: 10,00 €), Altvermerk 5,00 €.");
  });
  it("Akte: Beschriftung trennt quittiert und Altvermerk", () => {
    expect(copaymentCollectedLabel(1500, 0)).toBe("quittiert 15,00 €");
    expect(copaymentCollectedLabel(0, 500)).toBe("Altvermerk 5,00 €");
    expect(copaymentCollectedLabel(1500, 500)).toBe("quittiert 15,00 € · Altvermerk 5,00 €");
    expect(copaymentCollectedLabel(0, 0)).toBeNull();
  });
  it("Belegtext Altvermerk: mit Betrag „vermerkt: X € – angerechnet“, ohne Betrag mit der gespeicherten Zuzahlung", () => {
    const at = new Date("2026-01-10T10:00:00Z");
    expect(legacyCopaymentNote(legacyCopayment({ copaymentPaidAt: at, copaymentPaidCents: 1500, copaymentCents: 2000 })!)).toBe(
      "Früher als „Zuzahlung erhalten“ vermerkt: 15,00 € – angerechnet (ohne Beleg in PodoHero).",
    );
    expect(legacyCopaymentNote(legacyCopayment({ copaymentPaidAt: at, copaymentPaidCents: null, copaymentCents: 2000 })!)).toBe(
      "Früher als „Zuzahlung erhalten“ ohne Betrag vermerkt – angerechnet mit der in der Verordnung gespeicherten Zuzahlung 20,00 € (ohne Beleg in PodoHero).",
    );
  });
  it("Altvermerk ohne Betrag und mit berechneter Zuzahlung 0 (oder ohne) gilt als voll erhalten – keine Quittung über bereits Erhaltenes", () => {
    const at = new Date("2026-01-10T10:00:00Z");
    expect(legacyCopayment({ copaymentPaidAt: null, copaymentPaidCents: null, copaymentCents: 2000 })).toBeNull();
    expect(legacyCopayment({ copaymentPaidAt: at, copaymentPaidCents: null, copaymentCents: 0 })).toMatchObject({ cents: 0, full: true });
    expect(legacyCopayment({ copaymentPaidAt: at, copaymentPaidCents: null, copaymentCents: null })).toMatchObject({ cents: 0, full: true });
    expect(legacyCopayment({ copaymentPaidAt: at, copaymentPaidCents: null, copaymentCents: 2000 })).toMatchObject({ cents: 2000, full: false });
    expect(legacyCopayment({ copaymentPaidAt: at, copaymentPaidCents: 700, copaymentCents: 0 })).toMatchObject({ cents: 700, full: false });
  });
  it("Formular in der Akte: manuell nur, solange nicht durch Altvermerk erledigt; berechnet nur bei offenem Betrag", () => {
    expect(copaymentFormVisible({ manual: true, openCents: null })).toBe(true);
    expect(copaymentFormVisible({ manual: true, openCents: 0 })).toBe(false);
    expect(copaymentFormVisible({ manual: false, openCents: 0 })).toBe(false);
    expect(copaymentFormVisible({ manual: false, openCents: 300 })).toBe(true);
  });
});

describe("Stand der Zuzahlung in der Abrechnungsliste", () => {
  it("Leistungen je Tag noch nicht bestätigt: kein Häkchen, solange der Betrag nicht feststeht", () => {
    const due = { manual: false, expectedCents: 1575, openCents: 0, overpaidCents: 0, distributionOpen: true };
    expect(copaymentStateLabel(due, 0)).toBe("noch nicht bestätigt");
    expect(copaymentStateLabel({ ...due, distributionOpen: false }, 1575).replace(/\u00a0/g, " ")).toBe("15,75 € ✓");
  });
});

describe("Altvermerk an einer stornierten Verordnung", () => {
  const paid = legacyCopayment({ copaymentPaidAt: "2026-01-05", copaymentPaidCents: 1519, copaymentCents: 1519 });
  const cancelled = { untreatedEnd: null, cancelledTreated: true };
  it("sagt, dass vielleicht Geld zurückzuzahlen ist – ohne nach dem Storno eines Belegs zu klingen", () => {
    const text = legacyEndedText(paid, cancelled)!;
    expect(text).toMatch(/Die Verordnung ist storniert.*15,19 € bezahlt wurden.*zurückzahlen.*Quittung dazu gibt es in PodoHero nicht/);
    expect(text).not.toMatch(/Altvermerk|Quittung stornieren|Beleg/);
    expect(legacyEndedText(paid, { untreatedEnd: "expired", cancelledTreated: false, backdatable: false })).toMatch(/ohne Behandlung verfallen, eine Zuzahlung fällt nicht an\. Früher/);
  });
  it("automatisch verfallen: weist auf eine noch nachtragbare Behandlung hin", () => {
    expect(legacyEndedText(paid, { untreatedEnd: "expired", cancelledTreated: false, backdatable: true })).toMatch(/fällt nicht an \(außer es wird noch eine Behandlung nachgetragen\)\. Früher/);
    expect(legacyEndedText(paid, { ...cancelled, backdatable: true })).not.toMatch(/nachgetragen/);
  });
  it("ohne Betrag kein erfundener Betrag; laufende Verordnung oder kein Vermerk: kein Hinweis", () => {
    expect(legacyEndedText(legacyCopayment({ copaymentPaidAt: "2026-01-05", copaymentPaidCents: null, copaymentCents: 1000 }), cancelled)).not.toMatch(/\d/);
    expect(legacyEndedText(paid, { untreatedEnd: null, cancelledTreated: false })).toBeNull();
    expect(legacyEndedText(null, cancelled)).toBeNull();
  });
});
