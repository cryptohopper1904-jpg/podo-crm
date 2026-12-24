/**
 * lexoffice / Lexware Office – echter Adapter (PLAN 6.1, 14.4).
 *
 * Doku: https://developers.lexware.io/docs/
 * - Basis: https://api.lexware.io/v1 (das alte Gateway api.lexoffice.io war nur bis Dezember 2025 zugesagt; über
 *   config.baseUrl umstellbar)
 * - Auth:  `Authorization: Bearer <API-Key>` (Key pro Mandant, verschlüsselt in integration_connections)
 * - Rate-Limit: ca. 2 Anfragen/s → Limiter mit 500 ms Abstand + Retry bei HTTP 429; Belege werden sonst nie
 *   automatisch wiederholt (nach 5xx kann der Beleg schon angelegt sein)
 *
 * Grundsatz: Das CRM ist führend für Rechnungsnummern, Mischzahlungen und Gutscheine.
 * lexoffice erhält nur Buchungsbelege über die Voucher-API (`POST /vouchers`, taxType "gross"),
 * ohne medizinische Inhalte (Diagnosen, Befunde) – nur Beträge, Steuersätze, Nummer, Datum.
 */
import { IntegrationNotConfiguredError } from "../errors";
import { vatPortion } from "@/lib/invoice-math";
import { RateLimiter, requestJson } from "../http";
import { dateToLexofficeTimestamp } from "../time";
import type {
  AccountingContactInput,
  AccountingPaymentStatus,
  AccountingPort,
  AccountingVoucherInput,
  FetchLike,
} from "../types";

export const LEXOFFICE_DEFAULT_BASE_URL = "https://api.lexware.io/v1";
/** Buchungskategorien laut Doku („List of CategoryIds“, salesinvoice/salescreditnote); je Praxis über config änderbar */
export const LEXOFFICE_CATEGORY = {
  /** Dienstleistungen */
  service: "8f8664a0-fd86-11e1-a21f-0800200c9a66",
  /** Warenverkäufe */
  goods: "8f8664a8-fd86-11e1-a21f-0800200c9a66",
  /** Einnahmen als Kleinunternehmer (§ 19 UStG, nur 0 %) */
  smallBusiness: "f5c7fee8-f184-4e7a-ab04-8f7e7ad6c207",
} as const;
const DOCS = "https://developers.lexware.io/docs/";

/** Ein Limiter pro API-Key (prozessweit), damit parallele Requests das Limit nicht reißen. */
const limiters = new Map<string, RateLimiter>();
function limiterFor(key: string): RateLimiter {
  let l = limiters.get(key);
  if (!l) {
    l = new RateLimiter(500);
    limiters.set(key, l);
  }
  return l;
}

export interface LexofficeOptions {
  apiKey?: string | null;
  baseUrl?: string;
  /** Kategorie für steuerfreie Positionen (0 %) */
  categoryIdTaxFree?: string;
  /** Kategorie für steuerpflichtige Positionen (7/19 %) */
  categoryIdTaxable?: string;
  fetch?: FetchLike;
  limiter?: RateLimiter;
  sleep?: (ms: number) => Promise<void>;
}

type LexContact = {
  id: string;
  version: number;
  roles?: Record<string, unknown>;
  person?: { salutation?: string; firstName?: string; lastName: string };
  [k: string]: unknown;
};

const euro = (cents: number) => Math.round(cents) / 100;

function mapKind(kind: AccountingVoucherInput["kind"]): "salesinvoice" | "salescreditnote" {
  return kind === "credit_note" ? "salescreditnote" : "salesinvoice";
}

function mapPaymentStatus(raw: { openAmount?: number; paymentStatus?: string; voucherStatus?: string }, totalKnown?: number): AccountingPaymentStatus {
  const vs = raw.voucherStatus;
  if (vs === "voided") return "voided";
  if (vs === "paid" || vs === "paidoff" || raw.paymentStatus === "balanced") return "paid";
  if (typeof raw.openAmount === "number" && totalKnown !== undefined && raw.openAmount > 0 && raw.openAmount < totalKnown) {
    return "partially_paid";
  }
  if (vs === "open" || vs === "overdue" || raw.paymentStatus === "openRevenue") return "open";
  return "unknown";
}

