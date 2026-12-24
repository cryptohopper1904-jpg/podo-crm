/**
 * Kasse (Kassenbuch, Tagesabschluss/Z-Bon) – reine Funktionen ohne Server-Importe.
 *
 * Ein Kassenabschluss (Z-Bon) umfasst alle bis zum Stichzeitpunkt noch nicht abgeschlossenen Zahlungen und
 * Einlagen/Entnahmen. Daraus entstehen die „Bons“ (DSFinV-K: Einzelaufzeichnungen) – dieselbe Funktion wird beim
 * Abschluss (Summen, Belegnummern) und beim DSFinV-K-Export verwendet, damit beide garantiert übereinstimmen.
 */
import { createHash } from "node:crypto";
import { allocateByVat } from "@/integrations/tse/types";
import { berlinDateIso } from "@/lib/format";
import { addDaysIso, vatPortion } from "@/lib/invoice-math";
import { canonical } from "@/lib/records";
import { countedTotal, isRegisterMethod, type KasseMethod, MOVEMENT_LABEL, type MovementKind, PRAXISKASSE_BON_RE } from "./labels";

export * from "./labels";
export * from "./chain";

// ───────────────────────── Eingangsdaten ─────────────────────────
// KasseMethod, REGISTER_METHODS, isRegisterMethod: in ./labels (auch im Browser nutzbar), oben re-exportiert

export type KassePerson = { id: string; name: string } | null;

export type KassePayment = {
  id: string;
  method: KasseMethod;
  amountCents: number;
  paidAt: Date;
  invoiceNumber: string | null;
  /** Beträge der Rechnung je Steuersatz (für die anteilige Aufteilung) */
  vatGroups: { rate: number; grossCents: number }[];
  /** beim Buchen festgeschriebene Aufteilung (payments.vat_parts); fehlt bei Bestand → anteilig aus vatGroups */
  vatParts?: { rate: number; grossCents: number; vatCents: number }[] | null;
  /** Zahlung mit Gutschein (Einlösung); `sold` = Verkauf in PodoHero gebucht (Einzweck: USt schon beim Verkauf) */
  voucher: { code: string; purpose: string; sold?: boolean } | null;
  /** die Rechnung ist ein Gutscheinverkauf */
  soldVoucher: { code: string; purpose: string } | null;
  /** Zahlung auf eine Anzahlungs-Quittung (bzw. deren Storno): DSFinV-K „AnzahlungEinstellung“ statt „Umsatz“ */
  deposit?: boolean;
  externalRef: string | null;
  /** TSE-Signatur des Vorgangs (fiscal_transactions; Altbestand: Kurzreferenz aus external_ref bei Bar) */
  tse: BonTse | null;
  createdBy: KassePerson;
};

export type KasseMovement = {
  id: string;
  kind: MovementKind;
  amountCents: number;
  reason: string;
  occurredAt: Date;
  createdBy: KassePerson;
};

// ───────────────────────── Bons (Einzelaufzeichnung) ─────────────────────────
/** DSFinV-K-Geschäftsvorfalltypen (Auszug) */
export type GvTyp =
  | "Umsatz"
  | "MehrzweckgutscheinKauf"
  | "MehrzweckgutscheinEinloesung"
  | "EinzweckgutscheinKauf"
  | "EinzweckgutscheinEinloesung"
  | "AnzahlungEinstellung"
  | "Anfangsbestand"
  | "Privateinlage"
  | "Privatentnahme"
  | "Geldtransit"
  | "Einzahlung"
  | "Auszahlung"
  | "DifferenzSollIst";

const MOVEMENT_GV: Record<MovementKind, GvTyp> = {
  private_deposit: "Privateinlage",
  private_withdrawal: "Privatentnahme",
  transit_in: "Geldtransit",
  transit_out: "Geldtransit",
  payout: "Auszahlung",
  payin: "Einzahlung",
};

