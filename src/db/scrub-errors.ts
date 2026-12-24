/**
 * Datenbankfehler ohne Personendaten.
 *
 * Drizzle hängt an jeden Fehler die übergebenen Werte („Failed query: … params: Name,Geburtsdatum,…“), PostgreSQL
 * ergänzt sie in `detail`/`where` („Failing row contains (…)“, „Key (email)=(…)“) und teils in der Meldung selbst
 * („date/time field value out of range: "1960-02-31"“). Next.js schreibt unbehandelte Fehler samt `cause` ungekürzt
 * ins Server-Protokoll. Ein Filter an den einzelnen Ausgabestellen reicht dafür nicht – deshalb wird der Fehler an der
 * einen Stelle bereinigt, durch die jede Drizzle-Abfrage läuft (Seiten, Aktionen, Routen, Cron, Transaktionen).
 *
 * Erhalten bleiben für die Fehlersuche: Abfrage mit Platzhaltern ($1 …), SQLSTATE (`code`), `constraint`, `table`,
 * `column`, Aufrufliste – und der Text eigener Schutzregeln (RAISE EXCEPTION), den die App anzeigt.
 */
import { PgPreparedQuery } from "drizzle-orm/pg-core";

const HIDDEN = "[ausgeblendet]";

/** SQLSTATE-Klassen, deren Meldung nur Namen von Tabellen/Spalten/Regeln nennt, keine Werte */
const SAFE_CLASS = /^(08|23|25|28|3D|3F|40|42|53|55|57)/;

type AnyError = { message?: unknown; stack?: unknown; cause?: unknown } & Record<string, unknown>;

function setMessage(e: AnyError, next: string) {
  const old = String(e.message ?? "");
  if (old === next) return;
  // Die Aufrufliste beginnt mit der alten Meldung; steht sie dort nicht wörtlich, nur die „at …“-Zeilen behalten
  if (typeof e.stack === "string") {
    const at = old ? e.stack.indexOf(old) : -1;
    const frames = e.stack.split("\n").filter((l) => /^\s+at /.test(l)).join("\n");
    e.stack = at >= 0 ? e.stack.slice(0, at) + next + e.stack.slice(at + old.length) : `${next}\n${frames}`;
  }
  e.message = next;
}

/** Bereinigt einen Fehler samt `cause`-Kette an Ort und Stelle und gibt ihn zurück (andere Fehler bleiben unverändert). */
export function scrubDbError<T>(err: T): T {
  let cur: unknown = err;
  for (let i = 0; i < 6 && cur && typeof cur === "object"; i++) {
    const e = cur as AnyError;
    if (typeof e.query === "string" && Array.isArray(e.params)) {
      // DrizzleQueryError
      const n = e.params.length;
      e.params = [];
      setMessage(e, `Failed query: ${e.query}\nparams: ${n} ${n === 1 ? "Wert" : "Werte"} ${HIDDEN}`);
    } else if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) && typeof e.severity === "string") {
      // DatabaseError (pg)
      for (const k of ["detail", "where", "internalQuery"]) if (e[k] !== undefined) e[k] = HIDDEN;
      const own = e.routine === "exec_stmt_raise";
      if (!own) {
        if (e.hint !== undefined) e.hint = HIDDEN;
        // vom ersten bis zum letzten Anführungszeichen: der Wert kann selbst welche enthalten
        if (!SAFE_CLASS.test(e.code)) setMessage(e, String(e.message ?? "").replace(/"[\s\S]*"/, HIDDEN));
      }
    }
    cur = e.cause;
  }
  return err;
}

const PATCHED = Symbol.for("podo.scrubDbErrors");
type QueryFn = (this: unknown, ...args: unknown[]) => Promise<unknown>;

/** Einmalig je Prozess/Bündel: alle Drizzle-Abfragen werfen nur noch bereinigte Fehler. */
export function installDbErrorScrubbing(): void {
  const proto = PgPreparedQuery.prototype as unknown as { queryWithCache?: QueryFn; [PATCHED]?: boolean };
  if (proto[PATCHED]) return;
  const original = proto.queryWithCache;
  // Nach einem Drizzle-Update nie still ungeschützt weiterlaufen
  if (typeof original !== "function") throw new Error("Drizzle: queryWithCache nicht gefunden – src/db/scrub-errors.ts anpassen");
  proto.queryWithCache = async function (...args) {
    try {
      return await original.apply(this, args);
    } catch (e) {
      throw scrubDbError(e);
    }
  };
  proto[PATCHED] = true;
}

installDbErrorScrubbing();
