/**
 * Import der Alt-Arbeitsmappe „Podologie Rechnungsmanager V0.9.2“ (Excel).
 * Reine Funktion: Buffer → normalisierte Entwürfe + Prüfbericht. Kein DB-Zugriff.
 *
 * Annahmen (im Bericht sichtbar, mit der Praxis zu verifizieren):
 *  - Kopfzeile in Zeile 1 (bzw. die erste der ersten 10 Zeilen, die die Pflichtspalte enthält).
 *  - Formeln: gespeichertes Ergebnis wird verwendet; =ROW()-n wird nachgerechnet.
 *  - Beträge sind Bruttobeträge in Euro.
 *  - Sammelrechnungen (Typ „SR“): Zeilen mit gesetzter SR-ID, die auf eine SR-Zeile (deren ID oder
 *    Rechnungsnummer) verweisen, werden als Positionen in diese Sammelrechnung übernommen und NICHT
 *    als eigene Rechnungen importiert (sonst doppelter Umsatz).
 *  - Sammelrechnungen ohne SR-ID-Bezug: matchReceipts ordnet die Quittungen derselben Person über Betrag und Datum zu.
 */
import ExcelJS from "exceljs";
import { unzip, XLSX_LIMITS } from "../uebernahme/zip";
import {
  asString,
  normalizeHeader,
  readCell,
  toCents,
  toIsoDate,
  toMinutes,
  toNumber,
  toVatRate,
  type Primitive,
} from "./cells";
import type {
  Channel,
  DuplicateGroup,
  FixedCostImportDraft,
  ImportReport,
  ImportResult,
  ImportWarning,
  InvoiceImportDraft,
  InvoiceKind,
  InvoiceLineDraft,
  PatientImportDraft,
  PaymentDraft,
  PaymentMethod,
  ServiceImportDraft,
  SheetName,
  VisitDraft,
  VoucherImportDraft,
} from "./types";
import { SHEET_NAMES } from "./types";
import { berlinDateIso } from "@/lib/format";

export interface ParseOptions {
  /** Referenzdatum für Ersatzwerte (z. B. fehlendes Startdatum), YYYY-MM-DD. Standard: heute. */
  today?: string;
}

/** Spaltenname → mögliche Kopfzeilen-Texte (normalisiert, inkl. Tippfehlern der Vorlage). */
type ColumnMap<K extends string> = Record<K, string[]>;

const PATIENT_COLS = {
  id: ["id"],
  salutation: ["anrede"],
  title: ["titel"],
  lastName: ["nachname", "name"],
  firstName: ["vorname"],
  street: ["straße", "strasse", "str."],
  zip: ["plz"],
  city: ["ort", "stadt"],
  route: ["route", "tour"],
  birthDate: ["geburtsdatum", "geb.", "geburtstag"],
  mobile: ["mobil", "handy", "mobilnummer"],
  landline: ["festznetz", "festnetz", "telefon"],
  email: ["e-mail", "email", "mail"],
  channel: ["bev. kanal", "bevorzugter kanal", "kanal"],
  note: ["hinweis", "notiz", "bemerkung"],
  open: ["offener betrag", "offen"],
  revenue: ["umsatz"],
  treatments: ["behandlungen"],
  lastTreatment: ["letzte behandung", "letzte behandlung"],
  status: ["status"],
} satisfies ColumnMap<string>;

const SERVICE_COLS = {
  id: ["id"],
  code: ["code", "kürzel"],
  name: ["bezeichnung", "leistung", "name"],
  price: ["preis", "betrag"],
  vat: ["steuer", "mwst", "ust", "steuersatz"],
  duration: ["dauer", "dauer (min)", "minuten"],
} satisfies ColumnMap<string>;

const VOUCHER_COLS = {
  id: ["id"],
  code: ["gutscheinnummer", "nummer", "gutschein"],
  date: ["datum", "ausgestellt"],
  validUntil: ["gültig bis", "gueltig bis"],
  amount: ["betrag", "wert"],
  remaining: ["restbetrag", "rest"],
  note: ["hinweis", "notiz"],
} satisfies ColumnMap<string>;

const INVOICE_COLS = {
  id: ["id"],
  number: ["rechnungsnummer", "nummer", "re-nr."],
  date: ["datum", "rechnungsdatum"],
  type: ["typ", "art"],
  srId: ["sr-id", "sr id"],
  patientId: ["patienten-id", "patienten id", "patient-id"],
  lastName: ["nachname"],
  firstName: ["vorname"],
  payment: ["bezahlung", "zahlart", "zahlung"],
  gsId: ["gs-id", "gs id", "gutschein-id"],
  aCash: ["a-b"],
  aCard: ["a-ec"],
  aTransfer: ["a-ü", "a-ue", "a-u"],
  aVoucher: ["a-gs"],
  total: ["summe"],
  totalSr: ["summe sr"],
  statusReceipt: ["status quittung"],
  statusSr: ["status sr"],
} satisfies ColumnMap<string>;

const FIXED_COLS = {
  category: ["fixkosten kategorie", "kategorie", "fixkosten"],
  amount: ["betrag"],
  interval: ["intervall"],
  share: ["anteil mtl.", "anteil monatlich", "anteil mtl"],
  start: ["startdatum", "start", "ab"],
} satisfies ColumnMap<string>;

type Cols<M> = { [K in keyof M]: number | undefined };

function findSheet(wb: ExcelJS.Workbook, name: SheetName): ExcelJS.Worksheet | undefined {
  return wb.worksheets.find((ws) => normalizeHeader(ws.name) === normalizeHeader(name));
}

/** Sucht die Kopfzeile (erste der ersten 10 Zeilen, die eine der Pflicht-Überschriften enthält). */
function locateColumns<M extends ColumnMap<string>>(ws: ExcelJS.Worksheet, map: M, required: keyof M): { headerRow: number; cols: Cols<M> } | null {
  for (let r = 1; r <= Math.min(10, ws.rowCount || 1); r++) {
    const row = ws.getRow(r);
    const headers = new Map<string, number>();
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const t = asString(readCell(cell, r).value);
      if (t && !headers.has(normalizeHeader(t))) headers.set(normalizeHeader(t), col);
    });
    const cols = {} as Cols<M>;
    for (const key of Object.keys(map) as (keyof M)[]) {
      cols[key] = map[key].map((alias) => headers.get(alias)).find((c) => c !== undefined);
    }
    if (cols[required] !== undefined) return { headerRow: r, cols };
  }
  return null;
}

class Ctx {
  warnings: ImportWarning[] = [];
  warn(sheet: ImportWarning["sheet"], row: number | null, message: string) {
    this.warnings.push({ sheet, row, message });
  }
}

const DERIVED_COLUMNS = new Set(["id", "open", "revenue", "treatments", "lastTreatment", "status", "route", "monthlyShare", "nextDue", "daysUntil", "sum", "sumSr", "remaining", "statusReceipt", "statusSr", "lastName", "firstName"]);