/**
 * DSFinV-K USt-Schlüssel: 1 = 19 %, 2 = 7 %, 5 = nicht steuerbar, 6 = umsatzsteuerfrei.
 * 0 % bei uns = steuerfrei nach § 4 Nr. 14 UStG bzw. Kleinunternehmer (§ 19 UStG).
 * // TODO DSFinV-K prüfen: Schlüssel für Kleinunternehmer (§ 19 UStG) – 6 oder 7 („nicht ermittelbar“)?
 */
export function ustKey(rate: number, opts: { nonTaxable?: boolean } = {}): number {
  if (opts.nonTaxable) return 5;
  if (rate === 19) return 1;
  if (rate === 7) return 2;
  return 6;
}
export const UST_KEY_RATE: Record<number, number> = { 1: 19, 2: 7, 5: 0, 6: 0 };
export const UST_KEY_LABEL: Record<number, string> = {
  1: "Regelsteuersatz",
  2: "Ermäßigter Steuersatz",
  5: "Nicht steuerbar",
  6: "Umsatzsteuerfrei",
};

export type BonLine = {
  pos: number;
  text: string;
  gvTyp: GvTyp;
  ustKey: number;
  rate: number;
  grossCents: number;
  netCents: number;
  vatCents: number;
  voucherCode: string | null;
};

export type BonPayment = { typ: "Bar" | "Unbar"; name: string; amountCents: number };

export type BonTse = {
  serial: string;
  number: number;
  signatureCounter: number;
  isTest: boolean;
  /** vollständige Signaturdaten (ab Migration 0016; Altbestand nur Kurzreferenz) */
  signature?: string | null;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  processType?: string | null;
};

export type Bon = {
  bonId: string;
  bonNr: number;
  kind: "payment" | "movement" | "opening" | "difference";
  start: Date;
  end: Date;
  operator: KassePerson;
  lines: BonLine[];
  payments: BonPayment[];
  totalCents: number;
  invoiceNumber: string | null;
  tse: BonTse | null;
  note: string | null;
};

const line = (pos: number, text: string, gvTyp: GvTyp, key: number, grossCents: number, voucherCode: string | null = null, fixedVatCents?: number): BonLine => {
  const rate = UST_KEY_RATE[key] ?? 0;
  const vatCents = rate ? (fixedVatCents ?? vatPortion(grossCents, rate)) : 0;
  return { pos, text, gvTyp, ustKey: key, rate, grossCents, netCents: grossCents - vatCents, vatCents, voucherCode };
};

/** Referenz „tse:[test:]SERIAL:NUMMER:ZÄHLER“ aus payments.external_ref (siehe fiscalRef) */
export function parseTseRef(ref: string | null): BonTse | null {
  if (!ref?.startsWith("tse:")) return null;
  const parts = ref.split(":");
  const isTest = parts[1] === "test";
  const rest = isTest ? parts.slice(2) : parts.slice(1);
  if (rest.length < 3) return null;
  const signatureCounter = Number(rest.pop());
  const number = Number(rest.pop());
  if (!Number.isInteger(number) || !Number.isInteger(signatureCounter)) return null;
  return { serial: rest.join(":"), number, signatureCounter, isTest };
}

