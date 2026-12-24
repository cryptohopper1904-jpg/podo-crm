import { describe, expect, it } from "vitest";
import { z } from "zod";

/** Meldungen ohne eigenen Text: kurz und auf Deutsch (src/lib/zod-de.ts, geladen in src/instrumentation.ts) */
const msg = (schema: z.ZodType, v: unknown) => schema.safeParse(v).error?.issues[0]?.message ?? "";

describe("zod: deutsche Standardmeldungen", () => {
  it.each([
    ["Pflichtangabe fehlt", z.object({ a: z.string() }), {}, "Bitte alle Pflichtangaben ausfüllen."],
    ["leere Pflichtangabe", z.string().min(1), "", "Bitte alle Pflichtangaben ausfüllen."],
    ["falscher Typ", z.number(), "abc", "Bitte eine Zahl eingeben."],
    ["zu kurz", z.string().min(3), "ab", "Eingabe zu kurz (mindestens 3 Zeichen)."],
    ["zu lang", z.string().max(3), "abcd", "Eingabe zu lang (höchstens 3 Zeichen)."],
    ["zu klein", z.number().min(5), 4, "Bitte einen Wert ab 5 eingeben."],
    ["zu groß", z.number().max(5), 6, "Bitte einen Wert bis höchstens 5 eingeben."],
    ["Auswahl", z.enum(["a", "b"]), "c", "Bitte eine gültige Auswahl treffen."],
    ["Kennung", z.uuid(), "", "Ungültige Anfrage – bitte die Seite neu laden."],
    ["E-Mail", z.email(), "x", "Bitte eine gültige E-Mail-Adresse eingeben."],
    ["Muster", z.string().regex(/^\d+$/), "x", "Eingabe hat nicht das erwartete Format."],
    ["Vereinigung", z.union([z.number(), z.boolean()]), "x", "Eingabe ungültig."],
  ] as [string, z.ZodType, unknown, string][])("%s", (_n, schema, v, expected) => {
    expect(msg(schema, v)).toBe(expected);
  });

  it("eigene Meldung eines Feldes hat Vorrang", () => {
    expect(msg(z.string().min(2, "Bitte den Praxisnamen angeben."), "")).toBe("Bitte den Praxisnamen angeben.");
  });
});
