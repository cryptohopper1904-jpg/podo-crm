/** Warum lässt sich der Beleg noch nicht ausstellen? Erster offener Punkt in der Reihenfolge des Formulars, null = alles da. */
export function issueBlockedReason(s: {
  /** „der Rechnung“, „der Quittung“ … */
  ofDoc: string;
  /** Empfänger der gewählten Person wird noch geholt */
  loadingReceiver: boolean;
  /** fehlende Pflichtangaben der Praxis für diesen Beleg (missingForDoc) – dieselbe Prüfung läuft beim Ausstellen im Server */
  missingPracticeData: string[];
  alreadyBilled: boolean;
  totalCents: number;
  productError: boolean;
  needsConfirm: boolean;
  openAfterDepositsCents: number;
  duplicateUnconfirmed: boolean;
}): string | null {
  if (s.loadingReceiver) return "Der Rechnungsempfänger wird noch geladen – einen Moment bitte.";
  if (s.missingPracticeData.length) return `Es fehlen Pflichtangaben deiner Praxis (${s.missingPracticeData.join(", ")}) – siehe Hinweis ganz oben.`;
  if (s.alreadyBilled) return "Mindestens eine Behandlung ist schon abgerechnet – bitte oben entfernen.";
  if (s.totalCents <= 0) return "Es fehlt noch eine Leistung oder ein Produkt mit Betrag.";
  if (s.productError) return "Bei den Produkten passt etwas nicht – siehe Meldung bei den Positionen.";
  if (s.needsConfirm) return "Bitte bestätige oben, dass es eine Heilbehandlung ist, oder stelle den Steuersatz um.";
  if (s.openAfterDepositsCents < 0) return `Die angerechneten Beträge sind höher als der Betrag ${s.ofDoc}.`;
  if (s.duplicateUnconfirmed) return "Bitte bestätige oben, dass du trotz des ähnlichen Belegs ausstellen willst.";
  return null;
}