/** Liest eine Zeile als Objekt der gemappten Spalten; meldet Formeln ohne Ergebnis und Fehlerwerte. */
function readRow<M extends ColumnMap<string>>(ctx: Ctx, sheet: SheetName, row: ExcelJS.Row, cols: Cols<M>): { values: { [K in keyof M]: Primitive }; empty: boolean } {
  const values = {} as { [K in keyof M]: Primitive };
  let empty = true;
  const pending: string[] = [];
  for (const key of Object.keys(cols) as (keyof M)[]) {
    const c = cols[key];
    if (c === undefined) {
      values[key] = null;
      continue;
    }
    const rc = readCell(row.getCell(c), row.number);
    // Berechnete Excel-Spalten (Umsatz, offen, Status …) werden im CRM neu berechnet → keine Warnung
    if (rc.formulaWithoutResult && !DERIVED_COLUMNS.has(String(key))) pending.push(`Spalte „${String(key)}“: Formel ohne gespeichertes Ergebnis – bitte Datei einmal in Excel öffnen und speichern.`);
    if (rc.error && !DERIVED_COLUMNS.has(String(key))) pending.push(`Spalte „${String(key)}“: Fehlerwert ${rc.error}.`);
    values[key] = typeof rc.value === "string" && rc.value.trim() === "" ? null : rc.value;
  }
  // „leer“ = keine Zelle mit Inhalt außer evtl. einer ID-Formel (=ROW()-1 steht oft in leeren Zeilen)
  for (const key of Object.keys(values) as (keyof M)[]) {
    if (key === "id") continue;
    if (values[key] !== null) empty = false;
  }
  // Warnungen nur für Zeilen mit echtem Inhalt (leere Vorlagenzeilen enthalten nur Formeln)
  if (!empty) for (const msg of pending) ctx.warn(sheet, row.number, msg);
  return { values, empty };
}

function* dataRows(ws: ExcelJS.Worksheet, headerRow: number): Generator<ExcelJS.Row> {
  // fehlende Zeilen nur begrenzt mitzählen: eine einzelne Zeile 1048576 darf keine Million leerer Zeilen erzeugen
  let gaps = 0;
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.findRow(r) ?? (gaps++ < 1000 ? ws.getRow(r) : undefined);
    if (row) yield row;
  }
}

/**
 * größte Patienten-ID, die als Patientennummer übernommen wird; größere würden die Nummern dahinter verschieben und
 * bekommen eine neue Nummer – die ID selbst bleibt als Bezug (Rechnungen, Gutscheine, Wiedererkennung) erhalten
 */
export const MAX_LEGACY_PATIENT_ID = 9_999_999;

/** Legacy-ID als Patientennummer – nur 1 … MAX_LEGACY_PATIENT_ID, sonst null (neue Nummer) */
export const legacyPatientNumber = (legacyId: number | null): number | null =>
  legacyId !== null && legacyId > 0 && legacyId <= MAX_LEGACY_PATIENT_ID ? legacyId : null;

/** Rohwert in Hinweisen: höchstens 40 Zeichen (lange Zellen blähen sonst Vorschau und Antwort auf, R3-5) */
const rawShort = (v: string | null | undefined): string => {
  const t = v ?? "";
  return t.length > 40 ? `${t.slice(0, 40)}…` : t;
};

const toInt = (v: Primitive): number | null => {
  const n = toNumber(v);
  return n === null ? null : Math.round(n);
};

/**
 * Bezugs-ID aus Excel (Patient, Leistung, Gutschein, Rechnung): nur sichere Ganzzahlen. Größere Werte verlieren als
 * Zahl Stellen und würden beim Wiederabgleich als „1e+21“ o. Ä. verglichen – dann ohne ID übernehmen (mit Hinweis).
 */
function toLegacyId(ctx: Ctx, sheet: SheetName, row: number, v: Primitive, label = "ID"): number | null {
  const n = toInt(v);
  if (n === null || Number.isSafeInteger(n)) return n;
  ctx.warn(sheet, row, `${label} „${asString(v)}“ ist zu groß – wird ohne ${label} übernommen.`);
  return null;
}

function phone(ctx: Ctx, sheet: SheetName, row: number, v: Primitive): string | null {
  if (v === null) return null;
  if (typeof v === "number") {
    const s = String(Math.round(v));
    if (s.startsWith("49")) return `+${s}`;
    ctx.warn(sheet, row, `Telefonnummer als Zahl gespeichert – führende 0 ergänzt (${s}).`);
    return `0${s}`;
  }
  return asString(v);
}

function zip(v: Primitive): string | null {
  if (typeof v === "number") return String(Math.round(v)).padStart(5, "0");
  return asString(v);
}

export function mapChannel(v: string | null): Channel | null {
  if (!v) return "none";
  const s = v.toLowerCase().replace(/[\s-]/g, "");
  if (/whatsapp|^wa$/.test(s)) return "whatsapp";
  if (/email|^mail$/.test(s)) return "email";
  if (/sms/.test(s)) return "sms";
  if (/telefon|anruf|phone|tel\.?$/.test(s)) return "phone";
  if (/brief|post/.test(s)) return "letter";
  if (/keine?|^-$/.test(s)) return "none";
  return null;
}

function mapSalutation(v: string | null): PatientImportDraft["salutation"] | undefined {
  if (!v) return null;
  const s = v.toLowerCase().replace(/\.$/, "");
  if (s === "herr" || s === "hr") return "Herr";
  if (s === "frau" || s === "fr") return "Frau";
  if (s === "divers" || s === "d") return "Divers";
  return undefined;
}

// ───────────────────────── Patienten ─────────────────────────
function parsePatients(ctx: Ctx, ws: ExcelJS.Worksheet | undefined, report: ImportReport): PatientImportDraft[] {
  const sheet = "Patienten" as const;
  if (!ws) {
    ctx.warn(sheet, null, "Blatt „Patienten“ nicht gefunden.");
    return [];
  }
  const loc = locateColumns(ws, PATIENT_COLS, "lastName");
  if (!loc) {
    ctx.warn(sheet, null, "Kopfzeile mit „Nachname“ nicht gefunden.");
    return [];
  }
  const out: PatientImportDraft[] = [];
  const count = report.counts[sheet];
  for (const row of dataRows(ws, loc.headerRow)) {
    const { values: v, empty } = readRow(ctx, sheet, row, loc.cols);
    count.rows++;
    if (empty) {
      count.skippedEmpty++;
      continue;
    }
    const lastName = asString(v.lastName);
    const firstName = asString(v.firstName);
    if (!lastName) {
      ctx.warn(sheet, row.number, "Nachname fehlt – Zeile übersprungen.");
      count.skippedInvalid++;
      continue;
    }
    const salRaw = asString(v.salutation);
    const salutation = mapSalutation(salRaw);
    if (salutation === undefined) ctx.warn(sheet, row.number, `Unbekannte Anrede „${rawShort(salRaw)}“.`);
    const chRaw = asString(v.channel);
    let channel = mapChannel(chRaw);
    if (channel === null) {
      ctx.warn(sheet, row.number, `Unbekannter Kanal „${rawShort(chRaw)}“ – auf „keiner“ gesetzt.`);
      channel = "none";
    }
    const birthDate = toIsoDate(v.birthDate);
    if (v.birthDate !== null && !birthDate) ctx.warn(sheet, row.number, `Geburtsdatum nicht lesbar („${rawShort(asString(v.birthDate))}“).`);
    const email = asString(v.email)?.toLowerCase() ?? null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ctx.warn(sheet, row.number, `E-Mail-Adresse wirkt ungültig („${rawShort(email)}“).`);
    const legacyId = toLegacyId(ctx, sheet, row.number, v.id);
    // unplausibel große IDs würden die Patientennummern dahinter verschieben (Nummer = ID): neue Nummer, ID bleibt Bezug
    if (legacyId !== null && legacyId > MAX_LEGACY_PATIENT_ID) {
      ctx.warn(
        sheet,
        row.number,
        `ID ${legacyId} ist zu groß für eine Patientennummer (höchstens ${MAX_LEGACY_PATIENT_ID.toLocaleString("de-DE")}) – neue Patientennummer wird vergeben, die ID bleibt als Bezug (Rechnungen, Gutscheine) erhalten.`,
      );
    } else if (legacyId === null) ctx.warn(sheet, row.number, toInt(v.id) === null ? "ID fehlt – neue Patientennummer wird vergeben." : "Neue Patientennummer wird vergeben.");
    out.push({
      row: row.number,
      legacyId,
      salutation: salutation ?? null,
      title: asString(v.title),
      lastName,
      firstName,
      street: asString(v.street),
      zip: zip(v.zip),
      city: asString(v.city),
      route: asString(v.route),
      birthDate,
      phoneMobile: phone(ctx, sheet, row.number, v.mobile),
      phoneLandline: phone(ctx, sheet, row.number, v.landline),
      email,
      preferredChannel: channel,
      notes: asString(v.note),
      legacy: {
        openAmountCents: toCents(v.open),
        revenueCents: toCents(v.revenue),
        treatments: toInt(v.treatments),
        lastTreatment: toIsoDate(v.lastTreatment),
        status: asString(v.status),
      },
    });
    count.imported++;
  }
  // doppelte Legacy-IDs
  const seen = new Map<number, number>();
  for (const p of out) {
    if (p.legacyId === null) continue;
    const prev = seen.get(p.legacyId);
    if (prev !== undefined) ctx.warn(sheet, p.row, `ID ${p.legacyId} doppelt (auch Zeile ${prev}) – neue Nummer wird vergeben.`);
    else seen.set(p.legacyId, p.row);
  }
  return out;
}

