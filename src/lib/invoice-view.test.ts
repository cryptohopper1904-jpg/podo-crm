import { describe, expect, it } from "vitest";
import { dateDe, money } from "./format";
import { invoiceDocLabel } from "./invoice-labels";
import { accountingServiceDate, invoiceAsIssued, openSumRow, paidAtIssue, monthSpanTaxHint, serviceDateDefaults, dueImmediately, dueLabel, invoiceHeading, legacyHeading, paymentNoteLines, serviceDays, serviceRange, type InvoiceService } from "./invoice-view";

const inv = { kind: "invoice", status: "issued", number: "R2026-0042", issuedAt: "2026-11-13", dueAt: "2026-11-27", totalCents: 9500, paidCents: 0, paymentLinkUrl: null };
const fmt = { dateDe, money };
const iban = { iban: "DE02120300000000202051" };

describe("Überschrift mit Leistungsdatum (§ 14 Abs. 4 Nr. 6 UStG) – festgeschriebene Belege", () => {
  const h = (patch: Partial<typeof inv>, dates: string[] = [], linked = false, cancels: InvoiceService["cancels"] = null) =>
    invoiceHeading({ ...inv, ...patch }, { dates, linked, fixed: true, cancels }, dateDe);

  it("mit Termin: Behandlungstag in der Überschrift – auch wenn das Rechnungsdatum abweicht; Zeitraum bei mehreren Tagen", () => {
    expect(h({}, ["2026-11-09"], true)).toEqual({ heading: "Rechnung zur Behandlung am 09.11.2026", serviceDateNote: null });
    expect(h({}, ["2026-11-03", "2026-11-10"], true).heading).toBe("Rechnung zur Behandlung im Zeitraum vom 03.11.2026 bis 10.11.2026");
    expect(h({ kind: "receipt", issuedAt: "2026-11-13" }, ["2026-03-12"], true)).toEqual({ heading: "Quittung zur Behandlung am 12.03.2026", serviceDateNote: null });
  });
  it("ohne Termin: neutrale Überschrift + ausdrückliches Datum bzw. Zeitraum, kein Vorbehalt", () => {
    expect(h({}, ["2026-11-12"])).toEqual({ heading: "Rechnung", serviceDateNote: "Leistungsdatum: 12.11.2026" });
    expect(h({ kind: "receipt" }, ["2026-11-13"])).toEqual({ heading: "Quittung", serviceDateNote: "Leistungsdatum: 13.11.2026" });
    expect(h({ kind: "collective" }, ["2026-10-01", "2026-10-31"])).toEqual({ heading: "Sammelrechnung", serviceDateNote: "Leistungszeitraum: 01.10.2026 bis 31.10.2026" });
  });
  it("Sammelrechnung mit Terminen: Zeitraum bzw. ein Tag", () => {
    expect(h({ kind: "collective" }, ["2026-01-15", "2026-12-02"], true).heading).toBe("Sammelrechnung für den Zeitraum vom 15.01.2026 bis 02.12.2026");
    expect(h({ kind: "collective" }, ["2026-11-09"], true).heading).toBe("Sammelrechnung zur Behandlung am 09.11.2026");
  });
  it("Ausfallhonorar: Datum des versäumten Termins, kein Leistungsdatum", () => {
    expect(h({ kind: "no_show_fee" }, ["2026-11-10"])).toEqual({ heading: "Ausfallhonorar für den Termin am 10.11.2026", serviceDateNote: null });
  });
  it("Anzahlung: Tag der Zahlung; künftige Behandlung = Leistung noch nicht erbracht; ohne Bezug Verweis auf die Rechnung", () => {
    expect(h({ kind: "deposit", issuedAt: "2026-11-13" }, ["2026-11-20"], true).serviceDateNote).toBe("Anzahlung erhalten am 13.11.2026 für die Behandlung am 20.11.2026 – Leistung noch nicht erbracht.");
    expect(h({ kind: "deposit", issuedAt: "2026-11-13" }, ["2026-11-02"], true).serviceDateNote).toBe("Anzahlung erhalten am 13.11.2026 für die Behandlung am 02.11.2026.");
    expect(h({ kind: "deposit", issuedAt: "2026-11-13" }).serviceDateNote).toMatch(/^Anzahlung erhalten am 13\.11\.2026\. .*Leistungsdatum steht dort/);
  });
  it("Storno: Leistungsdatum der Rechnung, „Anzahlung vom …“ bzw. „Termin am …“", () => {
    const r = { number: "R2026-0040", kind: "invoice", issuedAt: "2026-11-10" };
    expect(h({ kind: "credit_note" }, ["2026-11-09"], false, r)).toEqual({ heading: "Stornorechnung zur Rechnung R2026-0040", serviceDateNote: "Leistungsdatum der stornierten Rechnung: 09.11.2026" });
    expect(h({ kind: "credit_note" }, ["2026-11-03", "2026-11-09"], false, r).serviceDateNote).toBe("Leistungszeitraum der stornierten Rechnung: 03.11.2026 bis 09.11.2026");
    expect(h({ kind: "credit_note" }, [], false, r).serviceDateNote).toBeNull();
    const az = { number: "AZ2026-0003", kind: "deposit", issuedAt: "2026-11-05" };
    expect(h({ kind: "credit_note" }, ["2026-11-20"], false, az)).toEqual({ heading: "Stornorechnung zur Anzahlung AZ2026-0003", serviceDateNote: "Storno der Anzahlung vom 05.11.2026." });
    const af = { number: "A2026-0001", kind: "no_show_fee", issuedAt: "2026-11-12" };
    expect(h({ kind: "credit_note" }, ["2026-11-10"], false, af).serviceDateNote).toBe("Ausfallhonorar für den Termin am 10.11.2026.");
    // Review R3-8: Storno einer Zuzahlungsquittung ist keine „Stornorechnung zur Rechnung“
    const zz = { number: "ZZ2026-0007", kind: "copayment", issuedAt: "2026-11-12" };
    expect(h({ kind: "credit_note" }, ["2026-11-10"], false, zz).heading).toBe("Storno zur Zuzahlungsquittung ZZ2026-0007");
    // Paket-B-Nachzug: auch der Datumshinweis nennt die Zuzahlungsquittung, nicht „Rechnung“
    expect(h({ kind: "credit_note" }, ["2026-11-10"], false, zz).serviceDateNote).toBe("Leistungsdatum der stornierten Zuzahlungsquittung: 10.11.2026");
    expect(h({ kind: "credit_note" }, ["2026-11-03", "2026-11-10"], false, zz).serviceDateNote).toBe("Leistungszeitraum der stornierten Zuzahlungsquittung: 03.11.2026 bis 10.11.2026");
  });
});

