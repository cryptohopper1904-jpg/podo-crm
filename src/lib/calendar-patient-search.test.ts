import { describe, expect, it } from "vitest";
import { splitNewName } from "./calendar-patient-search";

describe("splitNewName", () => {
  it("Vorname Nachname, Nachname, Vorname; nur Nachname; Nummer", () => {
    expect(splitNewName("Erika  Musterfrau")).toEqual({ firstName: "Erika", lastName: "Musterfrau" });
    expect(splitNewName("Anna Maria Beispiel")).toEqual({ firstName: "Anna Maria", lastName: "Beispiel" });
    expect(splitNewName("Beispiel, Erika")).toEqual({ firstName: "Erika", lastName: "Beispiel" });
    expect(splitNewName("Probe")).toEqual({ firstName: "", lastName: "Probe" });
    expect(splitNewName("123")).toEqual({ firstName: "", lastName: "" });
  });
});