export function findDuplicates(patients: PatientImportDraft[]): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];
  const add = (reason: DuplicateGroup["reason"], keyFn: (p: PatientImportDraft) => string | null) => {
    const map = new Map<string, PatientImportDraft[]>();
    for (const p of patients) {
      const k = keyFn(p);
      if (!k) continue;
      const list = map.get(k);
      if (list) list.push(p);
      else map.set(k, [p]);
    }
    for (const [value, list] of map) {
      if (list.length > 1) groups.push({ sheet: "Patienten", reason, value, rows: list.map((p) => p.row), legacyIds: list.map((p) => p.legacyId) });
    }
  };
  const norm = (s: string | null) => (s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss").replace(/\s+/g, " ").trim();
  add("name_birthdate", (p) => (p.birthDate ? `${norm(p.lastName)}|${norm(p.firstName)}|${p.birthDate}` : null));
  add("email", (p) => p.email);
  const digits = (s: string | null) => {
    if (!s) return null;
    const d = s.replace(/\D/g, "").replace(/^(00)?49/, "0");
    return d.length >= 6 ? d : null;
  };
  // je Patient alle Nummern prüfen
  const phoneMap = new Map<string, PatientImportDraft[]>();
  for (const p of patients) {
    for (const n of new Set([digits(p.phoneMobile), digits(p.phoneLandline)])) {
      if (!n) continue;
      const list = phoneMap.get(n);
      if (list) list.push(p);
      else phoneMap.set(n, [p]);
    }
  }
  for (const [value, list] of phoneMap) {
    if (list.length > 1) groups.push({ sheet: "Patienten", reason: "phone", value, rows: list.map((p) => p.row), legacyIds: list.map((p) => p.legacyId) });
  }
  return groups;
}

// ───────────────────────── Leistungen ─────────────────────────
function parseServices(ctx: Ctx, ws: ExcelJS.Worksheet | undefined, report: ImportReport): ServiceImportDraft[] {
  const sheet = "Leistungen" as const;
  if (!ws) {
    ctx.warn(sheet, null, "Blatt „Leistungen“ nicht gefunden.");
    return [];
  }
  const loc = locateColumns(ws, SERVICE_COLS, "code");
  if (!loc) {
    ctx.warn(sheet, null, "Kopfzeile mit „Code“ nicht gefunden.");
    return [];
  }
  const out: ServiceImportDraft[] = [];
  const codes = new Set<string>();
  const count = report.counts[sheet];
  for (const row of dataRows(ws, loc.headerRow)) {
    const { values: v, empty } = readRow(ctx, sheet, row, loc.cols);
    count.rows++;
    if (empty) {
      count.skippedEmpty++;
      continue;
    }
    const code = asString(v.code);
    const priceCents = toCents(v.price);
    if (!code || priceCents === null) {
      ctx.warn(sheet, row.number, "Code oder Preis fehlt – Zeile übersprungen.");
      count.skippedInvalid++;
      continue;
    }
    if (codes.has(code.toUpperCase())) {
      ctx.warn(sheet, row.number, `Code „${code}“ doppelt – Zeile übersprungen.`);
      count.skippedInvalid++;
      continue;
    }
    codes.add(code.toUpperCase());
    let vatRate = toVatRate(v.vat) ?? 0;
    if (![0, 7, 19].includes(vatRate)) {
      ctx.warn(sheet, row.number, `Ungewöhnlicher Steuersatz ${vatRate} % – bitte prüfen.`);
    }
    if (vatRate < 0) vatRate = 0;
    const durationMin = toMinutes(v.duration) ?? 30;
    if (v.duration === null) ctx.warn(sheet, row.number, "Dauer fehlt – 30 Minuten angenommen.");
    out.push({ row: row.number, legacyId: toLegacyId(ctx, sheet, row.number, v.id), code, name: asString(v.name) ?? code, priceCents, vatRate, durationMin });
    count.imported++;
  }
  return out;
}

// ───────────────────────── Gutscheine ─────────────────────────
/** Regelverjährung § 195/199 BGB: 3 Jahre zum Jahresende */
function defaultVoucherValidity(issuedAt: string): string {
  return `${Number(issuedAt.slice(0, 4)) + 3}-12-31`;
}

