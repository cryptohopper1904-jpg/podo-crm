import { describe, expect, it } from "vitest";
import { publicMessage } from "./public-error";

describe("publicMessage", () => {
  it("eigene Meldung ja, Datenbank-Interna nie", () => {
    expect(publicMessage(new Error("Code gibt es schon."), "Fehler.")).toBe("Code gibt es schon.");
    expect(publicMessage(Object.assign(new Error("Failed query: insert into leads"), { query: "insert", params: [] }), "Fehler.")).toBe("Fehler.");
    expect(publicMessage(new Error("außen", { cause: Object.assign(new Error("duplicate key"), { severity: "ERROR", code: "23505" }) }), "Fehler.")).toBe("Fehler.");
    expect(publicMessage("text", "Fehler.")).toBe("Fehler.");
  });
});
