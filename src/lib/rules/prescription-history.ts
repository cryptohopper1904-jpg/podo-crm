/**
 * Änderungsvermerke einer Verordnung für die Anzeige (reine Funktionen): Berichtigung, Storno, Rücknahme und Wiederaufnahme. Gespeichert in
 * prescription_changes (append-only, Migration 0079) mit altem und neuem Wert; das Protokoll enthält nur Feldnamen.
 */
export const CHANGE_KINDS = ["correction", "billing_details", "cancel", "restore", "reopen"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export type ChangedValue = { key: string; label: string; old: unknown; new: unknown };

export type HistoryEntry = {
  id: string;
  /** Zeitpunkt (ISO) */
  at: string;
  /** Name der Person */
  by: string;
  kind: ChangeKind;
  note: string | null;
  values: ChangedValue[];
  /** „ärztlich geändert am …“ ("JJJJ-MM-TT") */
  doctorChangedOn: string | null;
  /** auf der Verordnung stand es richtig, nur in PodoHero falsch eingegeben */
  typo: boolean;
};

export const HISTORY_LABEL: Record<ChangeKind, string> = { cancel: "Storniert", restore: "Storno zurückgenommen", reopen: "Wiederaufgenommen", correction: "Angaben berichtigt", billing_details: "Abrechnungsangaben geändert" };

/** gespeicherter Wert als Text: leer „–“, ja/nein, Datum TT.MM.JJJJ, Positionen „78020 groß × 6“ */
export function changedValueText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "–";
  if (typeof v === "boolean") return v ? "ja" : "nein";
  if (Array.isArray(v)) return v.map((p: { position?: string; label?: string; units?: number }) => `${p.position ? `${p.position} ` : ""}${p.label ?? ""} × ${p.units ?? "?"}`).join(", ") || "–";
  const text = String(v);
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  return date ? `${date[3]}.${date[2]}.${date[1]}` : text;
}

/**
 * Begründung einer Wiederaufnahme aus der Zeit vor dem Vermerk „reopen“ (prescriptions.reopen_note, wird nicht mehr geschrieben).
 * Das Datum an der Verordnung gilt nur, solange sie seither nicht erneut wiederaufgenommen wurde.
 */
export function legacyReopen(vo: { reopenNote: string | null; reopenedAt: string | null; history: { kind: ChangeKind }[] }): { on: string | null; note: string } | null {
  if (!vo.reopenNote) return null;
  return { on: vo.history.some((h) => h.kind === "reopen") ? null : vo.reopenedAt, note: vo.reopenNote };
}
