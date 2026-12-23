/**
 * Pauschale je Verordnung („Verordnungsblattgebühr“) der gesetzlichen Zuzahlung bei Heilmitteln – stichtagsabhängig.
 * Reine Funktion ohne Abhängigkeiten: einzige Quelle für die Regeln (./prescription.ts) und den § 302-Export
 * (../gkv302/betraege.ts).
 *
 * Quellen:
 *  - bis 31.12.2026: 10 € je Verordnung – § 61 Satz 3 SGB V a. F.
 *  - ab 01.01.2027: 15 € je Verordnung – § 61 Satz 3 SGB V i. d. F. des GKV-Beitragssatzstabilisierungsgesetzes vom
 *    24.07.2026 (BGBl. 2026 I Nr. 228, Art. 1 Nr. 23; Inkrafttreten Art. 8 Abs. 2: 1. Januar 2027). Das Gesetz enthält
 *    für § 61 keine Übergangsregel; https://www.recht.bund.de/bgbl/1/2026/228/VO.html
 *  - maßgeblicher Tag: der ERSTE BEHANDLUNGSTAG der Verordnung (nicht Ausstellungs- oder Erfassungsdatum) – Vertrag
 *    nach § 125 Abs. 1 SGB V Podologie § 8 Abs. 2 Satz 3: „Für die Zahlung der Verordnungsblattgebühr ist der erste
 *    Behandlungstag der Verordnung maßgebend.“
 * Der 10-%-Anteil bleibt unverändert und richtet sich nach dem Tag der jeweiligen Leistung (Vertrag § 8 Abs. 2 Satz 2).
 */

/** Erster Behandlungstag, ab dem 15 € statt 10 € je Verordnung gelten ("JJJJ-MM-TT") */
export const COPAYMENT_FLAT_CHANGE_DATE = "2027-01-01";
/** Pauschale bei erstem Behandlungstag bis 31.12.2026 */
export const COPAYMENT_FLAT_CENTS_UNTIL_2026 = 1000;
/** Pauschale bei erstem Behandlungstag ab 01.01.2027 */
export const COPAYMENT_FLAT_CENTS_FROM_2027 = 1500;

/**
 * Pauschale je Verordnung in Cent (ungedeckelt) nach dem ersten Behandlungstag ("JJJJ-MM-TT"; ein Zeitstempel wird auf
 * das Datum gekürzt). Ohne Datum gilt der bisherige Betrag – Aufrufer mit offenem Behandlungsbeginn müssen selbst
 * hinweisen (siehe `copaymentFlatChangeNote`).
 */
export function copaymentFlatCents(firstTreatmentIso: string | null | undefined): number {
  if (!firstTreatmentIso) return COPAYMENT_FLAT_CENTS_UNTIL_2026;
  return firstTreatmentIso.slice(0, 10) >= COPAYMENT_FLAT_CHANGE_DATE ? COPAYMENT_FLAT_CENTS_FROM_2027 : COPAYMENT_FLAT_CENTS_UNTIL_2026;
}

/**
 * Hinweis für die SCHÄTZUNG der Zuzahlung, solange der erste Behandlungstag noch offen ist und der Jahreswechsel
 * 2026/2027 im möglichen Zeitraum liegt: `today` vor dem Stichtag, spätester Behandlungsbeginn (`latestStartIso`, z. B.
 * Frist „Beginn bis“) am oder nach dem Stichtag. Die Schätzung nimmt „Beginn heute“ an (10 €). Sonst null.
 */
export function copaymentFlatChangeNote(today: string, latestStartIso: string | null | undefined): string | null {
  if (!latestStartIso || today >= COPAYMENT_FLAT_CHANGE_DATE || latestStartIso.slice(0, 10) < COPAYMENT_FLAT_CHANGE_DATE) return null;
  return "Zuzahlung je Verordnung: geschätzt mit 10 € (Behandlungsbeginn bis 31.12.2026). Beginnt die Behandlung erst ab dem 01.01.2027, sind es 15 € – maßgeblich ist der erste Behandlungstag, nicht das Ausstellungsdatum (§ 61 Satz 3 SGB V).";
}
