import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";

/**
 * Listen und Summen über eine ganze Praxis: Tabellen im Ganzen verbinden statt Zeile für Zeile.
 *
 * Postgres wählt den Weg nach seiner Tabellenstatistik. Ist sie veraltet (neue Praxis, gerade übernommene Daten), hält es
 * die Tabellen für fast leer und liest für jeden Beleg alle Zahlungen der Praxis – trotz passendem Index. `enable_nestloop
 * = off` schließt genau das aus. Es gilt nur für `run`: danach planen folgende Abfragen derselben Transaktion wie immer.
 * Die Abfragen darin dürfen keine Unterabfrage je Zeile enthalten (die bliebe trotzdem eine). Test: geld-listen.db.test.ts.
 */
export async function withHashJoins<T>(tx: Tx, run: () => Promise<T>): Promise<T> {
  await tx.execute(sql`set local enable_nestloop = off`);
  const result = await run();
  await tx.execute(sql`set local enable_nestloop to default`);
  return result;
}
