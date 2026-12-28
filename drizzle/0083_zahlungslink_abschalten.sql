-- Idempotent. Zahlungslinks, die bei SumUp noch abzuschalten sind („checkout:<id>“): nach einem Storno oder wenn ein neuer Link
-- den alten ersetzt. Nach dem Abschalten wird der Eintrag entfernt (src/server/checkout-off.ts) – so geht bei einem Absturz
-- dazwischen nichts verloren.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "checkout_off_refs" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_checkout_off" ON "invoices" USING btree ("organization_id") WHERE cardinality("invoices"."checkout_off_refs") > 0;
--> statement-breakpoint
-- Fehlversuche stehen wie beim Beleg-Archiv in archive_catchup_attempts: neue Art „sumup_checkout“ (target_id = Rechnung)
ALTER TABLE archive_catchup_attempts DROP CONSTRAINT IF EXISTS archive_catchup_attempts_values_check;
--> statement-breakpoint
ALTER TABLE archive_catchup_attempts ADD CONSTRAINT archive_catchup_attempts_values_check CHECK (
  target_kind IN ('invoice', 'payment_receipt', 'sumup_checkout') AND attempts >= 0 AND (last_error IS NULL OR length(last_error) <= 300));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION podo_archive_catchup_attempt_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.target_kind IN ('invoice', 'sumup_checkout')
     AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = NEW.target_id AND i.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'Nachhol-Versuch: Beleg gehört nicht zur Praxis.' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.target_kind = 'payment_receipt'
     AND NOT EXISTS (SELECT 1 FROM payment_receipts r WHERE r.id = NEW.target_id AND r.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'Nachhol-Versuch: Zahlungsbeleg gehört nicht zur Praxis.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_archive_catchup_attempt_guard() FROM PUBLIC;
