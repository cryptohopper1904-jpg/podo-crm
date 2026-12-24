/** Kennung eines geöffneten Formulars gegen doppeltes Absenden: 16–64 Zeichen aus Buchstaben, Ziffern, „-“ */
export const REQUEST_ID = /^[A-Za-z0-9-]{16,64}$/;

/** Zufälliges Formular-Token (auch ohne sicheren Kontext, anders als crypto.randomUUID) */
export function newRequestId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
