/**
 * Echter Stripe-Adapter (REST, https://api.stripe.com/v1, form-encoded, Bearer STRIPE_SECRET_KEY).
 * Tarif-Preise als Price-IDs aus der Umgebung: STRIPE_PRICE_STARTER / _PRAXIS / _PLUS und STRIPE_PRICE_SEAT
 * (zusätzliche Plätze über die im Tarif enthaltenen hinaus, Menge = Anzahl Zusatzplätze).
 * Alle Preise sind netto; die Umsatzsteuer kommt über STRIPE_TAX_RATE_ID oder STRIPE_AUTOMATIC_TAX dazu. Ohne beides wird
 * kein Bezahlvorgang gestartet – sonst zahlte die Praxis nur den Nettobetrag.
 */
import { createHash, randomUUID } from "node:crypto";
import { PLANS, VAT_RATE_PERCENT } from "@/lib/plans";
import { STRIPE_LIVE_STATUSES } from "@/lib/subscription-cancel";
import { parseVerifiedEvent } from "./signature";
import {
  BillingHttpError,
  BillingNotConfiguredError,
  CANCEL_REASON_METADATA_KEY,
  type BillingPort,
  type CheckoutInput,
  type FetchLike,
  type OpenBillingItems,
  type StripeEvent,
  type SubscriptionInfo,
} from "./types";

export type PriceIds = { starter?: string; praxis?: string; plus?: string; seat?: string };

export function priceIdsFromEnv(env: Record<string, string | undefined> = process.env): PriceIds {
  return { starter: env.STRIPE_PRICE_STARTER, praxis: env.STRIPE_PRICE_PRAXIS, plus: env.STRIPE_PRICE_PLUS, seat: env.STRIPE_PRICE_SEAT };
}

/** USt im Abo: Stripe Tax (automatisch) oder fester Steuersatz (Tax Rate, 19 %, zzgl. zum Preis) */
export type TaxConfig = { automatic: true } | { automatic: false; rateId: string };

export function taxFromEnv(env: Record<string, string | undefined> = process.env): TaxConfig | null {
  if (env.STRIPE_AUTOMATIC_TAX?.trim().toLowerCase() === "true") return { automatic: true };
  const rateId = env.STRIPE_TAX_RATE_ID?.trim() ?? "";
  return /^txr_[A-Za-z0-9]+$/.test(rateId) ? { automatic: false, rateId } : null;
}

const requireTax = (tax: TaxConfig | null | undefined): TaxConfig => {
  if (!tax) throw new BillingNotConfiguredError("Umsatzsteuer fehlt (STRIPE_TAX_RATE_ID oder STRIPE_AUTOMATIC_TAX).");
  return tax;
};

/** Steuerangaben am Abo – gelten für alle Positionen, also auch für spätere Platz- und Tarifänderungen */
const subscriptionTax = (tax: TaxConfig) => (tax.automatic ? { automatic_tax: { enabled: true } } : { default_tax_rates: [tax.rateId] });

/** Verschachtelte Parameter im Stripe-Format: a[b][0][c]=… */
export function formEncode(params: Record<string, unknown>): string {
  const out = new URLSearchParams();
  const walk = (prefix: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) v.forEach((x, i) => walk(`${prefix}[${i}]`, x));
    else if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(prefix ? `${prefix}[${k}]` : k, x);
    else out.append(prefix, String(v));
  };
  walk("", params);
  return out.toString();
}

