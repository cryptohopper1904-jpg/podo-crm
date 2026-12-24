/** Patient:innen-Auswahl in Formularen (src/components/patient-select.tsx) – reine Logik ohne DB. */

export type PickerPatient = { id: string; number: number; firstName: string | null; lastName: string; birthDate?: string | null; deceased?: boolean };

/**
 * Suchtext → Vorschlag für eine neue Patient:in: letztes Wort = Nachname, davor Vorname(n); „Nachname, Vorname“
 * wird erkannt. Ziffern (Patientennummer gesucht) ergeben keinen Namen.
 */
export function splitNewName(query: string): { firstName: string; lastName: string } {
  const q = query.trim().replace(/\s+/g, " ");
  if (!q || /^\d+$/.test(q)) return { firstName: "", lastName: "" };
  if (q.includes(",")) {
    const [last, ...rest] = q.split(",");
    return { firstName: rest.join(" ").trim(), lastName: last.trim() };
  }
  const words = q.split(" ");
  if (words.length === 1) return { firstName: "", lastName: words[0] };
  return { firstName: words.slice(0, -1).join(" "), lastName: words.at(-1)! };
}
