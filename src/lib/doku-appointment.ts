/**
 * Terminbezug im Doku-Formular (rein, getestet in doku-appointment.test.ts): welche Termine am gewählten Behandlungstag
 * zur Auswahl stehen, was vorbelegt ist und welcher Hinweis vor dem Speichern erscheint. Verbindlich prüft der Server
 * (insertTreatmentRecord in src/server/records.ts).
 */
export type DokuAppointment = { id: string; day: string; time: string; invoiced: boolean };
/** Termin, aus dem das Formular geöffnet wurde; `linkable`: nicht abgesagt/nicht erschienen, nicht an einem künftigen Tag */
export type OriginAppointment = DokuAppointment & { linkable: boolean };

export type AppointmentChoice = {
  /** zur Auswahl angebotene Termine: der Termin, aus dem geöffnet wurde (jeder Tag), und die am Behandlungstag */
  options: DokuAppointment[];
  /** gewählter Termin ("" = ohne Termin) */
  selected: string;
  notice: { tone: "warn" | "error"; text: string } | null;
};

const de = (iso: string) => iso.split("-").reverse().join(".");

export function appointmentChoice(input: {
  treatedOn: string;
  earliest: string;
  maxDays: number;
  origin: OriginAppointment | null;
  open: DokuAppointment[];
  /** ausdrückliche Wahl im Formular ("" = ohne Termin); null = Vorbelegung */
  picked?: string | null;
}): AppointmentChoice {
  const { treatedOn, origin } = input;
  // abgesagt, nicht erschienen oder künftig, aber abgerechnet: lässt sich nicht verknüpfen, der Server lehnt ab
  if (origin && !origin.linkable && origin.invoiced) {
    return { options: [], selected: "", notice: { tone: "error", text: `Der Termin vom ${de(origin.day)} ist bereits abgerechnet oder angezahlt, lässt sich aber nicht mit der Doku verknüpfen (abgesagt, nicht erschienen oder in der Zukunft). Bitte zuerst den Termin berichtigen oder den Beleg stornieren. Gehört die Behandlung nicht zu diesem Termin, dokumentiere sie über die Akte.` } };
  }
  const options = input.open.filter((a) => a.day === treatedOn);
  // Der Termin, aus dem geöffnet wurde, bleibt auch bei abweichendem Behandlungstag gewählt (sonst doppelt abrechenbar)
  if (origin?.linkable && !options.some((a) => a.id === origin.id)) options.unshift(origin);
  const preselected = (origin?.linkable ? origin : (options.find((a) => a.invoiced) ?? options[0]))?.id ?? "";
  const selected = input.picked != null && (input.picked === "" || options.some((a) => a.id === input.picked)) ? input.picked : preselected;
  const warn = (text: string): AppointmentChoice => ({ options, selected, notice: { tone: "warn", text } });

  if (!selected && options.length) {
    const invoiced = options.find((a) => a.invoiced);
    return warn(
      invoiced
        ? `Der Termin vom ${de(invoiced.day)} ist bereits abgerechnet oder angezahlt. „Ohne Termin“ bitte nur bei einer weiteren Behandlung wählen – sonst wird sie doppelt abgerechnet.`
        : `Doku wird nicht mit dem Termin vom ${de(options[0].day)} verknüpft. „Ohne Termin“ bitte nur bei einer weiteren Behandlung wählen – der Termin bleibt offen und wird einzeln abgerechnet.`,
    );
  }
  if (origin && !origin.linkable) return treatedOn ? warn(`Doku wird nicht mit dem Termin vom ${de(origin.day)} verknüpft.`) : { options, selected, notice: null };
  if (origin && selected === origin.id && origin.day !== treatedOn) {
    if (treatedOn) return warn(`Termin vom ${de(origin.day)} – Behandlung am ${de(treatedOn)}. Die Doku bleibt mit dem Termin verknüpft, abgerechnet wird mit dem Behandlungsdatum.`);
    if (origin.day < input.earliest) return warn(`Der Termin vom ${de(origin.day)} liegt mehr als ${input.maxDays} Tage zurück. Bitte das tatsächliche Behandlungsdatum eintragen (höchstens ${input.maxDays} Tage rückwirkend) – die Doku bleibt mit dem Termin verknüpft.`);
  }
  if (origin && selected !== origin.id) return warn(`Doku wird nicht mit dem Termin vom ${de(origin.day)} verknüpft, sondern mit dem gewählten.`);
  return { options, selected, notice: null };
}
