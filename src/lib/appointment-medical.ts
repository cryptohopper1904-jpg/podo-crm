/**
 * Medizinische Teile einer Terminnotiz. Der Übernahme-Assistent legt Heilmittel und Behandlungsdokumentation aus Tinana
 * in die Terminnotiz; der Empfang (ohne medical.read) darf sie nicht sehen. Rein (ohne DB); gespeichert bleibt alles.
 */
export const TINANA_REMEDIES = "Heilmittel (Tinana): ";
export const TINANA_DOCUMENTATION = "Dokumentation (Tinana): ";

const MEDICAL_START = /^(?:Heilmittel|Dokumentation) \(Tinana\):/m;
/** feste, unbedenkliche Zeilen, die bis Dezember 2026 hinter der Dokumentation standen (jetzt davor) */
const PLAIN_TAIL = [/^Übernommen aus Tinana$/, /^Status in Tinana: „[^“\n]{0,60}“$/, /^Anfahrt \S+ Min\.\/\S+ km, Rückfahrt \S+ Min\.\/\S+ km$/];

/** Notiz ohne medizinische Teile: Die Dokumentation kann mehrzeilig sein, deshalb fällt alles ab der ersten Kennung weg. */
export function withoutMedicalNotes(notes: string | null): string | null {
  const at = notes ? notes.search(MEDICAL_START) : -1;
  if (!notes || at < 0) return notes;
  const tail = notes.slice(at).split("\n");
  const keep: string[] = [];
  for (const plain of PLAIN_TAIL) if (tail.length > 1 && plain.test(tail[tail.length - 1])) keep.unshift(tail.pop()!);
  return [notes.slice(0, at).trimEnd(), ...keep].filter(Boolean).join("\n") || null;
}
