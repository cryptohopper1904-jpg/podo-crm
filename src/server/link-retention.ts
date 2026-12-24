import "server-only";
import { lt } from "drizzle-orm";
import { db } from "@/db";
import { emailVerifications, passwordResets } from "@/db/schema";

/** Länger als jede Gültigkeit (30 Minuten) und als das Tageslimit in email-verification.ts */
const KEEP_MS = 48 * 60 * 60_000;

/**
 * Einmal-Links (E-Mail bestätigen, Passwort zurücksetzen) samt IP-Adresse der Anforderung zwei Tage nach dem Anlegen
 * löschen – danach haben sie keinen Zweck mehr. Läuft täglich mit /api/cron/aufbewahrung. Liefert die Anzahl.
 */
export async function purgeOldLinks(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - KEEP_MS);
  const a = await db.delete(emailVerifications).where(lt(emailVerifications.createdAt, before));
  const b = await db.delete(passwordResets).where(lt(passwordResets.createdAt, before));
  return (a.rowCount ?? 0) + (b.rowCount ?? 0);
}
