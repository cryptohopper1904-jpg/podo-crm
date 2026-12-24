/** Veröffentlichte Rechtstexte: keine internen Dateipfade oder Variablennamen, TOM vom AVV erreichbar. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEGAL_FILES } from "./legal-doc";

const text = (k: keyof typeof LEGAL_FILES) => readFileSync(`docs/legal/${LEGAL_FILES[k]}`, "utf8");

describe("Rechtstexte der Website", () => {
  it("TOM und Unterauftragnehmer nennen keine Dateipfade, Variablennamen oder internen Kommentare", () => {
    for (const k of ["tom", "unterauftragnehmer"] as const)
      expect(text(k).match(/`|<!--|\b(src|docs|deploy|drizzle|scripts)\/|\.env\b|\/api\/|\.(ts|tsx|sql|sh|md)\b|\b[A-Z]{2,}_[A-Z_]+\b/g), k).toBeNull();
  });
  it("AVV verlinkt die TOM an beiden Stellen; der Stand der Anlage stimmt überein", () => {
    expect(text("avv").match(/\]\(\/tom\)/g)).toHaveLength(2);
    const stand = text("avv").match(/\(TOM\)\]\(\/tom\) – Fassung: Entwurf, Stand (\S+)/)?.[1];
    expect(stand).toBeTruthy();
    expect(text("tom")).toContain(`Fassung: Entwurf, Stand ${stand}`);
  });
  it("Unterauftragnehmer: alle angebundenen Dienste stehen mit Stand in der Liste", () => {
    const t = text("unterauftragnehmer");
    for (const s of ["Verordnung per Foto auslesen", "Kalender-Abo", "KIM-Anbieter", "fiskaly", "E-Mail-Versand der Plattform"]) expect(t, s).toContain(`| ${s}`);
  });
});