export function checkoutParams(input: CheckoutInput, prices: PriceIds, taxConfig: TaxConfig | null): Record<string, unknown> {
  const base = prices[input.plan];
  if (!base) throw new BillingNotConfiguredError(`Price-ID für Tarif „${input.plan}“ fehlt (STRIPE_PRICE_${input.plan.toUpperCase()}).`);
  const extra = Math.max(0, input.seats - PLANS[input.plan].includedSeats);
  if (extra > 0 && !prices.seat) throw new BillingNotConfiguredError("Price-ID für Zusatzplätze fehlt (STRIPE_PRICE_SEAT).");
  const tax = requireTax(taxConfig);
  const metadata = { organizationId: input.organizationId, plan: input.plan, seats: String(input.seats) };
  return {
    mode: "subscription",
    client_reference_id: input.organizationId,
    // bestehender Kunde: Name und Anschrift aus dem Bezahlvorgang übernehmen (Pflicht für USt-IdNr.-Abfrage und Stripe Tax)
    ...(input.customerId ? { customer: input.customerId, customer_update: { name: "auto", address: "auto" } } : input.email ? { customer_email: input.email } : {}),
    line_items: [{ price: base, quantity: 1 }, ...(extra > 0 ? [{ price: prices.seat, quantity: extra }] : [])],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    locale: "de",
    billing_address_collection: "required",
    tax_id_collection: { enabled: true },
    allow_promotion_codes: true,
    metadata,
    ...(tax.automatic ? subscriptionTax(tax) : {}),
    subscription_data: { metadata, ...(tax.automatic ? {} : subscriptionTax(tax)) },
  };
}

const unixDate = (v: unknown): Date | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? new Date(v * 1000) : undefined);

/** Stripe-Abo-Objekt → SubscriptionInfo (Periodenfelder: ältere API am Abo, neuere je Position) */
export function subscriptionInfo(raw: Record<string, unknown>): SubscriptionInfo {
  const items = Array.isArray((raw.items as { data?: unknown } | undefined)?.data) ? ((raw.items as { data: Record<string, unknown>[] }).data) : [];
  const pick = (key: "current_period_start" | "current_period_end", agg: (a: number[]) => number) => {
    const top = unixDate(raw[key]);
    if (top) return top;
    const vals = items.map((i) => unixDate(i?.[key])).filter((d): d is Date => !!d).map((d) => d.getTime());
    return vals.length ? new Date(agg(vals)) : undefined;
  };
  const meta = raw.metadata && typeof raw.metadata === "object" ? (raw.metadata as Record<string, unknown>) : {};
  const reason = meta[CANCEL_REASON_METADATA_KEY];
  const customer = typeof raw.customer === "string" ? raw.customer : typeof (raw.customer as { id?: unknown } | null)?.id === "string" ? (raw.customer as { id: string }).id : null;
  // Intervall des Grundpreises (erste Position; ältere API zusätzlich raw.plan)
  const first = items[0] as { price?: { recurring?: { interval?: unknown; interval_count?: unknown } }; plan?: { interval?: unknown; interval_count?: unknown } } | undefined;
  const rec = first?.price?.recurring ?? first?.plan ?? (raw.plan as { interval?: unknown; interval_count?: unknown } | undefined);
  return {
    id: String(raw.id ?? ""),
    status: String(raw.status ?? ""),
    cancelAtPeriodEnd: raw.cancel_at_period_end === true || (typeof raw.cancel_at === "number" && raw.cancel_at > 0),
    cancelReason: typeof reason === "string" && reason ? reason : null,
    customerId: customer,
    currentPeriodStart: pick("current_period_start", (a) => Math.min(...a)),
    currentPeriodEnd: pick("current_period_end", (a) => Math.max(...a)),
    canceledAt: typeof raw.canceled_at === "number" && raw.canceled_at > 0 ? raw.canceled_at : null,
    interval: typeof rec?.interval === "string" ? rec.interval : null,
    intervalCount: typeof rec?.interval_count === "number" ? rec.interval_count : null,
  };
}

/** Wird auf diesem Abo Umsatzsteuer berechnet (Stripe Tax, Satz am Abo oder an jeder Position)? */
function hasTax(raw: Record<string, unknown>): boolean {
  if ((raw.automatic_tax as { enabled?: unknown } | null)?.enabled === true) return true;
  const some = (v: unknown) => Array.isArray(v) && v.length > 0;
  if (some(raw.default_tax_rates)) return true;
  const items = ((raw.items as { data?: unknown } | undefined)?.data ?? []) as Record<string, unknown>[];
  return items.length > 0 && items.every((i) => some(i.tax_rates));
}

