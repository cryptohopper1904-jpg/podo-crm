-- Eigene Einwilligung „Hinweise auf fällige Folgetermine“ und Wunsch nach Benachrichtigung auf der Warteliste. Idempotent.
--
-- 1) consent_type 'recall_notices': Rückhol-Nachrichten gehen nur noch mit dieser Einwilligung raus. Vorhandene
--    Einwilligungen in Terminerinnerungen werden bewusst NICHT übertragen (keine Datenmigration) – ihr Text nannte die
--    Rückholung nicht. Der neue Wert wird in dieser Transaktion nirgends verwendet (PostgreSQL erlaubt das erst nach dem Commit).
ALTER TYPE "public"."consent_type" ADD VALUE IF NOT EXISTS 'recall_notices';
--> statement-breakpoint
-- 2) Warteliste: Hat die Person beim Eintragen um eine Nachricht gebeten, sobald ein Termin frei wird? NULL = vor dieser
--    Version eingetragen, nicht festgehalten (wird nicht nachträglich gedeutet).
ALTER TABLE "waitlist" ADD COLUMN IF NOT EXISTS "notify_wanted" boolean;
