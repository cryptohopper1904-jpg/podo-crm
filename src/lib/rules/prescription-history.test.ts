import { expect, it } from "vitest";
import { changedValueText } from "./prescription-history";

it("alte und neue Werte lesbar: leer, ja/nein, Datum, Positionen, Text", () => {
  expect([null, "", true, false, "2026-10-26", "E11.74", 6, [{ position: "78020", label: "groß", units: 6 }], []].map(changedValueText)).toEqual(["–", "–", "ja", "nein", "26.10.2026", "E11.74", "6", "78020 groß × 6", "–"]);
});