function paymentLines(p: KassePayment): BonLine[] {
  const ref = p.invoiceNumber ? ` ${p.invoiceNumber}` : "";
  const parts: { vatRate: number; grossCents: number; vatCents?: number }[] = p.vatParts?.length
    ? p.vatParts.map((a) => ({ vatRate: a.rate, grossCents: a.grossCents, vatCents: a.vatCents }))
    : allocateByVat(p.amountCents, p.vatGroups).filter((a) => a.grossCents !== 0);
  const split = parts.length ? parts : [{ vatRate: 0, grossCents: p.amountCents }];
  const out: BonLine[] = [];
  if (p.soldVoucher) {
    // Gutscheinverkauf: Mehrzweck = nicht steuerbar (USt erst bei Einlösung), Einzweck = USt beim Verkauf
    // TODO DSFinV-K prüfen: Einzweckgutschein-Verkauf mit dem Steuersatz der Rechnung
    if (p.soldVoucher.purpose === "single") {
      for (const a of split) out.push(line(out.length + 1, `Einzweckgutschein ${p.soldVoucher.code}`, "EinzweckgutscheinKauf", ustKey(a.vatRate), a.grossCents, p.soldVoucher.code, a.vatCents));
    } else {
      out.push(line(1, `Mehrzweckgutschein ${p.soldVoucher.code}`, "MehrzweckgutscheinKauf", 5, p.amountCents, p.soldVoucher.code));
    }
    return out;
  }
  if (p.deposit) {
    // Anzahlung: Umsatzsteuer entsteht mit Zahlungseingang (§ 13 Abs. 1 Nr. 1 a S. 4 UStG); die spätere Sammelrechnung
    // rechnet sie an und ist kein weiterer Kassenvorgang.
    // TODO DSFinV-K prüfen: „AnzahlungAufloesung“, falls die Schlussrechnung an der Kasse bezahlt wird
    for (const a of split) out.push(line(out.length + 1, `Anzahlung${ref} (${a.vatRate} % USt)`, "AnzahlungEinstellung", ustKey(a.vatRate), a.grossCents, null, a.vatCents));
    return out;
  }
  for (const a of split) out.push(line(out.length + 1, `Zahlung zu Rechnung${ref} (${a.vatRate} % USt)`, "Umsatz", ustKey(a.vatRate), a.grossCents, null, a.vatCents));
  if (p.method === "voucher" && p.voucher) {
    // Einlösung = negative Position, gleicht den Umsatz aus (kein Zahlungsmittel)
    // Einzweck mit gebuchtem Verkauf: gespiegelter Steuersatz – die USt entstand beim Verkauf und zählt hier nicht noch
    // einmal. Mehrzweck: Schlüssel 5, die USt entsteht jetzt. Einzweck ohne gebuchten Verkauf (verschenkt/Altbestand):
    // ebenfalls Schlüssel 5, die USt entsteht mit der Leistung (Bestand ohne festgeschriebene Aufteilung: wie bisher).
    // TODO DSFinV-K prüfen: Zuordnung mit Steuerberatung abstimmen
    if (p.voucher.purpose === "single" && !p.voucher.sold && p.vatParts?.length) {
      out.push(line(out.length + 1, `Einlösung Gutschein ${p.voucher.code}`, "EinzweckgutscheinEinloesung", 5, -p.amountCents, p.voucher.code));
    } else if (p.voucher.purpose === "single") {
      for (const a of split) out.push(line(out.length + 1, `Einlösung Gutschein ${p.voucher.code}`, "EinzweckgutscheinEinloesung", ustKey(a.vatRate), -a.grossCents, p.voucher.code, a.vatCents === undefined ? undefined : -a.vatCents));
    } else {
      out.push(line(out.length + 1, `Einlösung Gutschein ${p.voucher.code}`, "MehrzweckgutscheinEinloesung", 5, -p.amountCents, p.voucher.code));
    }
  }
  return out;
}

function paymentMeans(p: KassePayment): BonPayment[] {
  if (p.method === "cash") return [{ typ: "Bar", name: "Bar", amountCents: p.amountCents }];
  // TODO DSFinV-K prüfen: genauer Typ (ECKarte/Kreditkarte/ElZahlungsdienstleister) ist bei SumUp nicht bekannt
  if (p.method === "card") return [{ typ: "Unbar", name: "Karte (SumUp)", amountCents: p.amountCents }];
  return [];
}

const byTime = <T extends { at: Date; id: string }>(a: T, b: T) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id);

