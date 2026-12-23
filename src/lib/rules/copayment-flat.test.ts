import { describe, expect, it } from "vitest";
import { taxNotes } from "../invoice-view";
import { buildInvoiceSnapshot, copaymentNoteFor, readInvoiceSnapshot } from "../invoice-snapshot";
import { COPAYMENT_LEGAL_NOTE, copaymentBreakdown, copaymentLegalNote, copaymentReceiptLines } from "./copayment";
import { COPAYMENT_FLAT_CHANGE_DATE, copaymentFlatCents, copaymentFlatChangeNote } from "./copayment-flat";
import { RULES_VERSION, hasAnlage3Fields, priceSnapshot } from "./prescription";

/**
 * Zuzahlung je Verordnung ab 01.01.2027: 15 € statt 10 € – § 61 Satz 3 SGB V i. d. F. des
 * GKV-Beitragssatzstabilisierungsgesetzes (BGBl. 2026 I Nr. 228, Art. 1 Nr. 23, Art. 8 Abs. 2). Maßgeblich ist der erste
 * Behandlungstag der Verordnung (Vertrag Podologie § 8 Abs. 2 Satz 3). Alle Daten hier sind fest (kein „heute“).
 * Preise ab 01.07.2026 (Anlage 2 § 3 Abs. 2): 78020 51,92 € / davon Zuzahlung 5,19 €; 78030 3,57 € / 0,36 €.
 */
