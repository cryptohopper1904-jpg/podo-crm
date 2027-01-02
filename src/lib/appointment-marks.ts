/**
 * Kalender – Symbole im Termin-Block (unten rechts): „N“ Neupatient:in, „R“ Rechnung offen (grau) bzw. geschrieben (grün).
 * Reine Logik ohne DB; die Abfrage (eine für alle Termine der Ansicht, keine N+1) steht in src/server/appointment-marks.ts.
 *
 * Neupatient:in („N“): Der Termin gehört zu einer Person, die vor diesem Termin noch nie in der Praxis war, d. h. es gibt
 *   - keinen früheren Termin derselben Person in dieser Praxis, der nicht abgesagt und nicht „nicht erschienen“ ist
 *     (geplante/bestätigte frühere Termine zählen mit – bei einer Terminserie trägt nur der erste Termin das N),
 *   - keine frühere dokumentierte Behandlung (treatment_records; die Doku zu diesem Termin selbst zählt nicht) und
 *   - keine Übernahme aus anderer Software: jede Fremd-ID bzw. jeder Import-Marker in patients.external_ids
 *     (Excel-Import „legacyExcel“ bzw. „import“, Doctolib „doctolib“ bzw. „import“ ohne Patienten-ID …) oder – für
 *     ältere Importe ohne Marker – patients.source „doctolib-csv“ bzw. „excel-import:…“ (bzw. extra.legacyExcel); dort
 *     war die Person schon Patient:in, auch wenn PodoHero ihre früheren Termine nicht kennt.
 *   Abgesagte Termine tragen kein N.
 *
 * Rechnung („R“): nur bei Terminen mit Patient:in, die erledigt sind oder (geplant/bestätigt) bereits vorbei sind – nicht bei
 *   abgesagten oder nicht wahrgenommenen. „geschrieben“ = der Termin oder ein zu ihm gehörender Doku-Eintrag steht auf
 *   einem ausgestellten Beleg (Rechnung, Quittung …; nicht Entwurf, nicht storniert, keine Anzahlung, keine Gutschrift) –
 *   dieselbe Regel wie die Doppelabrechnungs-Prüfung (assertNotInvoiced).
 *   Übernommene Termine (source „import“) wurden im bisherigen Programm abgerechnet und sind hier nicht abrechenbar:
 *   aus Excel-Rechnungen entstandene (external_id „excel:…“) gelten als „geschrieben“, alle anderen tragen kein R.
 */

/** patients.source des Doctolib-CSV-Imports (Einstellungen → Import) */
export const DOCTOLIB_CSV_SOURCE = "doctolib-csv";
/** patients.source des Excel-Imports beginnt damit (z. B. „excel-import:rechnungsmanager-0.9.2“) */
export const EXCEL_IMPORT_SOURCE_PREFIX = "excel-import";

/** external_id der Termine, die der Excel-Import aus Rechnungsdaten anlegt: „excel:<Person>:<Tag>“ */
export const EXCEL_APPOINTMENT_PREFIX = "excel:";

export type InvoiceMark = "open" | "written";
export type AppointmentMark = { newPatient: boolean; invoice: InvoiceMark | null };

export type MarkInput = { status: string; endsAt: Date; patientId: string | null; source?: string; externalId?: string | null };

/** Kommt der Termin für „R“ in Frage (wahrgenommen bzw. vorbei, mit Patient:in)? */
export function invoiceRelevant(a: MarkInput, now: Date): boolean {
  if (!a.patientId) return false;
  if (a.status === "done") return true;
  if (a.status === "cancelled" || a.status === "no_show") return false;
  return a.endsAt.getTime() <= now.getTime();
}

/** Symbole eines Termins aus den Abfrage-Ergebnissen (`newPatient`: Termin ist erster Besuch, `billed`: auf ausgestelltem Beleg) */
export function markFor(a: MarkInput, now: Date, newPatient: boolean, billed: boolean): AppointmentMark {
  const fromInvoice = a.source === "import" && !!a.externalId?.startsWith(EXCEL_APPOINTMENT_PREFIX);
  const invoice = billed || fromInvoice ? "written" : a.source === "import" ? null : "open";
  return {
    newPatient: !!a.patientId && a.status !== "cancelled" && newPatient,
    invoice: invoiceRelevant(a, now) ? invoice : null,
  };
}

export type MarkKind = "newPatient" | InvoiceMark;

/** Symbole eines Termins in fester Reihenfolge: N, dann R (offen/geschrieben); ohne Markierung keine */
export function markKinds(mark: AppointmentMark | null | undefined): MarkKind[] {
  if (!mark) return [];
  const out: MarkKind[] = [];
  if (mark.newPatient) out.push("newPatient");
  if (mark.invoice) out.push(mark.invoice);
  return out;
}

/** Beschriftung für Bildschirmleser/Tooltip */
export const MARK_LABELS = {
  newPatient: "Neupatient:in",
  open: "Rechnung offen",
  written: "Rechnung geschrieben",
} as const;
