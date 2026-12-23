import { describe, expect, it } from "vitest";
import { insertSnippet, isSnippetField, SNIPPET_FIELD_LABEL, SNIPPET_FIELDS } from "./doc-snippets";

describe("Textbaustein einfügen", () => {
  it("in ein leeres Feld", () => {
    expect(insertSnippet("", "Text A")).toEqual({ value: "Text A", caret: 6, fits: true });
  });
  it("hängt ohne Schreibmarke ans Ende an, mit genau einem Leerzeichen", () => {
    expect(insertSnippet("Vorher.", "Text A").value).toBe("Vorher. Text A");
    expect(insertSnippet("Vorher. ", "Text A").value).toBe("Vorher. Text A");
    expect(insertSnippet("Vorher.\n", "Text A").value).toBe("Vorher.\nText A");
  });
  it("fügt an der Schreibmarke ein und setzt sie hinter den Baustein", () => {
    const r = insertSnippet("Anfang Ende", "Mitte", { start: 7, end: 7 });
    expect(r.value).toBe("Anfang Mitte Ende");
    expect(r.caret).toBe("Anfang Mitte".length);
  });
  it("ersetzt eine Markierung", () => {
    expect(insertSnippet("Anfang ALT Ende", "neu", { start: 7, end: 10 }).value).toBe("Anfang neu Ende");
  });
  it("einzeilige Felder: Zeilenumbrüche werden Leerzeichen", () => {
    expect(insertSnippet("", "Zeile 1\r\nZeile 2\n\nZeile 3", { multiline: false }).value).toBe("Zeile 1 Zeile 2 Zeile 3");
    expect(insertSnippet("", "Zeile 1\r\nZeile 2").value).toBe("Zeile 1\nZeile 2");
  });
  it("ungültige Positionen werden begrenzt", () => {
    expect(insertSnippet("abc", "x", { start: 99, end: -5 }).value).toBe("abc x");
    expect(insertSnippet("abc", "x", { start: Number.NaN }).value).toBe("abc x");
    expect(insertSnippet("abc", "x", { start: 2, end: 1 }).value).toBe("ab x c");
  });
  it("leerer Baustein ändert nichts", () => {
    expect(insertSnippet("abc", "  \n ")).toEqual({ value: "abc", caret: 3, fits: true });
  });
  it("Feldgrenze: passt nicht → unverändert", () => {
    expect(insertSnippet("abc", "defgh", { max: 8 })).toEqual({ value: "abc", caret: 3, fits: false });
    expect(insertSnippet("abc", "defg", { max: 8 }).value).toBe("abc defg");
  });
  it("Felder haben alle eine Beschriftung", () => {
    for (const f of SNIPPET_FIELDS) expect(SNIPPET_FIELD_LABEL[f]).toBeTruthy();
    expect(isSnippetField("findings")).toBe(true);
    expect(isSnippetField("sterileBatchCode")).toBe(false);
    expect(isSnippetField(null)).toBe(false);
  });
});