/**
 * Bons eines Abschlusses in fester Reihenfolge: [Anfangsbestand], Zahlungen/Bewegungen nach Zeit, [Differenz].
 * Nur kassenrelevante Zahlarten (Bar, Karte, Gutschein); Überweisung/Zahlungslink sind keine Kassenvorgänge.
 */
export function buildBons(input: {
  zNumber: number;
  firstBonNr: number;
  closedAt: Date;
  /** Anfangsbestand als eigener Vorgang (nur beim ersten Abschluss) */
  openingCents: number;
  openingIsNew: boolean;
  differenceCents: number;
  differenceReason?: string | null;
  payments: KassePayment[];
  movements: KasseMovement[];
  operator?: KassePerson;
}): Bon[] {
  const items = [
    ...input.payments.filter((p) => isRegisterMethod(p.method)).map((p) => ({ at: p.paidAt, id: p.id, p })),
    ...input.movements.map((m) => ({ at: m.occurredAt, id: m.id, m })),
  ].sort(byTime);
  const bons: Omit<Bon, "bonNr">[] = [];
  const first = items[0]?.at ?? input.closedAt;
  if (input.openingIsNew && input.openingCents !== 0) {
    bons.push({
      bonId: `Z${input.zNumber}-AB`,
      kind: "opening",
      start: first,
      end: first,
      operator: input.operator ?? null,
      lines: [line(1, "Anfangsbestand", "Anfangsbestand", 5, input.openingCents)],
      payments: [{ typ: "Bar", name: "Bar", amountCents: input.openingCents }],
      totalCents: input.openingCents,
      invoiceNumber: null,
      tse: null,
      note: null,
    });
  }
  for (const it of items) {
    if ("p" in it && it.p) {
      const p = it.p;
      const lines = paymentLines(p);
      bons.push({
        bonId: p.id,
        kind: "payment",
        start: p.paidAt,
        end: p.paidAt,
        operator: p.createdBy,
        lines,
        payments: paymentMeans(p),
        totalCents: lines.reduce((s, l) => s + l.grossCents, 0),
        invoiceNumber: p.invoiceNumber,
        tse: p.tse,
        note: null,
      });
    } else if ("m" in it && it.m) {
      const m = it.m;
      bons.push({
        bonId: m.id,
        kind: "movement",
        start: m.occurredAt,
        end: m.occurredAt,
        operator: m.createdBy,
        lines: [line(1, MOVEMENT_LABEL[m.kind], MOVEMENT_GV[m.kind], 5, m.amountCents)],
        payments: [{ typ: "Bar", name: "Bar", amountCents: m.amountCents }],
        totalCents: m.amountCents,
        invoiceNumber: null,
        tse: null,
        note: m.reason,
      });
    }
  }
  if (input.differenceCents !== 0) {
    bons.push({
      bonId: `Z${input.zNumber}-DIFF`,
      kind: "difference",
      start: input.closedAt,
      end: input.closedAt,
      operator: input.operator ?? null,
      lines: [line(1, "Kassendifferenz (Soll/Ist)", "DifferenzSollIst", 5, input.differenceCents)],
      payments: [{ typ: "Bar", name: "Bar", amountCents: input.differenceCents }],
      totalCents: input.differenceCents,
      invoiceNumber: null,
      tse: null,
      note: input.differenceReason ?? null,
    });
  }
  return bons.map((b, i) => ({ ...b, bonNr: input.firstBonNr + i }));
}

// ───────────────────────── Abschluss-Berechnung ─────────────────────────
export type ClosingComputation = {
  cashPaymentsCents: number;
  movementsCents: number;
  expectedCashCents: number;
  countedCashCents: number;
  differenceCents: number;
  totals: {
    byMethod: Record<string, number>;
    byVat: { rate: number; grossCents: number; netCents: number; vatCents: number }[];
    movements: Record<string, number>;
    businessCases: { gvTyp: string; ustKey: number; grossCents: number; netCents: number; vatCents: number }[];
  };
  bons: Bon[];
  lastBonNr: number;
  itemsDigest: string;
};