const subscriptionPrices = (raw: Record<string, unknown>): string[] =>
  (((raw.items as { data?: unknown } | undefined)?.data ?? []) as { price?: { id?: unknown } }[]).map((i) => i.price?.id).filter((id): id is string => typeof id === "string");

/** Höchstzahl Seiten (à 100) beim Lesen offener Posten – genug für jeden realistischen Kunden, begrenzt die Laufzeit */
const LIST_MAX_PAGES = 10;

const cents = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);

/** Stripe-IDs landen im URL-Pfad: nur das erwartete Format zulassen */
function stripeId(id: string, prefix: "sub_" | "cus_" | "cs_" | "price_"): string {
  if (!new RegExp(`^${prefix}[A-Za-z0-9_]{1,250}$`).test(id)) throw new BillingHttpError(400, "Ungültige ID", prefix);
  return id;
}

export class StripeAdapter implements BillingPort {
  readonly isMock = false;
  private readonly fetch: FetchLike;
  private readonly baseUrl: string;

  constructor(
    private readonly opts: { secretKey?: string; webhookSecret?: string; prices?: PriceIds; tax?: TaxConfig | null; fetch?: FetchLike; baseUrl?: string },
  ) {
    if (!opts.secretKey) throw new BillingNotConfiguredError("STRIPE_SECRET_KEY fehlt.");
    this.fetch = opts.fetch ?? ((u, i) => fetch(u, i));
    this.baseUrl = (opts.baseUrl ?? "https://api.stripe.com/v1").replace(/\/$/, "");
  }

  private async post<T>(path: string, params: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
    return this.request<T>("POST", path, params, idempotencyKey);
  }

