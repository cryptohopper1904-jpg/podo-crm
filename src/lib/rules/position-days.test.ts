import { describe, expect, it } from "vitest";
import { confirmedDistribution, distributionProblem, distributionQuestion, type DistributionLine } from "./position-days";
import { priceSnapshot } from "./prescription";

const pos = (o: Record<string, number>) => Object.entries(o).map(([position, units]) => ({ position, label: position, units }));
const D = ["2026-10-01", "2026-10-15", "2026-11-05", "2026-11-26", "2026-12-03", "2026-12-10"];
const ask = (positions: Record<string, number>, days: number, endedEarly = false, startedOn: string | null = null) => distributionQuestion({ positions: pos(positions), dates: D.slice(0, days), endedEarly, startedOn });

describe("Leistungen je Behandlungstag", () => {
  it("eindeutig → keine Rückfrage", () => {
    expect(ask({ "78020": 6 }, 6)).toBeNull();
    expect(ask({ "78020": 6, "78030": 6 }, 6)).toBeNull();
    expect(ask({ "78020": 6, "78040": 1 }, 6)).toBeNull();
    expect(ask({ "78100": 1, "78610": 4, "78520": 1 }, 4)).toBeNull();
    expect(ask({ "78610": 8 }, 4)).toBeNull();
    expect(ask({ "78020": 6, "78530": 1 }, 6)).toBeNull();
    // Abbruch mit nur einer Position: jede Behandlung war genau diese
    expect(ask({ "78020": 6 }, 2, true)).toBeNull();
  });

  it("mehrdeutig → Rückfrage; bei Abbruch ist nur Sicheres vorbelegt", () => {
    expect(ask({ "78010": 3, "78020": 3 }, 6)?.suggested).toEqual([]);
    expect(ask({ "78610": 4, "78510": 2 }, 4)?.suggested).toHaveLength(4);
    expect(ask({ "78610": 6 }, 4)).not.toBeNull();
    expect(ask({ "78100": 1, "78610": 4, "78510": 2, "78520": 1 }, 1, true)).toMatchObject({ early: true, days: [D[0]], suggested: [] });
    expect(ask({ "78100": 1, "78610": 4, "78510": 2, "78520": 1 }, 2, true)?.suggested).toEqual([{ date: D[0], position: "78100", units: 1 }]);
    // Beginn im bisherigen Programm: die Erstbefundung kann dort gelegen haben
    expect(ask({ "78020": 4, "78040": 1 }, 4, false, "2026-09-10")).not.toBeNull();
  });

  it("prüft die Angaben", () => {
    const q = ask({ "78010": 3, "78020": 3 }, 3, true)!;
    const l = (date: string, position: string, units = 1): DistributionLine => ({ date, position, units });
    expect(distributionProblem(q, [l(D[0], "78010"), l(D[1], "78020"), l(D[2], "78020")], false)).toBeNull();
    expect(distributionProblem(q, [l(D[0], "78010"), l(D[0], "78020")], true)).toMatch(/nur die erbrachte/);
    expect(distributionProblem(q, [l(D[0], "78010", 2)], true)).toMatch(/höchstens 1/);
    expect(distributionProblem(q, [l(D[0], "78010")], false)).toMatch(/15\.10\.2026, 05\.11\.2026/);
    expect(distributionProblem(q, [l(D[0], "78010")], true)).toBeNull();
    expect(distributionProblem(q, [], true)).toMatch(/mindestens eine/);
    expect(distributionProblem(q, [l("2026-01-01", "78010")], true)).toMatch(/geändert/);
    expect(distributionProblem(ask({ "78510": 1, "78610": 4 }, 4)!, [l(D[0], "78510"), l(D[1], "78510")], true)).toMatch(/verordnet sind 1, angegeben 2/);
  });

  it("Preisberechnung nimmt genau die bestätigten Leistungen (UI, Abbruch nach einem Termin: 57,52 € + 57,20 € statt 158,95 €)", () => {
    const base = { positions: pos({ "78100": 1, "78610": 4, "78510": 2, "78520": 1 }), treatmentDates: [D[0]], birthDate: "1950-01-01", exemptions: [], computedOn: "2026-12-15", endedEarly: true };
    expect(priceSnapshot(base).remedyCents).toBe(15895);
    const snap = priceSnapshot({ ...base, distribution: [{ date: D[0], position: "78100", units: 1 }, { date: D[0], position: "78610", units: 1 }] });
    // 10 %: 5,75 € + 5,72 € = 11,47 €; Pauschale 10 €
    expect(snap).toMatchObject({ remedyCents: 11472, copaymentPercentCents: 1147, flatFeeCents: 1000, copaymentCents: 2147, complete: true });
    expect(snap.notes.join(" ")).toMatch(/3 Einheiten 78610 laut Bestätigung nicht abgegeben/);
  });

  it("Behandlungsabschluss (78520) steht am letzten Tag; bestätigte Verteilung gilt nur für dieselben Tage", () => {
    const snap = priceSnapshot({ positions: pos({ "78610": 4, "78520": 1 }), treatmentDates: D.slice(0, 4), birthDate: "1950-01-01", exemptions: [], computedOn: "2026-12-15" });
    expect(snap.lines.filter((l) => l.position === "78520").map((l) => l.date)).toEqual([D[3]]);
    const stored = { ...snap, confirmedDistribution: D.slice(0, 4) };
    expect(confirmedDistribution(stored, D.slice(0, 4))).toHaveLength(5);
    expect(confirmedDistribution(stored, D.slice(0, 3))).toBeNull();
    expect(confirmedDistribution(snap, D.slice(0, 4))).toBeNull();
  });
});