describe("Altbelege (vor dem festgeschriebenen Leistungsdatum) sehen beim Neudruck genau wie früher aus", () => {
  const old = (patch: Partial<typeof inv>, dates: string[] = [], cancels: InvoiceService["cancels"] = null) =>
    invoiceHeading({ ...inv, ...patch }, { dates, linked: dates.length > 0, fixed: false, cancels }, dateDe);
  it("frühere Texte unverändert", () => {
    expect(old({}, ["2026-11-09"])).toEqual({ heading: "Rechnung zur Behandlung am 09.11.2026", serviceDateNote: null });
    expect(old({})).toEqual({ heading: "Rechnung", serviceDateNote: "Leistungsdatum entspricht dem Rechnungsdatum, sofern nicht anders angegeben." });
    expect(old({ kind: "receipt" })).toEqual({ heading: "Quittung", serviceDateNote: "Leistungsdatum entspricht dem Rechnungsdatum, sofern nicht anders angegeben." });
    expect(old({ kind: "collective" }, ["2026-11-03", "2026-11-10"]).heading).toBe("Sammelrechnung für den Zeitraum vom 03.11.2026 bis 10.11.2026");
    // Anzahlung und Storno: früher ohne Zusatzzeile, Storno immer „zur Rechnung“
    expect(old({ kind: "deposit" }, ["2026-11-20"])).toEqual({ heading: "Quittung über eine Anzahlung", serviceDateNote: null });
    expect(old({ kind: "credit_note" }, [], { number: "AZ2026-0003", kind: "deposit", issuedAt: "2026-11-05" })).toEqual({ heading: "Stornorechnung zur Rechnung AZ2026-0003", serviceDateNote: null });
    expect(old({ kind: "no_show_fee" }, ["2026-11-09"]).heading).toBe("Ausfallhonorar für den Termin am 09.11.2026");
  });
  it("legacyHeading entspricht der früheren invoiceHeading", () => {
    expect(legacyHeading(inv, ["2026-11-10", "2026-11-03"], dateDe).heading).toBe("Rechnung zur Behandlung im Zeitraum vom 03.11.2026 bis 10.11.2026");
  });
});