describe("Zuzahlung je Verordnung 2027: Stichtag am ersten Behandlungstag", () => {
  const adult = { birthDate: "1950-01-01", exemptions: [] };
  const gross = (units: number) => [{ position: "78020", label: "groß", units }];
  const snap = (treatmentDates: string[], extra: Partial<Parameters<typeof priceSnapshot>[0]> = {}) =>
    priceSnapshot({ positions: gross(treatmentDates.length), treatmentDates, ...adult, computedOn: "2027-02-01", ...extra });

  it("copaymentFlatCents: 31.12.2026 → 10 €, 01.01.2027 → 15 € (auch aus einem Zeitstempel)", () => {
    expect(COPAYMENT_FLAT_CHANGE_DATE).toBe("2027-01-01");
    expect(copaymentFlatCents("2026-12-31")).toBe(1000);
    expect(copaymentFlatCents("2027-01-01")).toBe(1500);
    expect(copaymentFlatCents("2025-07-01")).toBe(1000);
    expect(copaymentFlatCents("2028-03-15")).toBe(1500);
    expect(copaymentFlatCents("2027-01-01T08:00:00+01:00")).toBe(1500);
    expect(copaymentFlatCents(null)).toBe(1000);
  });

  it("Regelwerk hochgezählt, Format „podo-JJJJ-MM…“ bleibt", () => {
    expect(RULES_VERSION).toBe("podo-2026-12-anlage3-2025-06-zz2027");
    expect(hasAnlage3Fields(RULES_VERSION)).toBe(true);
  });

  it("erster Behandlungstag 31.12.2026 → 10 €; 01.01.2027 → 15 €", () => {
    const dez = snap(["2026-12-31"]);
    expect(dez).toMatchObject({ remedyCents: 5192, copaymentPercentCents: 519, flatFeeCents: 1000, copaymentCents: 1519, complete: true });
    const jan = snap(["2027-01-01"]);
    expect(jan).toMatchObject({ remedyCents: 5192, copaymentPercentCents: 519, flatFeeCents: 1500, copaymentCents: 2019, complete: true });
    expect(jan.rulesVersion).toBe(RULES_VERSION);
  });

  it("Verordnung vom Dezember (Ausstellung 22.12.2026), erste Behandlung 04.01.2027 → 15 € – das Ausstellungsdatum spielt keine Rolle", () => {
    // priceSnapshot kennt das Ausstellungsdatum gar nicht: nur die Behandlungstage
    const s = snap(["2027-01-04", "2027-02-01", "2027-03-01"]);
    expect(s.flatFeeCents).toBe(1500);
    expect(s.copaymentCents).toBe(3 * 519 + 1500);
  });

  it("Beginn im Dezember, Rest im Januar → es bleibt bei 10 € (10-%-Anteil je Behandlungstag unverändert)", () => {
    const s = snap(["2026-12-29", "2027-01-12", "2027-02-09"]);
    expect(s.flatFeeCents).toBe(1000);
    expect(s.copaymentPercentCents).toBe(3 * 519);
    expect(s.copaymentCents).toBe(3 * 519 + 1000);
    // Reihenfolge der Eingabe egal: der früheste Tag zählt
    expect(snap(["2027-02-09", "2026-12-29", "2027-01-12"]).flatFeeCents).toBe(1000);
  });

  it("Erfassungszeitpunkt (computedOn) spielt keine Rolle", () => {
    expect(snap(["2026-12-30"], { computedOn: "2027-03-01" }).flatFeeCents).toBe(1000);
    expect(snap(["2027-01-05"], { computedOn: "2026-12-20" }).flatFeeCents).toBe(1500);
  });

  it("Deckelung min(15 €, Kosten − 10 %): nur 78030 (3,57 €) → 0,36 € + 3,21 €; Kosten 14,28 € → Pauschale 12,84 €", () => {
    const klein = priceSnapshot({ positions: [{ position: "78030", label: "Befundung", units: 1 }], treatmentDates: ["2027-01-04"], ...adult, computedOn: "2027-01-05" });
    expect(klein).toMatchObject({ remedyCents: 357, copaymentPercentCents: 36, flatFeeCents: 321, copaymentCents: 357 });
    // 4 × 78030 = 14,28 €: zwischen 10 € und 15 € → 2026 volle 10 €, 2027 gedeckelt auf Kosten − 10 %
    const vier = (dates: string[]) => priceSnapshot({ positions: [{ position: "78030", label: "Befundung", units: 4 }], treatmentDates: dates, ...adult, computedOn: "2027-06-01" });
    const alt = vier(["2026-09-07", "2026-10-05", "2026-11-02", "2026-11-30"]);
    expect(alt).toMatchObject({ remedyCents: 1428, copaymentPercentCents: 144, flatFeeCents: 1000, copaymentCents: 1144 });
    const neu = vier(["2027-01-04", "2027-02-01", "2027-03-01", "2027-03-29"]);
    expect(neu).toMatchObject({ remedyCents: 1428, copaymentPercentCents: 144, flatFeeCents: 1284, copaymentCents: 1428 });
    expect(neu.notes.join(" ")).toMatch(/Pauschale auf 12,84 € gedeckelt/);
    expect(alt.notes.join(" ")).not.toMatch(/gedeckelt/);
  });

  it("unter 18 oder befreit am ersten Behandlungstag → keine Pauschale (auch 2027)", () => {
    // wird am 10.01.2027 18: erster Tag (04.01.) noch 17 → keine Pauschale, zweiter Tag 10 %
    const minor = priceSnapshot({ positions: gross(2), treatmentDates: ["2027-01-04", "2027-02-01"], birthDate: "2009-01-10", exemptions: [], computedOn: "2027-02-02" });
    expect(minor).toMatchObject({ flatFeeCents: 0, copaymentPercentCents: 519, copaymentCents: 519 });
    const exempt = priceSnapshot({ positions: gross(2), treatmentDates: ["2027-01-04", "2027-02-01"], birthDate: "1950-01-01", exemptions: [{ id: "x", validFrom: "2027-01-01", validTo: "2027-12-31" }] as never, computedOn: "2027-02-02" });
    expect(exempt).toMatchObject({ flatFeeCents: 0, copaymentPercentCents: 0, copaymentCents: 0 });
    // Befreiung endet am 31.12.2026, Beginn 2027 → 15 €
    const abgelaufen = priceSnapshot({ positions: gross(1), treatmentDates: ["2027-01-04"], birthDate: "1950-01-01", exemptions: [{ id: "x", validFrom: "2026-01-01", validTo: "2026-12-31" }] as never, computedOn: "2027-01-05" });
    expect(abgelaufen.flatFeeCents).toBe(1500);
  });

  it("Hinweis zur Schätzung nur, wenn der Beginn noch offen ist und der Jahreswechsel im Zeitraum liegt", () => {
    // heute 22.12.2026, Beginn spätestens 19.01.2027 → Hinweis
    expect(copaymentFlatChangeNote("2026-12-22", "2027-01-19")).toMatch(/10 €.*15 €.*erste Behandlungstag/);
    // Frist endet noch 2026 → kein Hinweis
    expect(copaymentFlatChangeNote("2026-12-01", "2026-12-29")).toBeNull();
    // schon 2027 → die Schätzung rechnet ohnehin mit 15 €
    expect(copaymentFlatChangeNote("2027-01-01", "2027-01-19")).toBeNull();
    expect(copaymentFlatChangeNote("2026-12-22", null)).toBeNull();
  });
});

