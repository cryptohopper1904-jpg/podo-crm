/**
 * Abgleich der Migrationen mit dem Journal (scripts/migrate.ts).
 *
 * drizzle vergleicht nur mit der zuletzt angewendeten Migration und überspringt still jede, deren `when` im Journal
 * kleiner oder gleich ist – etwa, wenn zwei Zweige gleichzeitig Migrationen anlegen und der ältere Zeitstempel später
 * gemergt wird. Der Deploy liefe dann mit fehlenden Tabellen oder Spalten weiter.
 *
 * Verglichen wird über `when` (= created_at in drizzle.__drizzle_migrations), nicht über den Hash der SQL-Datei: eine
 * nachträglich geänderte Kommentarzeile darf keinen Deploy verhindern. Zusätzliche Zeilen in der Datenbank sind erlaubt
 * (älterer Codestand gegen neuere Datenbank beim Zurückrollen, deploy/update.sh).
 */
import { readFileSync } from "node:fs";

export type JournalEntry = { tag: string; when: number };

export function readJournal(folder: string): JournalEntry[] {
  return (JSON.parse(readFileSync(`${folder}/meta/_journal.json`, "utf8")) as { entries: JournalEntry[] }).entries.map((e) => ({ tag: e.tag, when: e.when }));
}

/** Vor dem Lauf: noch nicht angewendete Migrationen, die drizzle überspringen würde. Leere Datenbank: keine. */
export function willBeSkipped(journal: JournalEntry[], applied: number[]): string[] {
  if (!applied.length) return [];
  const last = Math.max(...applied);
  const done = new Set(applied);
  return journal.filter((e) => !done.has(e.when) && e.when <= last).map((e) => e.tag);
}

/** Nach dem Lauf: Migrationen aus dem Journal, die in der Datenbank fehlen. */
export function missing(journal: JournalEntry[], applied: number[]): string[] {
  const done = new Set(applied);
  return journal.filter((e) => !done.has(e.when)).map((e) => e.tag);
}

type Queryable = { query: (sql: string) => Promise<{ rows: { created_at?: string | number | null; t?: string | null }[] }> };

/** `when` der angewendeten Migrationen; [] auf einer frischen Datenbank (Tabelle fehlt noch) */
export async function appliedMigrations(db: Queryable): Promise<number[]> {
  const t = await db.query("select to_regclass('drizzle.__drizzle_migrations')::text as t");
  if (!t.rows[0]?.t) return [];
  // bigint kommt vom Treiber als Text
  return (await db.query("select created_at from drizzle.__drizzle_migrations where created_at is not null")).rows.map((r) => Number(r.created_at));
}

export function skippedError(tags: string[], phase: "before" | "after"): Error {
  return new Error(
    `${tags.length} Migration(en) ${phase === "before" ? "würden still übersprungen" : "fehlen nach dem Lauf in der Datenbank"}: ${tags.join(", ")}. ` +
      "Ursache ist meist ein `when` in drizzle/meta/_journal.json, das nicht größer ist als das der zuletzt angewendeten Migration. " +
      `Abhilfe: \`when\` der betroffenen, noch nirgends angewendeten Migration erhöhen und erneut ausrollen.${phase === "before" ? " Es wurde nichts geändert." : ""}`,
  );
}
