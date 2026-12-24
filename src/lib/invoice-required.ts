/**
 * Pflichtangaben der Praxis auf Belegen (§ 14 Abs. 4 Nr. 1 und 2 UStG) – geprüft vor dem Ausstellen, denn danach ist der
 * Beleg unveränderlich.
 *  - Name und Anschrift: auf jedem Beleg (auch Kleinbetragsrechnungen, § 33 S. 1 Nr. 1 UStDV)
 *  - Steuernummer oder USt-IdNr.: über 250 € brutto. Bis 250 € verlangt § 33 UStDV sie nicht – kleine Quittungen am
 *    Empfang bleiben möglich.
 * Ausgenommen: Zuzahlungsquittung (§ 61 SGB V) und Storno (kein neuer Umsatz; ein falscher Beleg muss sich immer
 * stornieren lassen). Ohne Steuernummer: Ausfallhonorar (Schadensersatz) und Mehrzweckgutschein (§ 3 Abs. 15 UStG) –
 * beides rechnet keine Leistung ab.
 */
export const SMALL_INVOICE_CENTS = 25_000;
export const PRACTICE_DATA_HREF = "/einstellungen/praxis";

export type PracticeIdentity = { name: string | null; legalName?: string | null; street: string | null; zip: string | null; city: string | null; taxNumber: string | null; vatId: string | null };

const has = (s: string | null | undefined) => !!s?.trim();

export function missingAddress(o: PracticeIdentity): string[] {
  return [has(o.legalName) || has(o.name) ? null : "Name der Praxis", has(o.street) ? null : "Straße", has(o.zip) ? null : "PLZ", has(o.city) ? null : "Ort"].filter((x): x is string => x !== null);
}
export const missingTaxId = (o: PracticeIdentity) => !has(o.taxNumber) && !has(o.vatId);

/** fehlende Pflichtangaben für diesen Beleg (leer = darf ausgestellt werden) */
export function missingPracticeData(o: PracticeIdentity, doc: { kind: string; totalCents: number; multiVoucher?: boolean }): string[] {
  if (doc.kind === "copayment" || doc.kind === "credit_note") return [];
  const out = missingAddress(o);
  const noSupply = doc.kind === "no_show_fee" || !!doc.multiVoucher;
  if (!noSupply && doc.totalCents > SMALL_INVOICE_CENTS && missingTaxId(o)) out.push("Steuernummer oder USt-IdNr.");
  return out;
}

export const ASK_OWNER = "Bitte Inhaber:in informieren.";

export const practiceDataMessage = (missing: string[], canFix = true) =>
  `Der Beleg wurde nicht erstellt: Es fehlen Pflichtangaben deiner Praxis (${missing.join(", ")}). ${canFix ? "Trag sie unter Einstellungen → Praxis ein – danach geht es hier weiter." : ASK_OWNER}`;
