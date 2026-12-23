-- Idempotent (mehrfach ausführbar). Logik-Review:
-- 1. reminder_log.attempts: Anzahl der Versandversuche je Erinnerung. Bisher belegte ein Fehlversuch den
--    Dedupe-Schlüssel endgültig (eine kurze Störung beim Anbieter → die Erinnerung kam nie). Jetzt wird ein
--    fehlgeschlagener Versuch begrenzt wiederholt (höchstens 3 Versuche, src/server/reminders.ts claimReminder).
-- 2. organizations.past_due_since: Beginn des Zahlungsverzugs. Die 14 Tage Kulanz rechnen ab hier statt ab
--    current_period_end – Stripe setzt das Periodenende bei der Verlängerung schon vor dem Zahlungsversuch auf die neue
--    Periode, die Kulanz lief dadurch rund sechs Wochen statt 14 Tage (src/lib/plans.ts accessMode).
--    Altbestand: Praxen, die gerade im Verzug sind, bekommen den frühesten bekannten Zeitpunkt – das gespeicherte
--    Periodenende, höchstens aber den Zeitpunkt dieser Migration (niemand wird rückwirkend früher gesperrt als bisher
--    möglich, und niemand behält die verlängerte Kulanz). organizations: Policy org_self lässt Änderungen ohne
--    Praxis-Kontext zu (Migration 0069) – kein Aussetzen von RLS nötig.
-- Keine neuen Funktionen, keine Änderung an Triggern oder Rechten.
ALTER TABLE "reminder_log" ADD COLUMN IF NOT EXISTS "attempts" integer NOT NULL DEFAULT 1;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "past_due_since" timestamp with time zone;--> statement-breakpoint
UPDATE "organizations" SET "past_due_since" = LEAST("current_period_end", now())
 WHERE "subscription_status" = 'past_due' AND "past_due_since" IS NULL;