describe("Leistungszeitraum beim Ausstellen", () => {
  it("verknüpfte Tage und Formular-Datum gemeinsam (erster/letzter Tag); ein Tag → ohne bis", () => {
    expect(serviceRange(["2026-03-12"], null)).toEqual({ from: "2026-03-12", to: null });
    expect(serviceRange(["2026-03-12", "2026-03-05"], { from: "2026-03-20" })).toEqual({ from: "2026-03-05", to: "2026-03-20" });
    expect(serviceRange([], { from: "2026-10-01", to: "2026-10-31" })).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(serviceRange([], null)).toBeNull();
    expect(serviceDays({ serviceDate: "2026-10-01", serviceDateTo: "2026-10-31" })).toEqual(["2026-10-01", "2026-10-31"]);
    expect(serviceDays({ serviceDate: null }, ["2026-11-09", "2026-11-01", "2026-11-05"])).toEqual(["2026-11-01", "2026-11-09"]);
  });
});

describe("Zahlungshinweis nach Zahlart und Stand", () => {
  it("offen per Überweisung (mit GiroCode-Tipp und Zahlungslink)", () => {
    const l = paymentNoteLines({ ...inv, paymentLinkUrl: "https://pay.example/x" }, [], iban, fmt, { giroCode: true });
    expect(l[0]).toMatch(/^Zahlung per Überweisung: .* bis zum 27\.11\.2026 .* R2026-0042/);
    expect(l[1]).toMatch(/GiroCode/);
    expect(l[2]).toBe("Oder bequem online bezahlen: https://pay.example/x");
  });
  it("ohne IBAN nur Zahlungsziel", () => {
    expect(paymentNoteLines(inv, [], { iban: null }, fmt)).toEqual(["Zahlbar bis zum 27.11.2026 ohne Abzug."]);
  });
  it("bar bezahlte Quittung bzw. bezahlte Rechnung", () => {
    expect(paymentNoteLines({ ...inv, kind: "receipt", status: "paid", paidCents: 9500 }, [{ method: "cash", amountCents: 9500 }], iban, fmt)).toEqual(["Zahlung in bar – Betrag dankend erhalten."]);
    expect(paymentNoteLines({ ...inv, status: "paid", paidCents: 9500 }, [{ method: "transfer", amountCents: 9500 }], iban, fmt)).toEqual(["Der Rechnungsbetrag wurde per Überweisung bezahlt – vielen Dank."]);
  });
  it("teilbezahlt, Storno, Erstattung", () => {
    const l = paymentNoteLines({ ...inv, status: "partially_paid", paidCents: 2000 }, [{ method: "card", amountCents: 2000 }], iban, fmt);
    expect(l[0].replace(/\s/g, " ")).toBe("Bereits bezahlt per Karte: 20,00 €. Offen: 75,00 €.");
    expect(paymentNoteLines({ ...inv, status: "cancelled" }, [], iban, fmt)).toEqual([]);
    expect(paymentNoteLines({ ...inv, kind: "credit_note", totalCents: -9500, paidCents: 0, status: "issued" }, [], iban, fmt)[0]).toMatch(/erstattet/);
  });
});

describe("Zahlungsziel sofort (0 Tage)", () => {
  const now = { ...inv, issuedAt: "2026-11-13", dueAt: "2026-11-13" };
  it("Fälligkeit am Rechnungstag heißt „sofort“", () => {
    expect(dueImmediately(now)).toBe(true);
    expect(dueLabel(now, dateDe)).toBe("sofort");
    expect(dueImmediately(inv)).toBe(false);
    expect(dueLabel({ ...inv, issuedAt: "2026-11-13" }, dateDe)).toBe("27.11.2026");
  });
  it("Zahlungshinweis nennt „sofort“ statt Datum", () => {
    expect(paymentNoteLines(now, [], iban, fmt).join(" ")).toMatch(/überweisen Sie den Betrag sofort unter Angabe/);
    expect(paymentNoteLines(now, [], { iban: null }, fmt)).toContain("Zahlbar sofort ohne Abzug.");
  });
});

describe("Leistungsdatum für die Buchhaltung (lexoffice shippingDate)", () => {
  const base = { issuedAt: "2026-11-13", serviceDateFixed: true };
  it("Anzahlung: Zahlungstag; Storno: Original (Anzahlung: deren Datum); sonst letzter Leistungstag; Altbeleg: Belegdatum", () => {
    expect(accountingServiceDate({ ...base, kind: "deposit", serviceDate: "2026-11-20" })).toBe("2026-11-13");
    expect(accountingServiceDate({ ...base, kind: "invoice", serviceDate: "2026-11-02" })).toBe("2026-11-02");
    expect(accountingServiceDate({ ...base, kind: "collective", serviceDate: "2026-10-01", serviceDateTo: "2026-10-31" })).toBe("2026-10-31");
    expect(accountingServiceDate({ ...base, kind: "credit_note", serviceDate: "2026-11-02" }, { kind: "invoice", issuedAt: "2026-11-05" })).toBe("2026-11-02");
    expect(accountingServiceDate({ ...base, kind: "credit_note", serviceDate: "2026-11-20" }, { kind: "deposit", issuedAt: "2026-11-05" })).toBe("2026-11-05");
    expect(accountingServiceDate({ kind: "invoice", issuedAt: "2026-11-13", serviceDateFixed: false })).toBe("2026-11-13");
  });
});