export function computeClosing(input: {
  zNumber: number;
  firstBonNr: number;
  closedAt: Date;
  openingCents: number;
  openingIsNew: boolean;
  denominations: Record<string, number>;
  differenceReason?: string | null;
  payments: KassePayment[];
  movements: KasseMovement[];
  operator?: KassePerson;
}): ClosingComputation {
  const byMethod: Record<string, number> = {};
  for (const p of input.payments) byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amountCents;
  const movements: Record<string, number> = {};
  for (const m of input.movements) movements[m.kind] = (movements[m.kind] ?? 0) + m.amountCents;
  const cashPaymentsCents = byMethod.cash ?? 0;
  const movementsCents = input.movements.reduce((s, m) => s + m.amountCents, 0);
  const expectedCashCents = input.openingCents + cashPaymentsCents + movementsCents;
  const countedCashCents = countedTotal(input.denominations);
  const differenceCents = countedCashCents - expectedCashCents;
  const bons = buildBons({ ...input, differenceCents });

  const bc = new Map<string, { gvTyp: string; ustKey: number; grossCents: number; netCents: number; vatCents: number }>();
  // Steuersummen: Verkauf eines Einzweckgutscheins zählt, seine Einlösung nicht noch einmal
  const redeemedSold = new Set(input.payments.filter((p) => p.voucher?.sold && p.voucher.purpose === "single").map((p) => p.id));
  const vat = new Map<number, { rate: number; grossCents: number; netCents: number; vatCents: number }>();
  for (const b of bons)
    for (const l of b.lines) {
      const k = `${l.gvTyp}|${l.ustKey}`;
      const e = bc.get(k) ?? { gvTyp: l.gvTyp, ustKey: l.ustKey, grossCents: 0, netCents: 0, vatCents: 0 };
      e.grossCents += l.grossCents;
      e.netCents += l.netCents;
      e.vatCents += l.vatCents;
      bc.set(k, e);
      if ((l.gvTyp === "Umsatz" && !redeemedSold.has(b.bonId)) || l.gvTyp === "AnzahlungEinstellung" || l.gvTyp === "EinzweckgutscheinKauf") {
        const v = vat.get(l.rate) ?? { rate: l.rate, grossCents: 0, netCents: 0, vatCents: 0 };
        v.grossCents += l.grossCents;
        v.netCents += l.netCents;
        v.vatCents += l.vatCents;
        vat.set(l.rate, v);
      }
    }
  return {
    cashPaymentsCents,
    movementsCents,
    expectedCashCents,
    countedCashCents,
    differenceCents,
    totals: {
      byMethod,
      byVat: [...vat.values()].sort((a, b) => b.rate - a.rate),
      movements,
      businessCases: [...bc.values()].sort((a, b) => a.gvTyp.localeCompare(b.gvTyp) || a.ustKey - b.ustKey),
    },
    bons,
    lastBonNr: input.firstBonNr + bons.length - 1,
    itemsDigest: itemsDigest(input.payments, input.movements),
  };
}

/** SHA-256 über die Zahlungen/Bewegungen eines Abschlusses (Mitgliedschaft und Beträge manipulationssicher). */
export function itemsDigest(payments: Pick<KassePayment, "id" | "method" | "amountCents" | "paidAt">[], movements: Pick<KasseMovement, "id" | "kind" | "amountCents" | "occurredAt">[]): string {
  const list = [
    ...payments.map((p) => ({ t: "p", id: p.id, k: p.method, a: p.amountCents, at: p.paidAt.toISOString() })),
    ...movements.map((m) => ({ t: "m", id: m.id, k: m.kind, a: m.amountCents, at: m.occurredAt.toISOString() })),
  ].sort((a, b) => a.id.localeCompare(b.id));
  return createHash("sha256").update(canonical(list)).digest("hex");
}