function parseVouchers(ctx: Ctx, ws: ExcelJS.Worksheet | undefined, report: ImportReport, today: string): VoucherImportDraft[] {
  const sheet = "Gutscheine" as const;
  if (!ws) {
    ctx.warn(sheet, null, "Blatt „Gutscheine“ nicht gefunden.");
    return [];
  }
  const loc = locateColumns(ws, VOUCHER_COLS, "code");
  if (!loc) {
    ctx.warn(sheet, null, "Kopfzeile mit „Gutscheinnummer“ nicht gefunden.");
    return [];
  }
  const out: VoucherImportDraft[] = [];
  const count = report.counts[sheet];
  const codes = new Set<string>();
  for (const row of dataRows(ws, loc.headerRow)) {
    const { values: v, empty } = readRow(ctx, sheet, row, loc.cols);
    count.rows++;
    if (empty) {
      count.skippedEmpty++;
      continue;
    }
    const code = typeof v.code === "number" ? String(v.code) : asString(v.code);
    const amountCents = toCents(v.amount);
    if (!code || amountCents === null) {
      ctx.warn(sheet, row.number, "Gutscheinnummer oder Betrag fehlt – Zeile übersprungen.");
      count.skippedInvalid++;
      continue;
    }
    if (codes.has(code)) {
      ctx.warn(sheet, row.number, `Gutscheinnummer „${code}“ doppelt – Zeile übersprungen.`);
      count.skippedInvalid++;
      continue;
    }
    codes.add(code);
    let issuedAt = toIsoDate(v.date);
    if (!issuedAt) {
      ctx.warn(sheet, row.number, "Ausstellungsdatum fehlt – Importdatum verwendet.");
      issuedAt = today;
    }
    let validUntil = toIsoDate(v.validUntil);
    if (!validUntil) {
      validUntil = defaultVoucherValidity(issuedAt);
      ctx.warn(sheet, row.number, `„Gültig bis“ fehlt – gesetzliche Frist bis ${validUntil} angenommen.`);
    }
    const remainingCents = toCents(v.remaining);
    if (remainingCents !== null && (remainingCents < 0 || remainingCents > amountCents)) {
      ctx.warn(sheet, row.number, "Restbetrag liegt außerhalb von 0 … Betrag.");
    }
    out.push({ row: row.number, legacyId: toLegacyId(ctx, sheet, row.number, v.id), code, issuedAt, validUntil, amountCents, remainingCents, note: asString(v.note) });
    count.imported++;
  }
  return out;
}

// ───────────────────────── Rechnungen ─────────────────────────
function mapKind(t: string | null): InvoiceKind | null {
  const s = (t ?? "").trim().toUpperCase();
  if (s === "R" || s === "RECHNUNG") return "invoice";
  if (s === "Q" || s === "QUITTUNG") return "receipt";
  if (s === "SR" || s === "SAMMELRECHNUNG") return "collective";
  return null;
}

function singleMethod(s: string): PaymentMethod | null {
  if (/gutschein/.test(s)) return "voucher";
  if (/überweisung|ueberweisung|uberweisung|transfer/.test(s)) return "transfer";
  if (/\bec\b|karte|sumup|kreditkarte|girocard/.test(s)) return "card";
  if (/\bbar\b|^bar/.test(s)) return "cash";
  return null;
}

interface PaymentParse {
  payments: PaymentDraft[];
  warnings: string[];
}

export function parsePayment(
  raw: string | null,
  totalCents: number,
  split: { cash: number | null; card: number | null; transfer: number | null; voucher: number | null },
  voucherLegacyId: number | null,
): PaymentParse {
  const s = (raw ?? "").toLowerCase().trim();
  const warnings: string[] = [];
  const splitPayments = (): PaymentDraft[] => {
    const list: PaymentDraft[] = [];
    if (split.cash) list.push({ method: "cash", amountCents: split.cash });
    if (split.card) list.push({ method: "card", amountCents: split.card });
    if (split.transfer) list.push({ method: "transfer", amountCents: split.transfer });
    if (split.voucher) list.push({ method: "voucher", amountCents: split.voucher, voucherLegacyId });
    return list.filter((p) => p.amountCents > 0);
  };
  const hasSplit = [split.cash, split.card, split.transfer, split.voucher].some((x) => !!x && x > 0);

  if (/gemischt|misch/.test(s) || (!s && hasSplit)) {
    const list = splitPayments();
    if (list.length === 0) warnings.push("Gemischte Zahlung ohne Teilbeträge (A-B/A-EC/A-Ü/A-GS).");
    return { payments: list, warnings };
  }
  if (!s) {
    warnings.push("Bezahlung leer – als offen importiert.");
    return { payments: [], warnings };
  }
  if (/offen|unbezahlt|ausstehend/.test(s)) return { payments: [], warnings };
  const method = singleMethod(s);
  if (!method) {
    warnings.push(`Unbekannte Bezahlart „${raw}“ – als offen importiert.`);
    return { payments: [], warnings };
  }
  if (method === "voucher") {
    const amt = split.voucher && split.voucher > 0 ? split.voucher : totalCents;
    if (voucherLegacyId === null) warnings.push("Zahlung per Gutschein ohne GS-ID.");
    const list: PaymentDraft[] = [{ method, amountCents: Math.min(amt, totalCents), voucherLegacyId }];
    // Rest ggf. über weitere Teilbeträge
    const rest = splitPayments().filter((p) => p.method !== "voucher");
    return { payments: [...list, ...rest], warnings };
  }
  if (!/bezahlt|erhalten|ok/.test(s)) warnings.push(`Zahlstatus in „${raw}“ unklar – als bezahlt angenommen.`);
  return { payments: [{ method, amountCents: totalCents }], warnings };
}

function computeVat(totalCents: number, rate: number): number {
  return rate > 0 ? Math.round((totalCents * rate) / (100 + rate)) : 0;
}

