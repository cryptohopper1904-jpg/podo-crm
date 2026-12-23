/**
 * Bestätigte private Belege („zusätzliche Leistung“) aus den Formularen „abrechnungsreif“ und Abrechnungslauf: je Eintrag
 * „Verordnung:Beleg“, weil derselbe Beleg (Sammelrechnung) mehrere Verordnungen betreffen kann.
 */
export const MAX_PRIVATE_ACK = 500;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const KEY = new RegExp(`^${UUID}:${UUID}$`, "i");

export const privateAckKey = (prescriptionId: string, documentId: string) => `${prescriptionId}:${documentId}`;

export function readPrivateAck(form: FormData): { keys: string[] } | { error: string } {
  const keys = [...new Set(form.getAll("privateAck").map(String))];
  if (keys.length > MAX_PRIVATE_ACK) return { error: `Es sind mehr als ${MAX_PRIVATE_ACK} private Belege auf einmal bestätigt. Bitte weniger Verordnungen auswählen und mehrere kleinere Abrechnungsläufe erstellen.` };
  if (!keys.every((k) => KEY.test(k))) return { error: "Die Bestätigung der privaten Belege ist ungültig – bitte Seite neu laden." };
  return { keys };
}
