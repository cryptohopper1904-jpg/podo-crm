/**
 * Vermerke zum Ablauf einer Verordnung (reine Funktionen): Storno, Rückgängig, Korrektur der Abrechnungsangaben. Sie stehen
 * unter import_data.history an der Verordnung und nur dort mit Begründung; das Protokoll enthält Feldnamen, keine Diagnosen.
 */
export type HistoryEntry = {
  /** Zeitpunkt (ISO) */
  at: string;
  /** Name der Person */
  by: string;
  kind: "cancel" | "restore" | "correction";
  note: string;
  /** geänderte Angaben (Bezeichnungen, keine Werte) */
  fields?: string[];
  /** „ärztlich geändert am …“ ("JJJJ-MM-TT") */
  doctorChangedOn?: string;
  /** auf der Verordnung stand es richtig, nur in PodoHero falsch eingegeben */
  typo?: boolean;
};

const KINDS: readonly string[] = ["cancel", "restore", "correction"];
const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function prescriptionHistory(importData: unknown): HistoryEntry[] {
  const list = asObject(importData).history;
  return Array.isArray(list) ? list.filter((e): e is HistoryEntry => typeof e?.at === "string" && typeof e?.note === "string" && KINDS.includes(e?.kind)) : [];
}

export const withHistory = (importData: unknown, entry: HistoryEntry): Record<string, unknown> => ({ ...asObject(importData), history: [...prescriptionHistory(importData), entry] });

/** Vermerke übernehmen, wenn die übrigen Herkunftsdaten ersetzt werden (z. B. Foto neu ausgelesen) */
export function keepHistory(importData: unknown, old: unknown): unknown {
  const history = prescriptionHistory(old);
  return history.length ? { ...asObject(importData), history } : importData;
}

export const HISTORY_LABEL: Record<HistoryEntry["kind"], string> = { cancel: "Storniert", restore: "Storno zurückgenommen", correction: "Angaben korrigiert" };