function parseInvoices(ctx: Ctx, ws: ExcelJS.Worksheet | undefined, report: ImportReport, services: ServiceImportDraft[]): { invoices: InvoiceImportDraft[]; visits: VisitDraft[] } {
  const sheet = "Rechnungen" as const;
  if (!ws) {
    ctx.warn(sheet, null, "Blatt „Rechnungen“ nicht gefunden.");
    return { invoices: [], visits: [] };
  }
  const loc = locateColumns(ws, INVOICE_COLS, "number");
  if (!loc) {
    ctx.warn(sheet, null, "Kopfzeile mit „Rechnungsnummer“ nicht gefunden.");
    return { invoices: [], visits: [] };
  }
  // Positionsspalten L1/A1/F1 … L10/A10/F10 suchen
  const header = new Map<string, number>();
  ws.getRow(loc.headerRow).eachCell((cell, col) => {
    const t = asString(readCell(cell, loc.headerRow).value);
    if (t) header.set(normalizeHeader(t), col);
  });
  const lineCols: { n: number; l: number; a?: number; f?: number }[] = [];
  for (let n = 1; n <= 10; n++) {
    const l = header.get(`l${n}`);
    if (l !== undefined) lineCols.push({ n, l, a: header.get(`a${n}`), f: header.get(`f${n}`) });
  }
  if (lineCols.length === 0) ctx.warn(sheet, null, "Keine Positionsspalten (L1/A1/F1 …) gefunden.");

  const serviceByCode = new Map(services.map((s) => [s.code.toUpperCase(), s]));
  const count = report.counts[sheet];
  type Raw = { draft: InvoiceImportDraft; srRef: string | null };
  const raws: Raw[] = [];
  const numbers = new Set<string>();

  for (const row of dataRows(ws, loc.headerRow)) {
    const { values: v, empty } = readRow(ctx, sheet, row, loc.cols);
    const lineCells = lineCols.map((c) => ({
      n: c.n,
      code: asString(readCell(row.getCell(c.l), row.number).value),
      qty: c.a !== undefined ? toNumber(readCell(row.getCell(c.a), row.number).value) : null,
      factor: c.f !== undefined ? toNumber(readCell(row.getCell(c.f), row.number).value) : null,
    }));
    count.rows++;
    if (empty && lineCells.every((l) => !l.code)) {
      count.skippedEmpty++;
      continue;
    }
    const number = typeof v.number === "number" ? String(v.number) : asString(v.number);
    if (!number) {
      ctx.warn(sheet, row.number, "Rechnungsnummer fehlt – Zeile übersprungen.");
      count.skippedInvalid++;
      continue;
    }
    if (numbers.has(number)) {
      ctx.warn(sheet, row.number, `Rechnungsnummer „${number}“ doppelt – Zeile übersprungen.`);
      count.skippedInvalid++;
      continue;
    }
    numbers.add(number);
    const typeRaw = asString(v.type);
    let kind = mapKind(typeRaw);
    if (!kind) {
      ctx.warn(sheet, row.number, `Unbekannter Typ „${typeRaw ?? ""}“ – als Rechnung importiert.`);
      kind = "invoice";
    }
    const issuedAt = toIsoDate(v.date);
    if (!issuedAt) ctx.warn(sheet, row.number, "Rechnungsdatum fehlt oder ist nicht lesbar.");

    const lines: InvoiceLineDraft[] = [];
    for (const lc of lineCells) {
      if (!lc.code) continue;
      const svc = serviceByCode.get(lc.code.toUpperCase());
      if (!svc) ctx.warn(sheet, row.number, `Leistung „${lc.code}“ (L${lc.n}) nicht im Blatt „Leistungen“ – Preis 0 €.`);
      const quantity = lc.qty ?? 1;
      const factor = lc.factor ?? 1;
      const unit = svc?.priceCents ?? 0;
      lines.push({
        position: lines.length + 1,
        serviceCode: lc.code,
        description: svc?.name ?? lc.code,
        quantity,
        factor,
        unitPriceCents: unit,
        vatRate: svc?.vatRate ?? 0,
        totalCents: Math.round(unit * quantity * factor),
      });
    }
    const linesTotal = lines.reduce((a, l) => a + l.totalCents, 0);
    const sum = toCents(v.total);
    const sumSr = toCents(v.totalSr);
    let totalCents = kind === "collective" ? sumSr ?? sum ?? linesTotal : sum ?? linesTotal;
    if (sum === null && lines.length > 0) ctx.warn(sheet, row.number, "Summe fehlt – aus Positionen berechnet.");
    if (sum !== null && lines.length > 0 && Math.abs(sum - linesTotal) > 1 && kind !== "collective") {
      ctx.warn(sheet, row.number, `Summe ${(sum / 100).toFixed(2)} € weicht von Positionen ${(linesTotal / 100).toFixed(2)} € ab – Summe aus Excel übernommen.`);
    }
    if (totalCents < 0) totalCents = 0;

    const gsId = toLegacyId(ctx, sheet, row.number, v.gsId, "GS-ID");
    const pay = parsePayment(asString(v.payment), totalCents, { cash: toCents(v.aCash), card: toCents(v.aCard), transfer: toCents(v.aTransfer), voucher: toCents(v.aVoucher) }, gsId);
    pay.warnings.forEach((w) => ctx.warn(sheet, row.number, w));
    const srRefRaw = v.srId;
    const srNum = typeof srRefRaw === "number" ? toLegacyId(ctx, sheet, row.number, srRefRaw, "SR-ID") : null;
    const srRef = srRefRaw === null ? null : typeof srRefRaw === "number" ? (srNum === null ? null : String(srNum)) : asString(srRefRaw);

    raws.push({
      srRef: kind === "collective" ? null : srRef,
      draft: {
        row: row.number,
        legacyId: toLegacyId(ctx, sheet, row.number, v.id),
        number,
        issuedAt,
        kind,
        typeRaw,
        patientLegacyId: toLegacyId(ctx, sheet, row.number, v.patientId, "Patienten-ID"),
        lastName: asString(v.lastName),
        firstName: asString(v.firstName),
        paymentRaw: asString(v.payment),
        status: "issued",
        voucherLegacyId: gsId,
        payments: pay.payments,
        totalCents,
        netCents: 0,
        vatCents: 0,
        lines,
        statusReceipt: asString(v.statusReceipt),
        statusCollective: asString(v.statusSr),
        collectedLegacyIds: [],
        collectedNumbers: [],
      },
    });
  }

  // Sammelrechnungen zusammenführen
  const collectives = raws.filter((r) => r.draft.kind === "collective");
  const findSr = (ref: string) =>
    collectives.find((c) => (c.draft.legacyId !== null && String(c.draft.legacyId) === ref) || c.draft.number === ref);
  const result: InvoiceImportDraft[] = [];
  for (const r of raws) {
    if (r.srRef) {
      const sr = findSr(r.srRef);
      if (sr) {
        if (r.draft.legacyId !== null) sr.draft.collectedLegacyIds.push(r.draft.legacyId);
        sr.draft.collectedNumbers.push(r.draft.number);
        for (const l of r.draft.lines) sr.draft.lines.push({ ...l, position: sr.draft.lines.length + 1, description: `${l.description} (${r.draft.issuedAt ?? r.draft.number})` });
        if (sr.draft.patientLegacyId === null) sr.draft.patientLegacyId = r.draft.patientLegacyId;
        report.collectiveParts++;
        continue;
      }
      ctx.warn(sheet, r.draft.row, `SR-ID „${r.srRef}“ verweist auf keine Sammelrechnung – als Einzelrechnung importiert.`);
    }
    result.push(r.draft);
  }

  const { drafts: merged, vatOf } = matchReceipts(ctx, result, report);

  for (const d of merged) {
    if (d.kind === "collective") {
      const linesTotal = d.lines.reduce((a, l) => a + l.totalCents, 0);
      if (d.totalCents === 0 && linesTotal > 0) d.totalCents = linesTotal;
      else if (d.lines.length > 0 && Math.abs(d.totalCents - linesTotal) > 1) {
        ctx.warn(sheet, d.row, `Sammelrechnung: Summe ${(d.totalCents / 100).toFixed(2)} € ≠ Positionen ${(linesTotal / 100).toFixed(2)} €.`);
      }
      // Zahlungsbeträge auf die Gesamtsumme beziehen (bei Einzelzahlart)
      if (d.payments.length === 1 && d.payments[0].method !== "voucher") d.payments[0].amountCents = d.totalCents;
    }
    d.vatCents = vatOf.get(d) ?? vatOfDraft(d);
    d.netCents = d.totalCents - d.vatCents;
    if (d.creditedNumbers?.length) {
      d.status = "paid";
      count.imported++;
      continue;
    }
    const paid = paidSum(d);
    if (paid > d.totalCents + 1) ctx.warn(sheet, d.row, `Zahlungen ${(paid / 100).toFixed(2)} € übersteigen Summe ${(d.totalCents / 100).toFixed(2)} €.`);
    d.status = paid >= d.totalCents && d.totalCents >= 0 && (paid > 0 || d.totalCents === 0) ? "paid" : paid > 0 ? "partially_paid" : "issued";
    count.imported++;
  }
  return { invoices: merged, visits: visitsOf(raws.map((r) => r.draft), merged) };
}

const paidSum = (d: InvoiceImportDraft) => d.payments.reduce((a, p) => a + p.amountCents, 0);

