import { describe, expect, it } from "vitest";
import * as anamnesis from "./anamnesis";
import { IWGDF_LABEL, IWGDF_REFERENCE, anamnesisSummary, mergeRiskFlagsAdditive, parseAnamnesis, riskFlagsFromAnamnesis, prefillFromLatest } from "./anamnesis";

describe("Anamnese – Datensparsamkeit", () => {
  it("verwirft den Diabetes-Block ohne Diabetes", () => {
    const r = parseAnamnesis({ diabetesType: "2", hba1c: "7,1", insulin: "on" }, "practice");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.diabetes).toBe(false);
    expect(r.data).not.toHaveProperty("diabetesType");
    expect(r.data).not.toHaveProperty("hba1c");
    expect(r.data).not.toHaveProperty("insulin");
  });
  it("übernimmt den Diabetes-Block mit Diabetes (HbA1c mit Komma)", () => {
    const r = parseAnamnesis({ diabetes: "on", diabetesType: "2", hba1c: "7,1", insulin: "on" }, "practice");
    expect(r.ok && r.data).toMatchObject({ diabetes: true, diabetesType: "2", hba1c: 7.1, insulin: true });
  });
  it("Sensibilitätsbefunde nur, wenn getestet", () => {
    const untested = parseAnamnesis({ monofilamentLeft: "absent", tuningForkLeft: "2" }, "practice");
    expect(untested.ok && untested.data).not.toHaveProperty("monofilamentLeft");
    const tested = parseAnamnesis({ sensTested: "on", monofilamentLeft: "absent", tuningForkLeft: "2" }, "practice");
    expect(tested.ok && tested.data).toMatchObject({ sensTested: true, monofilamentLeft: "absent", tuningForkLeft: 2 });
  });
  it("Online-Bogen nimmt keine Praxis-Felder an", () => {
    const r = parseAnamnesis({ diabetes: "on", sensTested: "on", monofilamentLeft: "absent", iwgdfRisk: "3" }, "online");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.source).toBe("online");
    expect(r.data).not.toHaveProperty("monofilamentLeft");
    expect(r.data).not.toHaveProperty("iwgdfRisk");
  });
  it("IWGDF-Klasse nur bei Diabetes", () => {
    const r = parseAnamnesis({ iwgdfRisk: "2" }, "practice");
    expect(r.ok && r.data).not.toHaveProperty("iwgdfRisk");
  });
  it("lehnt unplausible Werte ab", () => {
    expect(parseAnamnesis({ diabetes: "on", hba1c: "70" }, "practice").ok).toBe(false);
    expect(parseAnamnesis({ sensTested: "on", tuningForkLeft: "9" }, "practice").ok).toBe(false);
    expect(parseAnamnesis({ medications: "x".repeat(2001) }, "online").ok).toBe(false);
  });
});

describe("HbA1c und Jahr: verständliche Meldungen am Feld", () => {
  const hba1c = (v: string) => parseAnamnesis({ diabetes: "on", hba1c: v }, "online");

  it.each([["7,2 %", 7.2], ["7,2%", 7.2], ["7.2", 7.2], [" 6,5 Prozent ", 6.5], ["7", 7]])("„%s“ wird als Prozentwert gelesen", (v, n) => {
    const r = hba1c(v);
    expect(r.ok && r.data.hba1c).toBe(n);
  });
  it.each(["55", "55 mmol/mol", "48mmol/mol", "7,2 mmol/mol", "20"])("„%s“ (mmol/mol) wird erklärt und nicht umgerechnet", (v) => {
    const r = hba1c(v);
    expect(r).toMatchObject({ ok: false, field: "hba1c" });
    expect(!r.ok && r.error).toContain("mmol/mol");
    expect(!r.ok && r.error).toContain("7,2");
  });
  it.each(["abc", "2", "-7", "7,2,3", "700"])("„%s“: deutsche Meldung mit Beispiel", (v) => {
    const r = hba1c(v);
    expect(r).toMatchObject({ ok: false, field: "hba1c" });
    expect(!r.ok && r.error).toMatch(/^HbA1c: .*z\. B\. 7,2/);
  });
  it("Jahr der Diagnose: Meldung am Feld, mit Beispiel", () => {
    const r = parseAnamnesis({ diabetes: "on", diabetesSince: "seit 5 Jahren" }, "online");
    expect(r).toMatchObject({ ok: false, field: "diabetesSince" });
    expect(!r.ok && r.error).toMatch(/^Diabetes seit wann\? .*z\. B\. 2015/);
  });
  it("Diabetes-Felder ohne Diabetes blockieren nicht", () => {
    expect(parseAnamnesis({ hba1c: "55" }, "online").ok).toBe(true);
  });
});