describe("Zuzahlungsquittung: Betrag der jeweiligen Verordnung, alte Belege unverändert", () => {
  it("Quittungszeilen: Pauschale 15 € aus dem Snapshot", () => {
    const s = priceSnapshot({ positions: [{ position: "78020", label: "groß", units: 2 }], treatmentDates: ["2027-01-04", "2027-02-01"], birthDate: "1950-01-01", exemptions: [], computedOn: "2027-02-02" });
    const b = copaymentBreakdown(s);
    expect(b).toMatchObject({ flatCents: 1500, totalCents: 2538 });
    expect(copaymentReceiptLines(b, 2538, { prescriptionLabel: "Verordnung vom 22.12.2026" })).toEqual([
      { description: "Zuzahlung 10 % – Pos. 78020 (2 Einheiten)", cents: 1038 },
      { description: "Zuzahlung je Verordnung (Verordnungsblattgebühr)", cents: 1500 },
    ]);
  });

  it("Hinweistext: 10 € wortgleich mit dem bisherigen, 15 € für Verordnungen mit Beginn ab 01.01.2027", () => {
    expect(copaymentLegalNote(1000)).toBe(COPAYMENT_LEGAL_NOTE);
    expect(copaymentLegalNote()).toBe(COPAYMENT_LEGAL_NOTE);
    expect(copaymentLegalNote(1500)).toBe(
      "Gesetzliche Zuzahlung nach § 32 Abs. 2 i. V. m. § 61 SGB V (10 % der Kosten zzgl. 15 € je Verordnung); Quittung nach § 61 Satz 4 SGB V. Umsatzsteuerfrei nach § 4 Nr. 14 Buchst. a UStG.",
    );
  });

  it("Beleg zeigt den festgeschriebenen Wortlaut; Belege ohne Angabe (vor der Umstellung) behalten 10 €", () => {
    const o = { smallBusiness: false };
    const opts = { smallBusinessNote: "§ 19" };
    expect(taxNotes(o, { kind: "copayment" }, [], { ...opts, copaymentNote: copaymentLegalNote(1500) })).toEqual([copaymentLegalNote(1500)]);
    // alter Beleg: keine Angabe in der Momentaufnahme → unverändert der bisherige Wortlaut
    expect(taxNotes(o, { kind: "copayment" }, [], opts)).toEqual([COPAYMENT_LEGAL_NOTE]);
    expect(taxNotes(o, { kind: "copayment" }, [], { ...opts, copaymentNote: null })).toEqual([COPAYMENT_LEGAL_NOTE]);
    // Storno einer Zuzahlungsquittung: gleicher Hinweis wie das Original
    expect(taxNotes(o, { kind: "credit_note" }, [], { ...opts, cancelsKind: "copayment", copaymentNote: copaymentLegalNote(1500) })).toEqual([copaymentLegalNote(1500)]);
    // andere Belegarten bleiben unberührt
    expect(taxNotes({ smallBusiness: true }, { kind: "invoice" }, [], { ...opts, copaymentNote: copaymentLegalNote(1500) })).toEqual(["§ 19"]);
  });

  it("Momentaufnahme: copaymentNote wird gelesen; ohne Feld null (früherer Beleg)", () => {
    const base = buildInvoiceSnapshot({
      organization: { name: "Praxis", legalName: null, street: null, zip: null, city: null, phone: null, email: null, taxNumber: null, vatId: null, iban: null, smallBusiness: false },
      letter: { website: null, qualification: null, whatsapp: false },
      booking: null,
      patient: null,
      billingContact: null,
    });
    expect(copaymentNoteFor(readInvoiceSnapshot(base))).toBeNull();
    expect(copaymentNoteFor(readInvoiceSnapshot({ ...base, copaymentNote: copaymentLegalNote(1500) }))).toBe(copaymentLegalNote(1500));
    expect(copaymentNoteFor(null)).toBeNull();
  });
});