/**
 * Sammelrechnungen ohne Einzelzeilen mit SR-ID: Quittungen derselben Person zuordnen, sonst zählte derselbe Umsatz zweimal.
 * In Frage kommen noch freie Quittungen, nicht jünger als die Sammelrechnung, aus ihrem Jahr (Sammelrechnung im Januar:
 * zuerst aus dem Vorjahr). Entweder ergeben alle zusammen genau ihren Betrag oder einzelne haben ihn (dann die älteste).
 *  - bezahlt: Quittungen bleiben eigene Belege mit Zahlung und werden angerechnet; die Zahlung der Sammelrechnung entfällt.
 *  - offen: sie gehen in der Sammelrechnung auf (wie Zeilen mit SR-ID), offen oder bezahlt ist nur diese.
 *  - teils bezahlt, teils offen oder kein passender Betrag: nichts wird geändert, es gibt einen Hinweis.
 * `vatOf`: USt der Sammelrechnung = Summe ihrer Quittungen (bei Rabatten sonst abweichend).
 */
function matchReceipts(ctx: Ctx, drafts: InvoiceImportDraft[], report: ImportReport): { drafts: InvoiceImportDraft[]; vatOf: Map<InvoiceImportDraft, number> } {
  const sheet = "Rechnungen" as const;
  const byPatient = new Map<number, InvoiceImportDraft[]>();
  for (const d of drafts) {
    if (d.kind !== "receipt" || d.patientLegacyId === null || !d.issuedAt || d.totalCents <= 0) continue;
    const list = byPatient.get(d.patientLegacyId);
    if (list) list.push(d);
    else byPatient.set(d.patientLegacyId, [d]);
  }
  for (const list of byPatient.values()) list.sort((a, b) => a.issuedAt!.localeCompare(b.issuedAt!) || a.row - b.row);
  const state = (q: InvoiceImportDraft) => (paidSum(q) >= q.totalCents ? "paid" : paidSum(q) === 0 ? "open" : "partial");
  const absorbed = new Set<InvoiceImportDraft>();
  const vatOf = new Map<InvoiceImportDraft, number>();
  const collectives = drafts
    .filter((d) => d.kind === "collective" && d.totalCents > 0 && !d.collectedNumbers.length)
    .sort((a, b) => (a.issuedAt ?? "").localeCompare(b.issuedAt ?? "") || a.row - b.row);
  for (const sr of collectives) {
    const hint = (why: string) => ctx.warn(sheet, sr.row, `Sammelrechnung „${sr.number}“: ${why} – bitte prüfen, der Umsatz kann doppelt zählen.`);
    if (!sr.issuedAt || sr.patientLegacyId === null) {
      hint("ohne Datum oder Patienten-ID lassen sich keine Quittungen zuordnen");
      continue;
    }
    const list = byPatient.get(sr.patientLegacyId) ?? [];
    const year = Number(sr.issuedAt.slice(0, 4));
    const years = sr.issuedAt.slice(5, 7) === "01" ? [year - 1, year] : [year];
    // alle Möglichkeiten sammeln, auch über beide Jahre
    const options: InvoiceImportDraft[][] = [];
    for (const y of years) {
      const free = list.filter((q) => q.issuedAt! <= sr.issuedAt! && q.issuedAt!.startsWith(`${y}-`));
      if (free.length && free.reduce((a, q) => a + q.totalCents, 0) === sr.totalCents) options.push(free);
      else for (const q of free) if (q.totalCents === sr.totalCents) options.push([q]);
    }
    // teils bezahlt, teils offen: welche gemeint ist, lässt sich nicht erkennen – sonst gilt die erste Möglichkeit
    const all = options.flat();
    const parts = new Set(all.map(state)).size > 1 ? all : (options[0] ?? []);
    if (!parts.length) {
      hint(list.length ? "keine Quittung dieser Person passt zu Betrag und Datum" : "keine Quittung dieser Person gefunden");
      continue;
    }
    const states = new Set(parts.map(state));
    if (states.size > 1 || states.has("partial")) {
      hint("die passenden Quittungen sind teils bezahlt, teils offen und wurden nicht zugeordnet");
      continue;
    }
    const open = states.has("open");
    // zugeordnete Quittungen stehen nicht mehr zur Wahl
    byPatient.set(sr.patientLegacyId, list.filter((q) => !parts.includes(q)));
    if (!sr.lines.length) {
      for (const q of parts) for (const l of q.lines) sr.lines.push({ ...l, position: sr.lines.length + 1, description: `${l.description} (${q.issuedAt})` });
      vatOf.set(sr, parts.reduce((a, q) => a + vatOfDraft(q), 0));
    }
    if (open) {
      for (const q of parts) {
        absorbed.add(q);
        if (q.legacyId !== null) sr.collectedLegacyIds.push(q.legacyId);
        sr.collectedNumbers.push(q.number);
      }
      report.collectiveParts += parts.length;
      continue;
    }
    if (paidSum(sr) < sr.totalCents) ctx.warn(sheet, sr.row, `Sammelrechnung „${sr.number}“ ist als offen vermerkt, ihre Quittungen sind aber bezahlt – als bezahlt übernommen.`);
    else {
      const methods = (ds: InvoiceImportDraft[]) => [...new Set(ds.flatMap((d) => d.payments.map((p) => p.method)))].sort().join();
      if (methods([sr]) !== methods(parts)) ctx.warn(sheet, sr.row, `Sammelrechnung „${sr.number}“ nennt eine andere Zahlungsart als ihre Quittungen – es gelten die Zahlungen der Quittungen.`);
    }
    sr.creditedNumbers = parts.map((q) => q.number);
    sr.payments = [];
    report.creditedReceipts = (report.creditedReceipts ?? 0) + parts.length;
  }
  return { drafts: drafts.filter((d) => !absorbed.has(d)), vatOf };
}

/** USt aus den Positionen, anteilig auf die Summe skaliert */
function vatOfDraft(d: InvoiceImportDraft): number {
  const linesTotal = d.lines.reduce((a, l) => a + l.totalCents, 0);
  const vatLines = d.lines.reduce((a, l) => a + computeVat(l.totalCents, l.vatRate), 0);
  return linesTotal > 0 ? Math.round((vatLines * d.totalCents) / linesTotal) : 0;
}

/** Belege nur über Gutscheine oder Pflegeprodukte sind kein Behandlungstag */
const NO_VISIT = /gutschein|creme|salbe|serum|schlauch|kappe|produkt|antimyx|\bgel\b/i;
const HOME_VISIT = /anfahrt|hausbesuch|wegegeld/i;

/** Behandlungstage aus den Belegdaten; Sammelrechnungen tragen nicht den Behandlungstag */
function visitsOf(drafts: InvoiceImportDraft[], result: InvoiceImportDraft[]): VisitDraft[] {
  const home = new Map(result.flatMap((d) => d.collectedNumbers.map((n) => [n, d.number] as const)));
  const out = new Map<string, VisitDraft>();
  for (const d of drafts) {
    if (d.kind === "collective" || d.patientLegacyId === null || !d.issuedAt || !d.lines.some((l) => !NO_VISIT.test(l.description))) continue;
    const key = `${d.patientLegacyId}|${d.issuedAt}`;
    const v = out.get(key) ?? { patientLegacyId: d.patientLegacyId, date: d.issuedAt, homeVisit: false, numbers: [] };
    v.numbers.push(home.get(d.number) ?? d.number);
    v.homeVisit ||= d.lines.some((l) => HOME_VISIT.test(l.description));
    out.set(key, v);
  }
  return [...out.values()];
}

// ───────────────────────── Kalkulation (Fixkosten) ─────────────────────────
function mapInterval(v: string | null): FixedCostImportDraft["interval"] | null {
  const s = (v ?? "").toLowerCase();
  if (!s) return null;
  if (/monat/.test(s)) return "monthly";
  if (/quartal/.test(s)) return "quarterly";
  if (/jahr|jähr|jaehr/.test(s)) return "yearly";
  return null;
}

