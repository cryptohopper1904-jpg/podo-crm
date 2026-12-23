/**
 * Terminbezug im Doku-Formular (rein, getestet in doku-appointment.test.ts): welche Termine am gewählten Behandlungstag
 * zur Auswahl stehen, was vorbelegt ist und welcher Hinweis vor dem Speichern erscheint. Verbindlich prüft der Server
 * (insertTreatmentRecord in src/server/records.ts).
 */
export type DokuAppointment = { id: string; day: string; time: string; invoiced: boolean };
/** Termin, aus dem das Formular geöffnet wurde; `linkable`: nicht abgesagt/nicht erschienen, nicht an einem künftigen Tag */
export type OriginAppointment = DokuAppointment & { linkable: boolean };

export type AppointmentChoice = {
  /** zur Auswahl angebotene Termine am Behandlungstag */
  options: DokuAppointment[];
  /** Vorbelegung: Termin, aus dem geöffnet wurde, sonst ein abgerechneter, sonst der erste */
  preselected: string;
  notice: { tone: "warn" | "error"; text: string } | null;
};

const de = (iso: string) => iso.split("-").reverse().join(".");

export function appointmentChoice(input: { treatedOn: string; earliest: string; maxDays: number; origin: OriginAppointment | null; open: DokuAppointment[] }): AppointmentChoice {
  const { treatedOn, origin } = input;
  const originFits = !!origin && origin.linkable && origin.day === treatedOn;
  const lost = !!origin && !originFits;
  const tooOld = !!origin && origin.linkable && origin.day < input.earliest;
  // Der abgerechnete Termin darf nicht verloren gehen: keine Auswahl, der Server lehnt das Speichern ab
  if (origin && lost && origin.invoiced) {
    const why = tooOld ? ` Er liegt mehr als ${input.maxDays} Tage zurück und lässt sich nicht mehr nachtragen.` : origin.linkable ? ` Bitte als Behandlungsdatum den ${de(origin.day)} wählen.` : "";
    return { options: [], preselected: "", notice: { tone: "error", text: `Der Termin vom ${de(origin.day)} ist bereits abgerechnet oder angezahlt – mit einem anderen Behandlungsdatum lässt sich die Doku nicht speichern.${why} Gehört die Behandlung nicht zu diesem Termin, dokumentiere sie über die Akte.` } };
  }
  const options = input.open.filter((a) => a.day === treatedOn);
  if (originFits && !options.some((a) => a.id === origin.id)) options.unshift(origin);
  const preselected = (originFits ? origin : (options.find((a) => a.invoiced) ?? options[0]))?.id ?? "";
  if (tooOld) {
    return { options, preselected, notice: { tone: "warn", text: `Der Termin vom ${de(origin.day)} liegt mehr als ${input.maxDays} Tage zurück und lässt sich nicht mehr nachtragen. Bitte das tatsächliche Behandlungsdatum eintragen – die Doku wird nicht mit dem Termin vom ${de(origin.day)} verknüpft.` } };
  }
  if (origin && lost && treatedOn) return { options, preselected, notice: { tone: "warn", text: `Doku wird nicht mit dem Termin vom ${de(origin.day)} verknüpft.` } };
  return { options, preselected, notice: null };
}
