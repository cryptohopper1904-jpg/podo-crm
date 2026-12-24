import "server-only";
import { createHmac } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { auditLog } from "@/db/schema";
import { purposeKey } from "@/lib/crypto";
import { REQUEST_ID } from "@/lib/request-id";

/**
 * Doppelt abgeschickte Formulare (Doppelklick, Verbindungsabbruch, zweiter Versuch): Jedes geöffnete Formular schickt eine
 * feste Kennung mit. Sie steht mit einer Prüfsumme der Angaben und dem Ergebnis im Protokolleintrag, der in DERSELBEN
 * Transaktion wie die Buchung entsteht – es gibt also nie das eine ohne das andere. Der zweite Versuch findet den Eintrag
 * und bekommt das erste Ergebnis; es wird nichts gebucht, signiert oder nummeriert.
 */
export const requestIdField = z.string().regex(REQUEST_ID, "Formular abgelaufen – bitte neu öffnen.").nullish();

/**
 * Kennung samt Prüfsumme der Angaben (so steht im Protokoll kein Freitext). Mit Serverschlüssel, weil sich kurze Angaben wie
 * ein Stornogrund sonst aus dem Protokoll durch Ausprobieren erraten ließen – und Einträge sind später nicht mehr änderbar.
 */
export type FormRequest = { id: string; fingerprint: string };

/** `content`: alles, was die Buchung bestimmt – ohne Bestätigungen, die erst der zweite Versuch nachreicht. Ohne Kennung null. */
export function formRequest(id: string | null | undefined, content: Record<string, unknown>): FormRequest | null {
  if (!id) return null;
  // Reihenfolge und leere Felder zählen nicht (ein Feld kann beim zweiten Versuch leer statt gar nicht mitkommen)
  const entries = Object.entries(content).filter(([k, v]) => k !== "requestId" && v !== null && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return { id: requestIdField.parse(id)!, fingerprint: createHmac("sha256", purposeKey("podo:form-request:v1")).update(JSON.stringify(entries)).digest("hex") };
}

/** Teil des Protokolleintrags; `result` = Ergebnis für den zweiten Versuch (Nummern, IDs, Beträge – keine Personendaten) */
export const requestAudit = (request: FormRequest | null, result?: Record<string, unknown>) =>
  request ? { requestId: request.id, fingerprint: request.fingerprint, ...(result ? { result } : {}) } : {};

/**
 * Wurde mit dieser Kennung schon gebucht? Als ERSTER Schritt der Transaktion aufrufen, vor allen anderen Sperren: Ein
 * gleichzeitiger zweiter Versuch wartet hier, bis der erste fertig ist, und findet dann dessen Eintrag (oder, wenn der erste
 * scheiterte, keinen). `same` = gleiche Angaben. Gesucht wird 30 Tage zurück (Teilindex audit_org_request, Migration 0081).
 */
export async function earlierRequest(tx: Tx, org: string, action: string, request: FormRequest | null) {
  if (!request) return null;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"form-request:" + org + request.id}))`);
  const [row] = await tx
    .select({ entityId: auditLog.entityId, meta: auditLog.meta })
    .from(auditLog)
    .where(and(eq(auditLog.organizationId, org), eq(auditLog.action, action), sql`${auditLog.at} > now() - interval '30 days'`, sql`${auditLog.meta} ->> 'requestId' = ${request.id}`))
    .orderBy(desc(auditLog.at))
    .limit(1);
  if (!row) return null;
  const meta = row.meta ?? {};
  return { entityId: row.entityId, meta, result: (meta.result ?? {}) as Record<string, unknown>, same: meta.fingerprint === request.fingerprint };
}

/** Meldung, wenn mit demselben Formular schon etwas mit anderen Angaben gebucht wurde */
export const alreadyBooked = (what: string, next: string) => `Mit diesem Formular wurde schon ${what}, mit anderen Angaben. Deine Änderung wurde nicht gebucht. ${next}`;