  /** GET/DELETE: Parameter als Query-String (wie die offiziellen Stripe-Bibliotheken), POST: form-encoded Body */
  private async request<T>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<T> {
    const encoded = formEncode(params);
    const url = this.baseUrl + path + (method !== "POST" && encoded ? `?${encoded}` : "");
    const res = await this.fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.opts.secretKey}`,
        Accept: "application/json",
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(method === "POST" ? { body: encoded } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new BillingHttpError(res.status, text, path);
    return JSON.parse(text) as T;
  }

  /** Steuereinstellung bei Stripe prüfen: Ein falscher Satz oder eine fehlende Registrierung kassierte still zu wenig. */
  private async checkedTax(priceIds: string[]): Promise<TaxConfig> {
    const tax = requireTax(this.opts.tax === undefined ? taxFromEnv() : this.opts.tax);
    if (tax.automatic) {
      const r = await this.request<{ data?: { country?: unknown }[] }>("GET", "/tax/registrations", { status: "active", limit: 100 });
      if (!r.data?.some((x) => x.country === "DE")) throw new BillingNotConfiguredError("Stripe Tax hat keine aktive Registrierung für Deutschland – es würde keine Umsatzsteuer berechnet.");
      // Stripe Tax richtet sich nach dem Preis: „inklusive“ zöge die USt vom Nettopreis ab. Ohne Angabe am Preis gilt die
      // Voreinstellung des Kontos; „nach Währung“ heißt bei Euro inklusive.
      let fallback: unknown;
      for (const id of new Set(priceIds)) {
        const price = await this.request<{ tax_behavior?: unknown }>("GET", `/prices/${stripeId(id, "price_")}`);
        const own = price.tax_behavior === "exclusive" || price.tax_behavior === "inclusive";
        if (!own && fallback === undefined) fallback = (await this.request<{ defaults?: { tax_behavior?: unknown } }>("GET", "/tax/settings")).defaults?.tax_behavior ?? null;
        if ((own ? price.tax_behavior : fallback) !== "exclusive") {
          throw new BillingNotConfiguredError(`Der Preis ${id} ist bei Stripe nicht als „zzgl. Steuer“ (exklusiv) eingestellt – die Umsatzsteuer würde vom Nettopreis abgezogen.`);
        }
      }
      return tax;
    }
    const rate = await this.request<{ active?: unknown; inclusive?: unknown; percentage?: unknown }>("GET", `/tax_rates/${tax.rateId}`);
    if (rate.active !== true || rate.inclusive !== false || rate.percentage !== VAT_RATE_PERCENT) {
      throw new BillingNotConfiguredError(`STRIPE_TAX_RATE_ID muss ein aktiver Steuersatz mit ${VAT_RATE_PERCENT} % sein, der zum Preis hinzukommt (exklusiv).`);
    }
    return tax;
  }

  async createCustomer(input: { organizationId: string; email: string | null }) {
    // fester Schlüssel: doppelte Aufrufe (Doppelklick, Wiederholung) legen keinen zweiten Kunden an
    const c = await this.post<{ id: string }>("/customers", { ...(input.email ? { email: input.email } : {}), metadata: { organizationId: input.organizationId } }, `podo-customer-${input.organizationId}-${createHash("sha256").update(input.email ?? "").digest("hex").slice(0, 12)}`);
    return { id: stripeId(c.id, "cus_") };
  }

  async expireOpenCheckouts(customerId: string): Promise<void> {
    const open = await this.listAll("/checkout/sessions", { customer: stripeId(customerId, "cus_"), status: "open" });
    for (const s of open.data) await this.post(`/checkout/sessions/${stripeId(String(s.id), "cs_")}/expire`, {});
  }

  async subscriptionsWithoutTax() {
    // ohne Status-Filter liefert Stripe alle nicht beendeten Abos
    const r = await this.listAll("/subscriptions", {});
    const subscriptions = r.data
      .filter((s) => (STRIPE_LIVE_STATUSES as readonly unknown[]).includes(s.status) && !hasTax(s))
      .map((s) => ({ id: String(s.id), customerId: subscriptionInfo(s).customerId }));
    return { subscriptions, truncated: r.more };
  }

  async ensureSubscriptionTax(customerId: string): Promise<string[]> {
    const subs = (await this.listAll("/subscriptions", { customer: stripeId(customerId, "cus_"), status: "all" })).data.filter((s) => (STRIPE_LIVE_STATUSES as readonly unknown[]).includes(s.status) && !hasTax(s));
    if (!subs.length) return [];
    const tax = await this.checkedTax(subs.flatMap(subscriptionPrices));
    const done: string[] = [];
    for (const s of subs) {
      const id = stripeId(String(s.id), "sub_");
      await this.post(`/subscriptions/${id}`, { ...subscriptionTax(tax), proration_behavior: "none" });
      done.push(id);
    }
    return done;
  }

  async createCheckoutSession(input: CheckoutInput) {
    const prices = this.opts.prices ?? priceIdsFromEnv();
    const tax = await this.checkedTax([prices[input.plan], prices.seat].filter((x): x is string => !!x));
    const params = checkoutParams(input, prices, tax);
    const s = await this.post<{ id: string; url: string }>("/checkout/sessions", params, randomUUID());
    if (!s.url) throw new BillingHttpError(500, "Keine Checkout-URL erhalten", "/checkout/sessions");
    return { id: s.id, url: s.url };
  }

  async createPortalSession(input: { customerId: string; returnUrl: string }) {
    const s = await this.post<{ url: string }>("/billing_portal/sessions", { customer: input.customerId, return_url: input.returnUrl });
    return { url: s.url };
  }

  async getSubscription(subscriptionId: string): Promise<SubscriptionInfo | null> {
    try {
      return subscriptionInfo(await this.request<Record<string, unknown>>("GET", `/subscriptions/${stripeId(subscriptionId, "sub_")}`));
    } catch (e) {
      if (e instanceof BillingHttpError && e.status === 404) return null;
      throw e;
    }
  }

  async setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean, reason: string | null): Promise<SubscriptionInfo> {
    // Leerer Wert entfernt einen Metadaten-Schlüssel bei Stripe
    const params = { cancel_at_period_end: cancel ? "true" : "false", metadata: { [CANCEL_REASON_METADATA_KEY]: reason ?? "" } };
    return subscriptionInfo(await this.post<Record<string, unknown>>(`/subscriptions/${stripeId(subscriptionId, "sub_")}`, params));
  }

  async listSubscriptions(customerId: string): Promise<SubscriptionInfo[]> {
    const r = await this.request<{ data?: Record<string, unknown>[] }>("GET", "/subscriptions", { customer: stripeId(customerId, "cus_"), status: "all", limit: 100 });
    return (r.data ?? []).map(subscriptionInfo);
  }

  /**
   * Liste seitenweise lesen (has_more/starting_after), höchstens LIST_MAX_PAGES Seiten à 100 – `more` = es gäbe noch weitere
   * (Zahlen sind dann Untergrenzen).
   */
  private async listAll(path: string, params: Record<string, unknown>): Promise<{ data: Record<string, unknown>[]; more: boolean }> {
    const data: Record<string, unknown>[] = [];
    let after: string | null = null;
    for (let page = 0; page < LIST_MAX_PAGES; page++) {
      const r: { data?: Record<string, unknown>[]; has_more?: boolean } = await this.request("GET", path, { ...params, limit: 100, ...(after ? { starting_after: after } : {}) });
      const rows = r.data ?? [];
      data.push(...rows);
      const last = rows.at(-1)?.id;
      if (r.has_more !== true) return { data, more: false };
      // ohne ID kein Weiterblättern möglich: als unvollständig melden
      if (typeof last !== "string" || !last) return { data, more: true };
      after = last;
    }
    return { data, more: true };
  }

  async openBillingItems(customerId: string): Promise<OpenBillingItems> {
    const customer = stripeId(customerId, "cus_");
    const inv = await this.listAll("/invoices", { customer, status: "open" });
    const items = await this.listAll("/invoiceitems", { customer, pending: "true" });
    // Kundensaldo (negativ = Guthaben); ein gelöschter Kunde liefert { deleted: true } ohne Saldo
    const cus = await this.request<{ balance?: unknown; deleted?: unknown }>("GET", `/customers/${customer}`);
    const invoices = inv.data;
    const pending = items.data.map((i) => cents(i.amount));
    return {
      openInvoices: invoices.length,
      openInvoiceCents: invoices.reduce((s, i) => s + cents(i.amount_remaining), 0),
      pendingItems: pending.length,
      pendingItemCents: pending.reduce((s, a) => s + a, 0),
      pendingChargeCents: pending.filter((a) => a > 0).reduce((s, a) => s + a, 0),
      pendingCreditCents: pending.filter((a) => a < 0).reduce((s, a) => s + a, 0),
      customerBalanceCents: cus.deleted === true ? null : cents(cus.balance),
      truncated: inv.more || items.more,
    };
  }

  async cancelSubscriptionNow(subscriptionId: string): Promise<SubscriptionInfo | null> {
    try {
      return subscriptionInfo(
        await this.request<Record<string, unknown>>("DELETE", `/subscriptions/${stripeId(subscriptionId, "sub_")}`, { prorate: "false", invoice_now: "false" }),
      );
    } catch (e) {
      if (e instanceof BillingHttpError && e.status === 404) return null;
      throw e;
    }
  }

  async deleteCustomer(customerId: string): Promise<void> {
    try {
      await this.request("DELETE", `/customers/${stripeId(customerId, "cus_")}`);
    } catch (e) {
      if (e instanceof BillingHttpError && e.status === 404) return;
      throw e;
    }
  }

  verifyWebhook(rawBody: string, signatureHeader: string | null, now?: Date): StripeEvent {
    return parseVerifiedEvent(rawBody, signatureHeader, this.opts.webhookSecret, now);
  }
}