function parseFixedCosts(ctx: Ctx, ws: ExcelJS.Worksheet | undefined, report: ImportReport, today: string): FixedCostImportDraft[] {
  const sheet = "Kalkulation" as const;
  if (!ws) {
    ctx.warn(sheet, null, "Blatt „Kalkulation“ nicht gefunden.");
    return [];
  }
  const loc = locateColumns(ws, FIXED_COLS, "category");
  if (!loc) {
    ctx.warn(sheet, null, "Kopfzeile mit „Fixkosten Kategorie“ nicht gefunden.");
    return [];
  }
  const out: FixedCostImportDraft[] = [];
  const count = report.counts[sheet];
  for (const row of dataRows(ws, loc.headerRow)) {
    const { values: v } = readRow(ctx, sheet, row, loc.cols);
    count.rows++;
    const category = asString(v.category);
    if (!category && v.amount === null) {
      count.skippedEmpty++;
      continue;
    }
    if (category && /^(summe|gesamt|total)/i.test(category)) {
      count.skippedEmpty++;
      continue;
    }
    const amountCents = toCents(v.amount);
    if (!category || amountCents === null) {
      ctx.warn(sheet, row.number, "Kategorie oder Betrag fehlt – Zeile übersprungen.");
      count.skippedInvalid++;
      continue;
    }
    let interval = mapInterval(asString(v.interval));
    if (!interval) {
      ctx.warn(sheet, row.number, `Intervall „${asString(v.interval) ?? ""}“ unbekannt – monatlich angenommen.`);
      interval = "monthly";
    }
    let startDate = toIsoDate(v.start);
    if (!startDate) {
      startDate = `${today.slice(0, 4)}-01-01`;
      ctx.warn(sheet, row.number, `Startdatum fehlt – ${startDate} angenommen.`);
    }
    const divisor = interval === "monthly" ? 1 : interval === "quarterly" ? 3 : 12;
    const computedShare = Math.round(amountCents / divisor);
    const share = toCents(v.share);
    if (share !== null && Math.abs(share - computedShare) > 1) {
      ctx.warn(sheet, row.number, `Anteil mtl. ${(share / 100).toFixed(2)} € passt nicht zu Betrag/Intervall (${(computedShare / 100).toFixed(2)} €).`);
    }
    out.push({ row: row.number, category, amountCents, interval, monthlyShareCents: computedShare, startDate });
    count.imported++;
  }
  return out;
}

// ───────────────────────── Einstieg ─────────────────────────
export async function parseWorkbook(buffer: ArrayBuffer | Uint8Array, opts: ParseOptions = {}): Promise<ImportResult> {
  const today = opts.today ?? berlinDateIso();
  const wb = new ExcelJS.Workbook();
  const ctx = new Ctx();
  const report: ImportReport = {
    counts: Object.fromEntries(SHEET_NAMES.map((n) => [n, { rows: 0, imported: 0, skippedEmpty: 0, skippedInvalid: 0 }])) as ImportReport["counts"],
    warnings: ctx.warnings,
    duplicates: [],
    skippedEmptyRows: 0,
    collectiveParts: 0,
  };
  try {
    const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const cleaned = await keepCellParts(data);
    // benannte Bereiche ebenso: exceljs legt sonst für jede Zelle des Bereichs ein Objekt an
    Object.defineProperty(wb.definedNames, "model", { get: () => [], set: () => {} });
    const merges = collectMerges(wb);
    await wb.xlsx.load(cleaned as unknown as Parameters<ExcelJS.Workbook["xlsx"]["load"]>[0], { ignoreNodes: IGNORED_NODES } as unknown as Parameters<ExcelJS.Workbook["xlsx"]["load"]>[1]);
    fillMerged(wb, merges);
    assertReasonableSize(wb);
  } catch (e) {
    ctx.warn("Arbeitsmappe", null, `Datei konnte nicht gelesen werden: ${(e as Error).message}`);
    return { patients: [], services: [], vouchers: [], invoices: [], fixedCosts: [], report };
  }

  const patients = parsePatients(ctx, findSheet(wb, "Patienten"), report);
  const services = parseServices(ctx, findSheet(wb, "Leistungen"), report);
  const vouchers = parseVouchers(ctx, findSheet(wb, "Gutscheine"), report, today);
  const { invoices, visits } = parseInvoices(ctx, findSheet(wb, "Rechnungen"), report, services);
  const fixedCosts = parseFixedCosts(ctx, findSheet(wb, "Kalkulation"), report, today);

  // Querverweise prüfen
  const patientIds = new Set(patients.map((p) => p.legacyId).filter((x): x is number => x !== null));
  const voucherIds = new Set(vouchers.map((v) => v.legacyId).filter((x): x is number => x !== null));
  for (const inv of invoices) {
    if (inv.patientLegacyId !== null && !patientIds.has(inv.patientLegacyId)) {
      ctx.warn("Rechnungen", inv.row, `Patienten-ID ${inv.patientLegacyId} nicht im Blatt „Patienten“.`);
    }
    for (const p of inv.payments) {
      if (p.method === "voucher" && p.voucherLegacyId != null && !voucherIds.has(p.voucherLegacyId)) {
        ctx.warn("Rechnungen", inv.row, `GS-ID ${p.voucherLegacyId} nicht im Blatt „Gutscheine“.`);
      }
    }
  }

  report.duplicates = findDuplicates(patients);
  report.skippedEmptyRows = SHEET_NAMES.reduce((a, n) => a + report.counts[n].skippedEmpty, 0);
  return { patients, services, vouchers, invoices, visits, fixedCosts, report };
}


/** Teile der Datei, aus denen Zellwerte kommen (Namen wie bei exceljs) – alles andere wird gar nicht erst gelesen */
const NEEDED_PARTS = /^(_rels\/\.rels|xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/styles\.xml|xl\/worksheets\/sheet\d+\.xml)$/;

/** Blattknoten neben den Zellen: exceljs bläht Spalten, Bereiche usw. zu Millionen Objekten auf (verbundene Zellen: collectMerges) */
const IGNORED_NODES = [
  "sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetProtection", "autoFilter", "conditionalFormatting", "dataValidations", "hyperlinks",
  "printOptions", "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "drawing", "legacyDrawing", "picture", "tableParts", "extLst",
];

/** Excel selbst kennt höchstens 1.048.576 Zeilen */
const MAX_ROW = 1_048_576;
/** Zeilen und XML-Elemente (je gefüllter Zelle etwa 4) in allen Blättern – vor dem Einlesen geprüft */
const MAX_ROWS = 100_000;
const MAX_ELEMENTS = 3_000_000;
/** Zellen in allen Blättern, auch leere mit Formatierung (20.000 Zeilen × 50 Spalten) */
const MAX_CELLS = 1_000_000;
/** Summe der Zeilenbreiten (letzte belegte Spalte je Zeile): exceljs legt je Zeile alle Plätze bis dorthin an */
const MAX_SLOTS = 4_000_000;
/** Text aller Zellen zusammen; mehr geht nur, wenn dieselben langen Texte tausendfach wiederverwendet werden */
const MAX_TEXT = 50_000_000;

