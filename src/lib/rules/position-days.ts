/**
 * Abgegebene Positionen je Behandlungstag (reine Funktionen, Server und Browser). PodoHero erfasst je Behandlung nur
 * „eine Einheit“, nicht die einzelnen Positionen. Meist ergibt sich die Verteilung eindeutig (6 × 78020 an 6 Tagen);
 * sonst wird vor „abrechnungsreif“ gefragt, statt etwas anzusetzen, das vielleicht nicht erbracht wurde.
 */
import { mergePositions, THERAPY_REPORT_HPNR, type PriceSnapshot, type PrescriptionPosition } from "./prescription";
import { positionInfo, toZlHpnr } from "./podologie-verguetung";

/** eine bestätigte Zeile: `position` = Schlüssel wie im Preis-Snapshot (ZL-Nummer, sonst Bezeichnung) */
export type DistributionLine = { date: string; position: string; units: number };

export type DistributionQuestion = {
  days: string[];
  positions: { code: string; label: string; units: number; maxPerDay: number }[];
  /** Vorbelegung: bei vorzeitigem Ende nur, was sicher ist bzw. schon einmal bestätigt wurde */
  suggested: DistributionLine[];
  early: boolean;
};

export const positionCode = (p: PrescriptionPosition) => toZlHpnr(p.position) ?? p.position ?? p.label;
const maxPerDay = (code: string) => Math.max(1, positionInfo(code)?.maxPerDay ?? 1);

/** Erstbefundungen: einmalig bei der ersten Behandlung */
const FIRST_DAY = ["78040", "78100", "78110"];
/** Behandlungsabschluss: einmalig bei der letzten Behandlung */
export const LAST_DAY_HPNR = "78520";
/** kleine und große Behandlung schließen sich am selben Tag aus – welche es war, weiß nur die Praxis */
const EITHER_OR = ["78010", "78020"];

/**
 * Rückfrage zur Verteilung; null = eindeutig (keine zusätzliche Eingabe).
 * @param dates Behandlungstage (mehrere Einträge je Tag erlaubt)
 * @param endedEarly weniger Einheiten erbracht als verordnet und beendet
 */
export function distributionQuestion(input: { positions: PrescriptionPosition[]; dates: string[]; endedEarly: boolean; startedOn?: string | null; stored?: PriceSnapshot | null }): DistributionQuestion | null {
  const days = [...new Set(input.dates)].sort();
  const positions = mergePositions(input.positions)
    .map((p) => ({ code: positionCode(p), label: p.label, units: p.units, maxPerDay: maxPerDay(positionCode(p)) }))
    .filter((p) => p.code !== THERAPY_REPORT_HPNR);
  if (!days.length || !positions.length) return null;
  const n = days.length;
  const both = EITHER_OR.every((c) => positions.some((p) => p.code === c));
  const startedHere = !input.startedOn || input.startedOn >= days[0];
  const lineFor = (p: (typeof positions)[number]): DistributionLine[] | null => {
    if (both && EITHER_OR.includes(p.code)) return null;
    const every = (units: number) => days.map((date) => ({ date, position: p.code, units }));
    if (p.units === 1 && n > 1 && FIRST_DAY.includes(p.code)) return startedHere ? [{ date: days[0], position: p.code, units: 1 }] : null;
    if (input.endedEarly) return positions.length === 1 && p.maxPerDay === 1 && p.units >= n ? every(1) : null;
    if (p.units === 1 && n > 1 && p.code === LAST_DAY_HPNR) return [{ date: days[n - 1], position: p.code, units: 1 }];
    if (p.maxPerDay === 1) return p.units >= n ? every(1) : null;
    return p.units === n ? every(1) : p.units >= n * p.maxPerDay ? every(p.maxPerDay) : null;
  };
  const sure = positions.map(lineFor);
  if (sure.every(Boolean)) return null;
  const confirmed = confirmedDistribution(input.stored, input.dates);
  return { days, positions, suggested: confirmed ?? sure.flatMap((x) => x ?? []), early: input.endedEarly };
}

/** Prüft die Angaben der Praxis; null = in Ordnung */
export function distributionProblem(q: DistributionQuestion, lines: DistributionLine[], emptyDaysOk: boolean): string | null {
  const de = (iso: string) => iso.split("-").reverse().join(".");
  const seen = new Set<string>();
  for (const l of lines) {
    const p = q.positions.find((x) => x.code === l.position);
    const key = `${l.date}|${l.position}`;
    if (!p || !q.days.includes(l.date) || seen.has(key)) return "Die Behandlungstage oder Positionen haben sich geändert – bitte noch einmal bestätigen.";
    seen.add(key);
    if (!Number.isInteger(l.units) || l.units < 1 || l.units > p.maxPerDay) return `${p.code} am ${de(l.date)}: höchstens ${p.maxPerDay} je Tag.`;
  }
  for (const p of q.positions) {
    const sum = lines.filter((l) => l.position === p.code).reduce((s, l) => s + l.units, 0);
    if (sum > p.units) return `${p.code} ${p.label}: verordnet sind ${p.units}, angegeben ${sum}.`;
  }
  if (!lines.length) return "Bitte mindestens eine abgegebene Leistung angeben.";
  const day = lines.map((l) => l.date);
  if (EITHER_OR.every((c) => q.positions.some((p) => p.code === c))) {
    const double = q.days.find((d) => EITHER_OR.every((c) => seen.has(`${d}|${c}`)));
    if (double) return `Am ${de(double)} sind kleine und große Behandlung angegeben – bitte nur die erbrachte wählen.`;
  }
  const empty = q.days.filter((d) => !day.includes(d));
  if (empty.length && !emptyDaysOk) return `Für ${empty.map(de).join(", ")} ist keine Leistung angegeben. Bitte ergänzen oder bestätigen, dass an diesen Tagen nichts abgegeben wurde.`;
  return null;
}

/** schon einmal von der Praxis bestätigte Verteilung, solange die Behandlungstage dieselben sind */
export function confirmedDistribution(stored: PriceSnapshot | null | undefined, dates: string[]): DistributionLine[] | null {
  if (!stored?.confirmedDistribution) return null;
  const now = [...new Set(dates)].sort().join();
  if (stored.confirmedDistribution.join() !== now) return null;
  return stored.lines.filter((l) => l.position !== THERAPY_REPORT_HPNR).map((l) => ({ date: l.date, position: l.position, units: l.units }));
}

export const DISTRIBUTION_QUESTION =
  "Welche Leistungen wurden an welchem Tag erbracht? PodoHero kann das nicht eindeutig ableiten. Bitte je Tag eintragen – abgerechnet wird nur, was hier steht.";
