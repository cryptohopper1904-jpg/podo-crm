/**
 * Doctolib-CSV (Patient:innen): Welche Zeilen sind wirklich neu? Rein, ohne DB – getestet in doctolib-dedupe.test.ts.
 *
 * Abgleich mit dem Bestand (Logik-Review L-5):
 *  1. gleiche Doctolib-ID (externalIds.doctolib) → vorhanden.
 *  2. sonst Name + Geburtsdatum wie im Excel-/Übernahme-Weg (src/lib/import/excel/persist.ts): Vor- und Nachname
 *     normalisiert (normName), Geburtsdatum Pflicht. Das fängt ab: dieselbe Datei ohne ID-Spalte zweimal importiert,
 *     und Personen, die schon von Hand oder über einen anderen Weg angelegt wurden.
 *  3. Personen, deren Kontaktdaten auf Wunsch gelöscht wurden (Art. 17 DSGVO), werden nie erneut angelegt.
 * Dubletten innerhalb der Datei (gleiche ID bzw. gleicher Name + Geburtsdatum) werden nur einmal übernommen.
 * Ohne Geburtsdatum und ohne bekannte ID ist kein Abgleich möglich – solche Zeilen gelten als neu.
 */
import { normName } from "./uebernahme/tinana";

export type DoctolibDraftKey = { externalId?: string | null; firstName?: string | null; lastName: string; birthDate?: string | null };
export type KnownPatient = { doctolibId: string | null; firstName: string | null; lastName: string; birthDate: string | null; erased: boolean };

const personKey = (p: { firstName?: string | null; lastName: string; birthDate?: string | null }) => (p.birthDate ? `${normName(p.firstName)}|${normName(p.lastName)}|${p.birthDate}` : null);

export function selectNewDoctolibPatients<T extends DoctolibDraftKey>(drafts: readonly T[], known: readonly KnownPatient[]): { fresh: T[]; sameId: number; samePerson: number; erased: number } {
  const ids = new Set(known.map((k) => k.doctolibId).filter((x): x is string => !!x));
  const persons = new Set<string>();
  const erasedPersons = new Set<string>();
  for (const k of known) {
    const key = personKey(k);
    if (!key) continue;
    persons.add(key);
    if (k.erased) erasedPersons.add(key);
  }
  const out = { fresh: [] as T[], sameId: 0, samePerson: 0, erased: 0 };
  for (const d of drafts) {
    const key = personKey(d);
    if (key && erasedPersons.has(key)) {
      out.erased++;
      continue;
    }
    if (d.externalId && ids.has(d.externalId)) {
      out.sameId++;
      continue;
    }
    if (key && persons.has(key)) {
      out.samePerson++;
      continue;
    }
    if (d.externalId) ids.add(d.externalId);
    if (key) persons.add(key);
    out.fresh.push(d);
  }
  return out;
}