/** Verbundbereiche in allen Blättern (20.000 Zeilen mit je 5 Verbünden) */
const MAX_MERGES = 100_000;
/** Aufwand beim Übertragen: jede besuchte Zeile und jede Zelle zählt, über alle Bereiche (auch überlappende) */
const MAX_MERGE_STEPS = 1_000_000;

const TOO_MANY_MERGES = "Zu viele verbundene Zellen. Bitte Verbünde in der Tabelle aufheben.";

class WorkbookTooLargeError extends Error {}

/**
 * Gelesene Blätter prüfen, bevor exceljs daraus Zeilen und Zellen anlegt (unmögliche Zeilennummern, Zellen weit rechts),
 * und die Verbundbereiche abfangen: exceljs legt sonst für jede Zelle des Bereichs ein Objekt an,
 * auch in Zeilen, die es nicht gibt (ein Bereich über alle Spalten und Zeilen = Milliarden).
 */
function collectMerges(wb: ExcelJS.Workbook): Map<number, string[]> {
  const merges = new Map<number, string[]>();
  type Model = { worksheets?: { id: number; mergeCells?: string[]; rows?: { number: number; cells?: { address?: string }[] }[] }[] };
  const model = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(wb), "model")!;
  Object.defineProperty(wb, "model", {
    configurable: true,
    get: () => model.get!.call(wb),
    set: (m: Model) => {
      let slots = 0;
      let count = 0;
      for (const ws of m.worksheets ?? []) {
        for (const row of ws.rows ?? []) {
          if (row.number > MAX_ROW) throw new WorkbookTooLargeError("Zu viele Zeilen.");
          let last = 1;
          for (const c of row.cells ?? []) last = Math.max(last, columnNumber(/^[A-Z]{1,3}/.exec(c.address ?? "")?.[0] ?? ""));
          if ((slots += last) > MAX_SLOTS) throw new WorkbookTooLargeError("Zu viele Spalten. Bitte leere Spalten rechts der Tabelle löschen.");
        }
        if ((count += ws.mergeCells?.length ?? 0) > MAX_MERGES) throw new WorkbookTooLargeError(TOO_MANY_MERGES);
        merges.set(ws.id, ws.mergeCells ?? []);
        ws.mergeCells = undefined;
      }
      model.set!.call(wb, m);
    },
  });
  return merges;
}

const columnNumber = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

/**
 * Verbundene Zellen: Excel speichert den Wert nur links oben. Jede Zeile des Bereichs bekommt ihn, sonst fehlten der
 * zweiten Zeile z. B. Nachname oder Patienten-ID. Nur vorhandene Zeilen und nur bis zur letzten Spalte mit Inhalt.
 */
function fillMerged(wb: ExcelJS.Workbook, merges: Map<number, string[]>) {
  let steps = 0;
  for (const name of SHEET_NAMES) {
    const ws = findSheet(wb, name);
    const ranges = ws ? (merges.get(ws.id) ?? []) : [];
    if (!ws || !ranges.length) continue;
    // auch Zeilen, in denen nur leere Zellen des Verbunds stehen (eachRow ließe sie aus)
    const rows: ExcelJS.Row[] = [];
    let lastCol = 0;
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.findRow(r);
      if (!row) continue;
      rows.push(row);
      row.eachCell((_, col) => {
        if (col > lastCol) lastCol = col;
      });
    }
    for (const ref of ranges) {
      const m = /^([A-Z]{1,3})(\d{1,7}):([A-Z]{1,3})(\d{1,7})$/.exec(ref);
      if (!m) continue;
      const [left, top, right, bottom] = [columnNumber(m[1]), Number(m[2]), Math.min(columnNumber(m[3]), lastCol), Number(m[4])];
      // ganz rechts der belegten Spalten (oder verdreht angegeben): nichts zu übertragen
      if (left > right) continue;
      const value = ws.findRow(top)?.findCell(left)?.value ?? null;
      // erste vorhandene Zeile ab „top“ (binäre Suche: viele Bereiche dürfen nicht jedes Mal von vorn beginnen)
      let i = 0;
      for (let hi = rows.length; i < hi; ) {
        const mid = (i + hi) >> 1;
        if (rows[mid].number < top) i = mid + 1;
        else hi = mid;
      }
      for (; i < rows.length && rows[i].number <= bottom; i++) {
        if ((steps += 1 + right - left) > MAX_MERGE_STEPS) throw new WorkbookTooLargeError(TOO_MANY_MERGES);
        for (let c = left; c <= right; c++) {
          if (rows[i].number === top && c === left) continue;
          rows[i].getCell(c).value = value;
        }
      }
    }
  }
}

/**
 * Datei auf die Teile mit Zellwerten verkleinern, bevor exceljs sie liest. Der Import braucht keine
 * Tabellen, Links, Bilder oder Kommentare; exceljs 4.4 stürzt bei Tabellen mit Autofilter sogar ab („filterButton“).
 * Entpackt wird nur mit dem eigenen, begrenzten Entpacker: exceljs bekommt eine neue Datei aus genau den geprüften
 * Teilen – nichts, was nur ein anderer ZIP-Leser im Original fände. Die Originaldatei bleibt unverändert.
 */
async function keepCellParts(buf: Uint8Array): Promise<Buffer> {
  const { default: JSZip } = await import("jszip");
  const out = new JSZip();
  let elements = 0;
  let rows = 0;
  let cells = 0;
  for (const { path, data } of unzip(buf, { limits: XLSX_LIMITS, hidden: true })) {
    if (!NEEDED_PARTS.test(path)) continue;
    const part = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if ((elements += countOf(part, "<")) > MAX_ELEMENTS || (cells += countOf(part, "<c")) > MAX_CELLS) throw new WorkbookTooLargeError("Zu viele Zellen. Bitte die Datei aufteilen.");
    if ((rows += countOf(part, "<row")) > MAX_ROWS) throw new WorkbookTooLargeError(`Zu viele Zeilen (höchstens ${MAX_ROWS.toLocaleString("de-DE")}). Bitte die Datei aufteilen.`);
    if (path === "xl/styles.xml") assertPlainFormats(part.toString("utf8"));
    out.file(path, part);
  }
  return out.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

function countOf(b: Buffer, needle: string): number {
  let n = 0;
  for (let i = b.indexOf(needle); i >= 0; i = b.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** Zahlenformate prüft exceljs je Zelle mit einem Suchmuster, das bei vielen offenen Klammern sehr lange läuft. */
function assertPlainFormats(xml: string) {
  for (const part of xml.split(/["'<>]/)) {
    if (part.length > 1000 || (part.match(/[[&]/g)?.length ?? 0) > 64) throw new WorkbookTooLargeError("Zahlenformat zu lang.");
  }
}

/** Nach dem Einlesen, vor der Auswertung: tausendfach wiederholte Riesentexte ablehnen */
function assertReasonableSize(wb: ExcelJS.Workbook) {
  let text = 0;
  const add = (n: number) => {
    text += n;
    if (text > MAX_TEXT) throw new WorkbookTooLargeError("Zu viel Text in den Zellen.");
  };
  for (const ws of wb.worksheets) {
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        const v = cell.value;
        if (typeof v === "string") add(v.length);
        else if (v && typeof v === "object" && "richText" in v) for (const r of v.richText) add(1 + (r.text?.length ?? 0));
      }),
    );
  }
}