describe("Formular-Vorbelegung Leistungsdatum", () => {
  const d = (o: Partial<Parameters<typeof serviceDateDefaults>[0]>) =>
    serviceDateDefaults({ kind: "collective", issuedAt: "2027-01-15", serviceDate: null, serviceDateTo: null, receiptDays: [], dateDe, ...o });
  it("eigene Positionen: Rechnungsdatum, „bis“ leer; Quittungsspanne nur als Hinweis", () => {
    expect(d({ receiptDays: ["2026-03-18", "2026-02-10"] })).toEqual({
      from: "2027-01-15",
      to: "",
      receiptHint: "Übernommene Quittungen: 10.02.2026–18.03.2026 – fließen automatisch in den Leistungszeitraum ein",
    });
    expect(d({ receiptDays: ["2026-02-10"] }).receiptHint).toBe("Übernommene Quittungen: 10.02.2026 – fließen automatisch in den Leistungszeitraum ein");
    expect(d({}).receiptHint).toBeNull();
  });
  it("Eingaben des Nutzers bleiben; Ausfallhonorar ohne Vorbelegung", () => {
    expect(d({ serviceDate: "2026-12-01", serviceDateTo: "2026-12-31" })).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(d({ kind: "no_show_fee" }).from).toBe("");
  });
});

describe("Buchhaltungs-Hinweis Leistungszeitraum über Monatsgrenze", () => {
  const inv = { serviceDateFixed: true, serviceDate: "2026-02-10", serviceDateTo: "2026-03-18" };
  it("nur bei Monatsgrenze und steuerpflichtigem Anteil", () => {
    expect(monthSpanTaxHint(inv, [{ rate: 19, grossCents: 1190 }])).toMatch(/Monatsgrenze/);
    expect(monthSpanTaxHint(inv, [{ rate: 0, grossCents: 6500 }])).toBeNull();
    expect(monthSpanTaxHint({ ...inv, serviceDateTo: "2026-02-28" }, [{ rate: 19, grossCents: 1190 }])).toBeNull();
    expect(monthSpanTaxHint({ ...inv, serviceDateFixed: false }, [{ rate: 19, grossCents: 1190 }])).toBeNull();
    // Jahreswechsel: Leistung 29.12., Rechnung 04.01. (auch ohne „Leistung bis“)
    const ny = { kind: "invoice", issuedAt: "2027-01-04", serviceDate: "2026-12-29", serviceDateTo: null, serviceDateFixed: true };
    expect(monthSpanTaxHint(ny, [{ rate: 19, grossCents: 1190 }])).toMatch(/Vorjahr/);
    expect(monthSpanTaxHint(ny, [{ rate: 0, grossCents: 6500 }])).toBeNull();
    expect(monthSpanTaxHint({ ...ny, issuedAt: "2026-12-30" }, [{ rate: 19, grossCents: 1190 }])).toBeNull();
    expect(monthSpanTaxHint({ ...ny, kind: "credit_note" }, [{ rate: 19, grossCents: -1190 }])).toBeNull();
  });
});