describe("Abgrenzung Medizinprodukt: keine patientenbezogene Berechnung oder Bewertung", () => {
  // auffällige Messwerte + alle Kriterien, aus denen früher Klasse 3 und „Neuropathie“ errechnet wurden
  const auffaellig = { diabetes: "on", pavk: "on", ulcerHistory: "on", amputation: "on", dialysis: "on", deformity: "on", sensTested: "on", monofilamentLeft: "absent", monofilamentRight: "reduced", tuningForkLeft: "0", tuningForkRight: "2" };

  it("aus Messwerten entsteht weder eine Klasse noch ein Merkmal", () => {
    const r = parseAnamnesis(auffaellig, "practice");
    if (!r.ok) throw new Error("parse");
    expect(r.data).not.toHaveProperty("iwgdfRisk");
    expect(r.data.neuropathy).toBe(false);
    expect(riskFlagsFromAnamnesis(r.data).neuropathy).toBe(false);
    const labels = anamnesisSummary(r.data).map(([k]) => k);
    expect(labels).not.toContain("IWGDF-Risikoklasse");
    expect(anamnesisSummary(r.data).find(([k]) => k === "Neuropathie (bekannt)")?.[1]).toBe("nein");
  });
  it("Neuropathie und Klasse nur, wenn die Fachkraft sie einträgt", () => {
    const r = parseAnamnesis({ diabetes: "on", neuropathy: "on", iwgdfRisk: "1" }, "practice");
    if (!r.ok) throw new Error("parse");
    expect(r.data.iwgdfRisk).toBe(1);
    expect(riskFlagsFromAnamnesis(r.data).neuropathy).toBe(true);
  });
  it("früher gesetzte Merkmale bleiben beim ergänzenden Zusammenführen erhalten", () => {
    const r = parseAnamnesis(auffaellig, "online");
    if (!r.ok) throw new Error("parse");
    expect(mergeRiskFlagsAdditive({ neuropathy: true }, { ...riskFlagsFromAnamnesis(r.data), neuropathy: false }).neuropathy).toBe(true);
  });
  it("kein Rechenweg mehr im Modul (Vorschlag, LOPS-Ableitung, Grenzwert)", () => {
    for (const name of ["suggestIwgdfRisk", "hasLops", "TUNING_FORK_ABNORMAL_MAX"]) expect(anamnesis).not.toHaveProperty(name);
  });
  it("Bezeichnung der eingetragenen Klasse nennt keinen Kontrollabstand", () => {
    for (const label of Object.values(IWGDF_LABEL)) expect(label).not.toMatch(/Monat|jährlich|Kontroll/i);
    const r = parseAnamnesis({ diabetes: "on", iwgdfRisk: "3" }, "practice");
    if (!r.ok) throw new Error("parse");
    expect(anamnesisSummary(r.data).find(([k]) => k === "IWGDF-Risikoklasse")?.[1]).toBe("3 – hohes Risiko");
  });
  it("Nachschlagetabelle ist statisch: vier Klassen, Quelle, Stand und Hinweis", () => {
    expect(IWGDF_REFERENCE.rows.map((x) => x.klasse)).toEqual(["0", "1", "2", "3"]);
    expect(IWGDF_REFERENCE.title).toBe("IWGDF-Risikoklassen laut Leitlinie (zum Nachschlagen)");
    expect(IWGDF_REFERENCE.disclaimer).toBe("Die Software bewertet nicht; die Einstufung nimmst du vor.");
    expect(IWGDF_REFERENCE.source).toMatch(/IWGDF/);
    expect(IWGDF_REFERENCE.asOf).toMatch(/2023/);
  });
});

describe("Risiko-Flags", () => {
  it("leitet Flags ab und behält sonstige Angaben", () => {
    const r = parseAnamnesis({ diabetes: "on", diabetesType: "1", anticoagulation: "on", allergyLatex: "on", allergies: "Pflaster" }, "practice");
    if (!r.ok) throw new Error("parse");
    expect(riskFlagsFromAnamnesis(r.data, { other: "Sturzgefahr", mrsa: true })).toMatchObject({
      diabetes: true, diabetesType: "Typ 1", anticoagulation: true, mrsa: false, allergies: "Latex, Pflaster", other: "Sturzgefahr",
    });
  });
});

import { initialFromRiskFlags } from "./anamnesis";
describe("Vorbelegung aus Patientenakte", () => {
  it("übernimmt bekannte Risiken, damit sie nicht gelöscht werden", () => {
    const i = initialFromRiskFlags({ diabetes: true, diabetesType: "Typ 2", anticoagulation: true, allergies: "Latex" });
    expect(i.diabetes).toBe(true);
    expect(i.diabetesType).toBe("2");
    expect(i.anticoagulation).toBe(true);
    expect(i.allergies).toBe("Latex");
    expect(i.pavk).toBe(false);
  });
});

describe("Online-Risiken nur ergänzend", () => {
  it("setzt gemeldete Merkmale, entfernt nie bestehende", () => {
    const merged = mergeRiskFlagsAdditive({ mrsa: true, allergies: "Latex", diabetesType: "Typ 1", diabetes: true }, { diabetes: false, mrsa: false, anticoagulation: true, allergies: "Pflaster" });
    expect(merged).toMatchObject({ mrsa: true, diabetes: true, diabetesType: "Typ 1", anticoagulation: true, allergies: "Latex; Pflaster" });
  });
});

describe("Vorbelegung des Praxisformulars (prefillFromLatest)", () => {
  const base = { neuropathy: false, monofilament: "3/10" };
  it("übernimmt ein vorhandenes Akten-Merkmal 1:1, damit es beim Speichern nicht still entfällt", () => {
    expect(prefillFromLatest({ data: base, source: "practice" }, { neuropathy: true })?.neuropathy).toBe(true);
  });
  it("kreuzt aus der Symptomangabe des Online-Bogens nichts vor", () => {
    expect(prefillFromLatest({ data: { ...base, neuropathy: true }, source: "online" }, {})?.neuropathy).toBe(false);
  });
  it("leitet aus Messwerten nichts ab", () => {
    expect(prefillFromLatest({ data: base, source: "practice" }, {})?.neuropathy).toBe(false);
  });
  it("ohne letzte Version: null", () => {
    expect(prefillFromLatest(null, { neuropathy: true })).toBeNull();
  });
});
