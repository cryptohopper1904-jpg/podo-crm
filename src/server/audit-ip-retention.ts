import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * IP-Adressen im Zugriffsprotokoll nach 2 Jahren entfernen (docs/compliance/LOESCHKONZEPT.md). Die Einträge selbst bleiben
 * unveränderbar: Nur die DB-Funktion darf genau diese eine Spalte leeren (Migration 0081). Läuft täglich mit
 * /api/cron/aufbewahrung. Liefert die Anzahl.
 */
export async function purgeOldAuditIps(): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`select podo_audit_ip_retention() as n`);
  return r.rows[0]?.n ?? 0;
}
