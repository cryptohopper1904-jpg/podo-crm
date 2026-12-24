import { describe, expect, it } from "vitest";
import { appointmentNotes, CONFIRM_TELL_MSG, confirmTellText, needsConfirmation } from "./appointment-confirm";

const ONLINE = "Unbestätigt – Patient im Posteingang zuordnen und Termin bestätigen.";
const PHONE = "Unbestätigt (KI-Telefon) · Med. Fußpflege (45 Min.). Patient im Posteingang zuordnen und Termin bestätigen.";

describe("Unbestätigte Termine", () => {
  it("nur Online-Buchung und KI-Telefon, solange geplant", () => {
    expect(needsConfirmation({ status: "planned", source: "online" })).toBe(true);
    expect(needsConfirmation({ status: "planned", source: "voice_agent" })).toBe(true);
    expect(needsConfirmation({ status: "confirmed", source: "online" })).toBe(false);
    expect(needsConfirmation({ status: "planned", source: "manual" })).toBe(false);
  });
  it("Bestätigen verschickt nichts: Hinweis mit Telefon oder E-Mail, Sondernummern ohne Direktlink", () => {
    expect(confirmTellText({ phone: "0151 0000000", email: "e@example.org" })).toEqual({ text: `${CONFIRM_TELL_MSG}:`, link: { label: "Anrufen: 0151 0000000", href: "tel:+491510000000" } });
    expect(confirmTellText({ phone: null, email: "e+x@example.org" }).link?.href).toBe("mailto:e%2Bx@example.org");
    expect(confirmTellText({ phone: "0900 1234567", email: null })).toEqual({ text: `${CONFIRM_TELL_MSG} (Telefon 0900 1234567).` });
    expect(confirmTellText(null)).toEqual({ text: `${CONFIRM_TELL_MSG}.` });
  });
  it("Hinweis verschwindet nach dem Bestätigen, eigene Notizen bleiben", () => {
    expect(appointmentNotes({ status: "planned", source: "online", notes: ONLINE }, false)).toMatch(/^Unbestätigt – bitte Patient:in zuordnen/);
    expect(appointmentNotes({ status: "planned", source: "online", notes: ONLINE }, true)).toBe("Unbestätigt – bitte den Termin bestätigen.");
    expect(appointmentNotes({ status: "confirmed", source: "online", notes: ONLINE }, true)).toBeNull();
    expect(appointmentNotes({ status: "confirmed", source: "voice_agent", notes: PHONE }, true)).toBe("Med. Fußpflege (45 Min.)");
    expect(appointmentNotes({ status: "planned", source: "portal", notes: `Verschoben.\n${ONLINE}` }, true)).toBe("Verschoben.");
    expect(appointmentNotes({ status: "confirmed", source: "manual", notes: "Unbestätigt, ruft zurück" }, true)).toBe("Unbestätigt, ruft zurück");
  });
});