export class LexofficeAdapter implements AccountingPort {
  readonly provider = "lexoffice" as const;
  readonly isMock = false;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly limiter: RateLimiter;

  constructor(private readonly opts: LexofficeOptions) {
    if (!opts.apiKey) throw new IntegrationNotConfiguredError("lexoffice", "API-Key fehlt", DOCS);
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? LEXOFFICE_DEFAULT_BASE_URL;
    this.fetchFn = opts.fetch ?? ((u, i) => fetch(u, i));
    this.limiter = opts.limiter ?? limiterFor(this.apiKey);
  }

  private req<T>(method: string, path: string, body?: unknown, rawBody?: BodyInit, retryOn?: readonly number[]): Promise<T> {
    return requestJson<T>({
      provider: "lexoffice",
      fetch: this.fetchFn,
      baseUrl: this.baseUrl,
      method,
      path,
      body,
      rawBody,
      headers: { Authorization: `Bearer ${this.apiKey}` },
      limiter: this.limiter,
      sleep: this.opts.sleep,
      retryOn,
    });
  }

  /** Verbindungstest: GET /profile liefert Firmenname der lexoffice-Organisation. */
  async ping(): Promise<string> {
    const p = await this.req<{ companyName?: string; organizationId?: string }>("GET", "/profile");
    return p?.companyName ?? p?.organizationId ?? "lexoffice";
  }

  /** Baut den Kontakt-Body (Rolle Kunde, Person). */
  static contactBody(input: AccountingContactInput, version = 0): Record<string, unknown> {
    const salutation = input.salutation && ["Herr", "Frau"].includes(input.salutation) ? input.salutation : undefined;
    const body: Record<string, unknown> = {
      version,
      roles: { customer: {} },
      person: { salutation, firstName: input.firstName ?? undefined, lastName: input.lastName },
    };
    if (input.street || input.zip || input.city) {
      body.addresses = {
        billing: [{ street: input.street ?? undefined, zip: input.zip ?? undefined, city: input.city ?? undefined, countryCode: input.countryCode ?? "DE" }],
      };
    }
    if (input.email) body.emailAddresses = { private: [input.email] };
    if (input.phone) body.phoneNumbers = { private: [input.phone] };
    if (input.customerNumber !== undefined && input.customerNumber !== null) body.note = `PodoHero-Patientennr. ${input.customerNumber}`;
    return body;
  }

  async upsertContact(input: AccountingContactInput): Promise<{ externalId: string; version: number }> {
    if (input.externalId) {
      const existing = await this.req<LexContact>("GET", `/contacts/${encodeURIComponent(input.externalId)}`);
      const body = { ...LexofficeAdapter.contactBody(input, existing.version), roles: existing.roles ?? { customer: {} } };
      const res = await this.req<{ id: string; version: number }>("PUT", `/contacts/${encodeURIComponent(input.externalId)}`, body);
      return { externalId: res.id, version: res.version };
    }
    const res = await this.req<{ id: string; version: number }>("POST", "/contacts", LexofficeAdapter.contactBody(input));
    return { externalId: res.id, version: res.version };
  }

