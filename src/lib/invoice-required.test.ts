import { describe, expect, it } from "vitest";
import { missingPracticeData } from "./invoice-required";

const full = { name: "Praxis", legalName: null, street: "Weg 1", zip: "10115", city: "Berlin", taxNumber: "00/000/00000", vatId: null };

describe("Pflichtangaben der Praxis (§ 14 Abs. 4 UStG, § 33 UStDV)", () => {
  it("Anschrift immer, Steuernummer erst über 250 €", () => {
    expect(missingPracticeData(full, { kind: "invoice", totalCents: 99_999 })).toEqual([]);
    expect(missingPracticeData({ ...full, street: " ", zip: null }, { kind: "receipt", totalCents: 100 })).toEqual(["Straße", "PLZ"]);
    const noTax = { ...full, taxNumber: "" };
    expect(missingPracticeData(noTax, { kind: "invoice", totalCents: 25_000 })).toEqual([]);
    expect(missingPracticeData(noTax, { kind: "invoice", totalCents: 25_001 })).toEqual(["Steuernummer oder USt-IdNr."]);
    expect(missingPracticeData({ ...noTax, vatId: "DE000000000" }, { kind: "invoice", totalCents: 25_001 })).toEqual([]);
  });
  it("Zuzahlungsquittung und Storno nie gesperrt; Ausfallhonorar und Mehrzweckgutschein ohne Steuernummer", () => {
    const none = { name: "Praxis", street: null, zip: null, city: null, taxNumber: null, vatId: null };
    for (const kind of ["copayment", "credit_note"]) expect(missingPracticeData(none, { kind, totalCents: 99_999 })).toEqual([]);
    const noTax = { ...full, taxNumber: null };
    expect(missingPracticeData(noTax, { kind: "no_show_fee", totalCents: 30_000 })).toEqual([]);
    expect(missingPracticeData(noTax, { kind: "voucher_sale", totalCents: 30_000, multiVoucher: true })).toEqual([]);
    expect(missingPracticeData(noTax, { kind: "voucher_sale", totalCents: 30_000 })).toHaveLength(1);
  });
});
