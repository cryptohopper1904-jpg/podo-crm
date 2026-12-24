/** Datenbankfehler (Drizzle/pg)? Deren Text nennt Abfrage, Tabellen und Regeln und gehört nicht auf den Bildschirm. */
function isDbError(e: unknown): boolean {
  for (let cur = e as Record<string, unknown> | undefined, i = 0; cur && typeof cur === "object" && i < 6; cur = cur.cause as typeof cur, i++) {
    if (typeof cur.query === "string" && "params" in cur) return true;
    if (typeof cur.severity === "string" && typeof cur.code === "string") return true;
  }
  return false;
}

/** Meldung einer Ausnahme für die Oberfläche: eigene Texte ja, Datenbank-Interna nie. */
export function publicMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message && !isDbError(e) ? e.message : fallback;
}