describe("Beleg im Stand der Ausstellung (GoBD, § 14 UStG)", () => {
  const created = "2026-11-13T09:15:00.123Z";
  const atIssue = { paidAt: new Date(created), method: "card", amountCents: 2000 };
  const later = { paidAt: new Date("2026-11-20T10:00:00Z"), method: "cash", amountCents: 7500 };

  it("trennt Zahlungen beim Ausstellen (gleicher Zeitstempel, Altbestand davor) von späteren", () => {
    const crm = { createdAt: created, source: "crm" };
    expect(paidAtIssue(atIssue, crm)).toBe(true);
    expect(paidAtIssue({ paidAt: "2026-01-05T12:00:00Z" }, crm)).toBe(true);
    expect(paidAtIssue(later, crm)).toBe(false);
    expect(paidAtIssue(later, { createdAt: null })).toBe(true);
  });

  it("SumUp-Zahlungen zählen nie zum Ausstellungsstand, Excel-Import immer", () => {
    const sumup = { paidAt: "2026-11-13T09:00:00Z", externalRef: "sumup:tx-1" };
    expect(paidAtIssue(sumup, { createdAt: created, source: "crm" })).toBe(false);
    expect(paidAtIssue(sumup, { createdAt: null })).toBe(false);
    expect(paidAtIssue(later, { createdAt: created, source: "excel-import" })).toBe(true);
    expect(paidAtIssue({ ...later, externalRef: "excel:R1" }, { createdAt: created, source: "excel-import" })).toBe(true);
  });

  it("spätere Zahlung (bar) ändert Status, paidCents und Zahlungshinweis des Belegs nicht", () => {
    const now = { ...inv, createdAt: created, status: "paid", paidCents: 9500, paymentLinkUrl: "https://pay.example/x" };
    const doc = invoiceAsIssued(now, [atIssue, later]);
    expect(doc.invoice).toMatchObject({ status: "partially_paid", paidCents: 2000, paymentLinkUrl: null });
    expect(doc.payments).toEqual([atIssue]);
    expect(doc.laterPayments).toEqual([later]);
    const issuedOnly = invoiceAsIssued({ ...inv, createdAt: created, paidCents: 2000, status: "partially_paid" }, [atIssue]);
    expect(paymentNoteLines(doc.invoice, doc.payments, iban, fmt)).toEqual(paymentNoteLines(issuedOnly.invoice, issuedOnly.payments, iban, fmt));
    expect(paymentNoteLines(doc.invoice, doc.payments, iban, fmt).join(" ")).not.toMatch(/in bar/);
  });

  it("Rechnung ohne Zahlung beim Ausstellen bleibt „offen“; Storno bleibt storniert; Quittung bleibt bezahlt", () => {
    expect(invoiceAsIssued({ ...inv, createdAt: created, status: "paid", paidCents: 9500 }, [{ ...later, amountCents: 9500 }]).invoice).toMatchObject({ status: "issued", paidCents: 0 });
    expect(invoiceAsIssued({ ...inv, createdAt: created, status: "cancelled", paidCents: 0 }, []).invoice.status).toBe("cancelled");
    const rec = invoiceAsIssued({ ...inv, kind: "receipt", createdAt: created, status: "paid", paidCents: 9500 }, [{ ...atIssue, method: "cash", amountCents: 9500 }]);
    expect(rec.invoice.status).toBe("paid");
    expect(paymentNoteLines(rec.invoice, rec.payments, iban, fmt)).toEqual(["Zahlung in bar – Betrag dankend erhalten."]);
  });

  it("angerechnete Anzahlung (ohne Zahlungszeile) bleibt Teil des Ausstellungsstands", () => {
    // 1500 angerechnet beim Ausstellen, 8000 später per Zahlungslink
    const doc = invoiceAsIssued({ ...inv, createdAt: created, status: "paid", paidCents: 9500 }, [{ ...later, method: "payment_link", amountCents: 8000 }]);
    expect(doc.invoice).toMatchObject({ status: "partially_paid", paidCents: 1500 });
  });
});

describe("Summenzeile „offen“ (Druckansicht und PDF)", () => {
  it("nur mit Zahlung/Anrechnung bzw. Erstattung, nie bei Storno", () => {
    expect(openSumRow({ status: "issued", totalCents: 9500, paidCents: 0 })).toBeNull();
    expect(openSumRow({ status: "partially_paid", totalCents: 9500, paidCents: 2000 })).toEqual({ label: "offen", cents: 7500 });
    expect(openSumRow({ status: "paid", totalCents: 9500, paidCents: 9500 })).toBeNull();
    expect(openSumRow({ status: "issued", totalCents: -9500, paidCents: 0 })).toEqual({ label: "zu erstatten", cents: 9500 });
    expect(openSumRow({ status: "cancelled", totalCents: 9500, paidCents: 2000 })).toBeNull();
  });
});

describe("Paket-B-Nachzug: Belegbezeichnung beim Versand", () => {
  it("Storno einer Zuzahlungsquittung heißt „Storno Zuzahlungsquittung“, sonst wie bisher", () => {
    expect(invoiceDocLabel("credit_note", "copayment")).toBe("Storno Zuzahlungsquittung");
    expect(invoiceDocLabel("credit_note", "invoice")).toBe("Stornorechnung");
    expect(invoiceDocLabel("credit_note")).toBe("Stornorechnung");
    expect(invoiceDocLabel("copayment")).toBe("Zuzahlungsquittung");
    expect(invoiceDocLabel("deposit")).toBe("Quittung (Anzahlung)");
    expect(invoiceDocLabel("unbekannt")).toBe("Rechnung");
  });
});