// ───────────────────────── Snapshot & Hash-Kette ─────────────────────────
/** Bons für jsonb (Datum → ISO-Text). */
export const serializeBons = (bons: Bon[]): unknown[] => JSON.parse(JSON.stringify(bons)) as unknown[];

/** Bons aus dem gespeicherten Snapshot (ISO-Text → Datum). */
export function reviveBons(raw: unknown[]): Bon[] {
  const d = (v: unknown) => (typeof v === "string" ? new Date(v) : null);
  return (raw as (Omit<Bon, "start" | "end"> & { start: string; end: string; tse: (Omit<BonTse, "startedAt" | "finishedAt"> & { startedAt?: string; finishedAt?: string }) | null })[]).map((b) => ({
    ...b,
    start: new Date(b.start),
    end: new Date(b.end),
    tse: b.tse ? { ...b.tse, startedAt: d(b.tse.startedAt), finishedAt: d(b.tse.finishedAt) } : null,
  }));
}


/**
 * Praxis-Einstellung „Eigene Praxiskasse verwenden“: Die Praxis erfasst Kassenvorgänge (Bar/Karte/Gutschein) in ihrem
 * bestehenden, zertifizierten Kassensystem. PodoHero vermerkt diese Zahlungen dann nur an der Rechnung – ohne eigene
 * TSE-Signatur, ohne Zahlungsbeleg und ohne Tagesabschluss/DSFinV-K/Kassenbuch (das liefert die Praxiskasse).
 * Die Einstellung entscheidet NUR beim Buchen; danach zählt die Kennzeichnung der Zahlung (payments.register).
 */
export const usesExternalRegister = (settings: unknown): boolean =>
  !!settings && typeof settings === "object" && (settings as Record<string, unknown>).externalCashRegister === true;

/** Kassensystem einer Zahlung (payments.register, Migration 0063) */
export type PaymentRegister = "podohero" | "external";

/** Präfix der Bon-Nr. der Praxiskasse in payments.external_ref – vergibt nur der Server */
export const PRAXISKASSE_REF_PREFIX = "praxiskasse:";

/** Bon-Nr. aus payments.external_ref („praxiskasse:<Nr>“), sonst null */
export function praxiskasseBonNr(externalRef: string | null | undefined): string | null {
  if (!externalRef?.startsWith(PRAXISKASSE_REF_PREFIX)) return null;
  const nr = externalRef.slice(PRAXISKASSE_REF_PREFIX.length);
  return PRAXISKASSE_BON_RE.test(nr) ? nr : null;
}

/** Vermerk auf Belegen und in der Rechnungsansicht für Zahlungen der eigenen Praxiskasse (register = external) */
export function externalRegisterNote(externalRef: string | null | undefined): string {
  // über die PodoHero-SumUp-Anbindung eingegangen: in der Praxiskasse noch zu erfassen (Buchhaltung 7)
  if (externalRef?.toLowerCase().startsWith("sumup:")) return "Über SumUp eingegangen – in der Praxiskasse zu erfassen.";
  const nr = praxiskasseBonNr(externalRef);
  return `Zahlung in der Praxiskasse erfasst${nr ? ` (Bon-Nr. ${nr})` : ""}. Den Kassenbeleg gibt die Praxiskasse aus.`;
}

/**
 * Buchungstage (Europe/Berlin) mit offenen Kassenvorgängen, ältester zuerst. Vorgänge nach dem Abschluss desselben Tages
 * gehören in den nächsten Abschluss, frühestens zum Folgetag. Tage nach `today` entfallen (heute schon abgeschlossen).
 */
export function openBusinessDays(at: Date[], lastBusinessDate: string | null, today: string): string[] {
  const min = lastBusinessDate ? addDaysIso(lastBusinessDate, 1) : null;
  const days = at.map((d) => {
    const day = berlinDateIso(new Date(d));
    return min && day < min ? min : day;
  });
  return [...new Set(days)].filter((d) => d <= today).sort();
}