  /** Baut den Voucher-Body (Bruttobeträge in Euro, taxType "gross"). */
  voucherBody(input: AccountingVoucherInput): Record<string, unknown> {
    // Positionen nach Steuersatz und Buchungskategorie zusammenfassen – lexoffice braucht keine Einzelleistungen
    const items = new Map<string, { rate: number; categoryId: string; gross: number }>();
    for (const l of input.lines) {
      const categoryId =
        l.categoryId ??
        (l.vatRate === 0 ? this.opts.categoryIdTaxFree : this.opts.categoryIdTaxable) ??
        (input.smallBusiness && l.vatRate === 0 ? LEXOFFICE_CATEGORY.smallBusiness : LEXOFFICE_CATEGORY[l.kind ?? "service"]);
      const key = `${l.vatRate}|${categoryId}`;
      const item = items.get(key) ?? { rate: l.vatRate, categoryId, gross: 0 };
      item.gross += l.grossCents;
      items.set(key, item);
    }
    // USt je Steuersatz auf den ganzen Betrag; die letzte Position des Satzes trägt den Cent-Rest (Summe = totalTaxAmount)
    const list = [...items.values()];
    const voucherItems = list.map((it, i) => {
      const same = list.filter((x) => x.rate === it.rate);
      const last = !list.slice(i + 1).some((x) => x.rate === it.rate);
      const before = same.slice(0, -1).reduce((s, x) => s + vatPortion(x.gross, x.rate), 0);
      const tax = last ? vatPortion(same.reduce((s, x) => s + x.gross, 0), it.rate) - before : vatPortion(it.gross, it.rate);
      return { amount: euro(it.gross), taxAmount: euro(tax), taxRatePercent: it.rate, categoryId: it.categoryId };
    });
    return {
      type: mapKind(input.kind),
      voucherNumber: input.number,
      voucherDate: dateToLexofficeTimestamp(input.date),
      shippingDate: dateToLexofficeTimestamp(input.serviceDate ?? input.date),
      dueDate: dateToLexofficeTimestamp(input.dueDate ?? input.date),
      totalGrossAmount: euro(input.totalGrossCents),
      totalTaxAmount: euro(input.totalTaxCents),
      taxType: "gross",
      useCollectiveContact: !input.contactExternalId,
      contactId: input.contactExternalId ?? undefined,
      remark: input.remark ?? `${input.kind === "receipt" ? "Quittung" : "Rechnung"} ${input.number} (PodoHero)`,
      voucherItems,
    };
  }

  async pushVoucher(input: AccountingVoucherInput): Promise<{ externalId: string }> {
    // nur bei 429 (sicher nicht angenommen) wiederholen – nach 502/503/504 kann der Beleg schon angelegt sein
    const res = await this.req<{ id: string }>("POST", "/vouchers", this.voucherBody(input), undefined, [429]);
    if (input.pdf) {
      const form = new FormData();
      form.append("file", new Blob([input.pdf.data as BlobPart], { type: "application/pdf" }), input.pdf.filename);
      form.append("type", "voucher");
      await this.req("POST", `/vouchers/${encodeURIComponent(res.id)}/files`, undefined, form);
    }
    return { externalId: res.id };
  }

  async getPaymentStatus(externalId: string) {
    const raw = await this.req<{ openAmount?: number; paymentStatus?: string; voucherStatus?: string; paymentItems?: { amount: number }[] }>(
      "GET",
      `/payments/${encodeURIComponent(externalId)}`,
    );
    const paid = (raw.paymentItems ?? []).reduce((a, p) => a + Math.abs(p.amount ?? 0), 0);
    const total = typeof raw.openAmount === "number" ? raw.openAmount + paid : undefined;
    return {
      status: mapPaymentStatus(raw, total),
      openCents: Math.round((raw.openAmount ?? 0) * 100),
      raw,
    };
  }
}

/**
 * lexoffice-Event-Subscriptions (Webhooks) → normalisiertes Ereignis.
 * Payload: { organizationId, eventType: "voucher.changed" | "payment.changed" | …, resourceId, eventDate }.
 * Signatur: Header `X-Lxo-Signature` (RSA-SHA512, öffentlicher Schlüssel von lexoffice) – TODO prüfen,
 * siehe https://developers.lexware.io/docs/#event-subscriptions-endpoint-signature
 * Bis dahin: Payload nie vertrauen, sondern Status per API nachladen (needsFetch).
 */
export function handleLexofficeWebhook(payload: unknown) {
  const p = (payload ?? {}) as { eventType?: string; resourceId?: string; eventDate?: string };
  return {
    provider: "lexoffice" as const,
    externalId: `${p.eventType ?? "unknown"}:${p.resourceId ?? "?"}:${p.eventDate ?? ""}`,
    type: p.eventType ?? "unknown",
    objectId: p.resourceId ?? null,
    status: null,
    needsFetch: true,
    raw: payload,
  };
}
