/**
 * Leistungen für die Rechnung aus der Dokumentation: „Durchgeführte Behandlung“ wird beim Dokumentieren aus dem
 * Leistungskatalog zusammengestellt (Namen mit Komma getrennt) und darf ergänzt werden. Hier werden die Katalogleistungen
 * wiedererkannt. Freier Text verlässt diese Funktion nie – nur die Angabe, dass es welchen gibt. Keine Server-Importe.
 */
export type CatalogService = {
  serviceId: string;
  name: string;
  priceCents: number;
  vatRate: number;
  active: boolean;
  /** Heilbehandlung bzw. Fahrt – bei einer Behandlung auf Verordnung bezahlt sie die Krankenkasse */
  insurable: boolean;
};
export type PerformedService = CatalogService & { quantity: number };

/**
 * Bezahlt die Krankenkasse diese Leistung, wenn die Behandlung über eine Verordnung läuft? Ja bei Kassenpositionen,
 * Heilbehandlungen (0 %, therapeutischer Zweck) und Hausbesuch/Fahrt; Kosmetik und andere Zusatzleistungen bleiben privat.
 */
export const isInsurable = (s: { gkvPosition: string | null; vatRate: number; requiresTherapeuticPurpose: boolean; category: string }) =>
  !!s.gkvPosition?.trim() || (s.vatRate === 0 && s.requiresTherapeuticPurpose) || s.category === "travel";

const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\S\n]+/g, " ").trim();
const SEPARATOR = /^[\s,;•·]+/;
const QUANTITY = /^(\d{1,2})\s?[x×]\s?/;

/**
 * Katalogleistungen im Text „Durchgeführte Behandlung“; `other` = daneben steht noch anderer Text. `booked`: Leistungen des
 * Termins – bei gleichnamigen Leistungen (z. B. alter und neuer Preis) zählt die gebuchte.
 * `counted`: Leistungen, deren Menge aus dem Text hervorgeht („2x …“ oder mehrfach genannt).
 */
export function matchDocumentedServices(
  text: string | null | undefined,
  catalog: readonly CatalogService[],
  booked: ReadonlySet<string> = new Set(),
): { services: PerformedService[]; counted: ReadonlySet<string>; other: boolean } {
  // längster Name zuerst („Fußpflege groß“ vor „Fußpflege“), bei gleichem Namen die gebuchte, dann die aktive Leistung
  const names = catalog
    .map((s) => ({ s, name: norm(s.name) }))
    .filter((x) => x.name)
    .sort((a, b) => b.name.length - a.name.length || Number(booked.has(b.s.serviceId)) - Number(booked.has(a.s.serviceId)) || Number(b.s.active) - Number(a.s.active));
  const found = new Map<string, PerformedService>();
  const counted = new Set<string>();
  let other = false;
  let rest = norm(text ?? "").replace(SEPARATOR, "");
  while (rest) {
    const q = QUANTITY.exec(rest);
    const body = q ? rest.slice(q[0].length) : rest;
    const first = names.find((x) => body.startsWith(x.name) && /^(\s*([,;•·\n]|$))/.test(body.slice(x.name.length)));
    if (first) {
      // zwei gleichnamige Leistungen gebucht und zweimal genannt: jede einmal
      const hit = names.find((x) => x.name === first.name && booked.has(x.s.serviceId) && !found.has(x.s.serviceId)) ?? first;
      const e = found.get(hit.s.serviceId);
      const n = q ? Math.max(1, Number(q[1])) : 1;
      if (q || e) counted.add(hit.s.serviceId);
      found.set(hit.s.serviceId, { ...hit.s, quantity: (e?.quantity ?? 0) + n });
      rest = body.slice(hit.name.length).replace(SEPARATOR, "");
    } else {
      other = true;
      rest = rest.replace(/^[^,;•·\n]+/, "").replace(SEPARATOR, "");
    }
  }
  return { services: [...found.values()], counted, other };
}

export type ServiceBasis = "doku" | "termin" | "keine";

/**
 * Welche Leistungen gehören auf den Beleg? Dokumentierte haben Vorrang vor den gebuchten des Termins (Menge aus dem Termin –
 * alle gebuchten Zeilen der Leistung zusammen –, wenn die Doku keine nennt). Bei Behandlungen auf Verordnung fehlen die Leistungen, die die Krankenkasse bezahlt.
 */
export function billableServices(input: {
  documentedText: string | null | undefined;
  booked: readonly PerformedService[];
  catalog: readonly CatalogService[];
  prescription: boolean;
}): { services: PerformedService[]; basis: ServiceBasis; /** Doku enthält Text, der keiner Katalogleistung entspricht */ other: boolean; /** weggelassen: bezahlt die Krankenkasse */ insured: number } {
  const doc = matchDocumentedServices(input.documentedText, input.catalog, new Set(input.booked.map((b) => b.serviceId)));
  const bookedQuantity = (id: string) => input.booked.filter((b) => b.serviceId === id).reduce((s, b) => s + b.quantity, 0);
  const basis: ServiceBasis = doc.services.length ? "doku" : input.booked.length ? "termin" : "keine";
  const all = doc.services.length
    ? doc.services.map((s) => ({ ...s, quantity: doc.counted.has(s.serviceId) ? s.quantity : bookedQuantity(s.serviceId) || s.quantity }))
    : [...input.booked];
  const services = input.prescription ? all.filter((s) => !s.insurable) : all;
  return { services, basis, other: doc.other, insured: all.length - services.length };
}
