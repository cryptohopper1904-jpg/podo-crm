import { describe, expect, it } from "vitest";
import { selectNewDoctolibPatients, type KnownPatient } from "./doctolib-dedupe";

const d = (firstName: string | null, lastName: string, birthDate: string | null, externalId: string | null = null) => ({ firstName, lastName, birthDate, externalId });
const k = (firstName: string | null, lastName: string, birthDate: string | null, doctolibId: string | null = null, erased = false): KnownPatient => ({ firstName, lastName, birthDate, doctolibId, erased });

describe("Doctolib-CSV: Abgleich mit dem Bestand (L-5)", () => {
  it("dieselbe Datei ohne ID-Spalte zweimal: beim zweiten Mal ist nichts neu", () => {
    const file = [d("Erika", "Muster", "1950-03-01"), d("Hans", "Beispiel", "1948-07-12")];
    const first = selectNewDoctolibPatients(file, []);
    expect(first.fresh).toHaveLength(2);
    const second = selectNewDoctolibPatients(file, first.fresh.map((p) => k(p.firstName, p.lastName, p.birthDate)));
    expect(second).toMatchObject({ fresh: [], samePerson: 2, sameId: 0 });
  });

  it("von Hand angelegte Personen werden über Name + Geburtsdatum erkannt – auch wenn die Datei IDs hat", () => {
    const known = [k("Erika", "Müller", "1950-03-01"), k("Anna-Maria", "Weiß", "1961-01-05")];
    const r = selectNewDoctolibPatients([d("ERIKA", "Mueller", "1950-03-01", "D1"), d("Anna Maria", "Weiss", "1961-01-05", "D2"), d("Erika", "Müller", "1951-03-01", "D3")], known);
    expect(r.samePerson).toBe(2);
    expect(r.fresh.map((p) => p.externalId)).toEqual(["D3"]);
  });

  it("gleiche Doctolib-ID bleibt vorrangig (Name inzwischen geändert)", () => {
    const r = selectNewDoctolibPatients([d("Erika", "Neuname", "1950-03-01", "D1")], [k("Erika", "Altname", "1950-03-01", "D1")]);
    expect(r).toMatchObject({ fresh: [], sameId: 1, samePerson: 0 });
  });

  it("Dubletten in der Datei nur einmal; ohne Geburtsdatum kein Abgleich über den Namen", () => {
    const r = selectNewDoctolibPatients(
      [d("Erika", "Muster", "1950-03-01"), d("Erika", "Muster", "1950-03-01"), d("Ida", "Ohne", null), d("Ida", "Ohne", null), d("Eva", "Id", null, "D9"), d("Eva", "Id", null, "D9")],
      [k("Ida", "Ohne", null)],
    );
    expect(r.fresh.map((p) => `${p.firstName} ${p.lastName}`)).toEqual(["Erika Muster", "Ida Ohne", "Ida Ohne", "Eva Id"]);
    expect(r).toMatchObject({ samePerson: 1, sameId: 1 });
  });

  it("auf Wunsch gelöschte Kontaktdaten (Art. 17): nie erneut anlegen – auch nicht mit neuer ID", () => {
    const r = selectNewDoctolibPatients([d("Erika", "Muster", "1950-03-01", "D7")], [k("Erika", "Muster", "1950-03-01", null, true)]);
    expect(r).toMatchObject({ fresh: [], erased: 1 });
  });
});
