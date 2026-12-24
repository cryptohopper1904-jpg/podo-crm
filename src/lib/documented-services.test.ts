import { describe, expect, it } from "vitest";
import { billableServices, type CatalogService, isInsurable, matchDocumentedServices } from "./documented-services";

const s = (serviceId: string, name: string, o: Partial<CatalogService> = {}): CatalogService => ({ serviceId, name, priceCents: 1000, vatRate: 0, active: true, insurable: true, ...o });
const catalog = [s("fp", "Fußpflege"), s("fpg", "Fußpflege groß"), s("kom", "Nägel schneiden, feilen"), s("lack", "Lackieren", { vatRate: 19, insurable: false }), s("alt", "Lackieren", { active: false })];
const ids = (text: string) => matchDocumentedServices(text, catalog).services.map((x) => [x.serviceId, x.quantity]);

describe("Leistungen aus der Dokumentation", () => {
  it("erkennt Katalognamen, auch mit Komma im Namen, längster Name zuerst", () => {
    expect(ids("Fußpflege groß, Nägel schneiden, feilen")).toEqual([["fpg", 1], ["kom", 1]]);
    expect(ids("  fußpflege ;\nLackieren")).toEqual([["fp", 1], ["lack", 1]]);
    expect(ids("2x Fußpflege")).toEqual([["fp", 2]]);
  });
  it("freier Text wird nur gemeldet, nicht als Leistung gewertet", () => {
    expect(matchDocumentedServices("Fußpflege, Rhagade versorgt", catalog)).toMatchObject({ services: [{ serviceId: "fp" }], other: true });
    expect(matchDocumentedServices("Fußpflege abgebrochen", catalog)).toMatchObject({ services: [], other: true });
    expect(matchDocumentedServices(null, catalog)).toMatchObject({ services: [], other: false });
  });
  it("Doku vor Termin; Menge des Termins bleibt; ohne Doku der Termin", () => {
    const booked = [{ ...catalog[0], quantity: 3 }, { ...catalog[3], quantity: 1 }];
    expect(billableServices({ documentedText: "Fußpflege", booked, catalog, prescription: false })).toMatchObject({ basis: "doku", services: [{ serviceId: "fp", quantity: 3 }] });
    expect(billableServices({ documentedText: "", booked, catalog, prescription: false })).toMatchObject({ basis: "termin", services: [{ serviceId: "fp" }, { serviceId: "lack" }] });
  });
  it("gleichnamige Leistungen: die gebuchte zählt, nicht die erste im Katalog", () => {
    const two = [s("neu", "Fußpflege", { priceCents: 3500 }), s("gebucht", "Fußpflege", { priceCents: 4500, active: false })];
    const r = (documentedText: string, booked: CatalogService[]) => billableServices({ documentedText, booked: booked.map((b) => ({ ...b, quantity: 1 })), catalog: two, prescription: false }).services.map((x) => [x.serviceId, x.priceCents, x.quantity]);
    expect(r("Fußpflege", [two[1]])).toEqual([["gebucht", 4500, 1]]);
    expect(r("Fußpflege", [])).toEqual([["neu", 3500, 1]]);
    expect(r("Fußpflege, Fußpflege", two).sort()).toEqual([["gebucht", 4500, 1], ["neu", 3500, 1]]);
  });
  it("Mengen: was die Doku nennt, gilt; sonst alle gebuchten Zeilen zusammen", () => {
    const q = (documentedText: string, quantities: number[]) => billableServices({ documentedText, booked: quantities.map((quantity) => ({ ...catalog[0], quantity })), catalog, prescription: false }).services.map((x) => x.quantity);
    expect(q("1x Fußpflege", [2])).toEqual([1]);
    expect(q("Fußpflege", [1, 1])).toEqual([2]);
    expect(q("Fußpflege, Fußpflege", [3])).toEqual([2]);
    expect(q("3x Fußpflege", [1])).toEqual([3]);
    expect(q("Fußpflege", [])).toEqual([1]);
  });
  it("auf Verordnung bleiben nur private Zusatzleistungen", () => {
    expect(billableServices({ documentedText: "Fußpflege, Lackieren", booked: [], catalog, prescription: true })).toMatchObject({ services: [{ serviceId: "lack" }], insured: 1 });
    expect(isInsurable({ gkvPosition: null, vatRate: 19, requiresTherapeuticPurpose: false, category: "travel" })).toBe(true);
    expect(isInsurable({ gkvPosition: null, vatRate: 19, requiresTherapeuticPurpose: false, category: "treatment" })).toBe(false);
  });
});
