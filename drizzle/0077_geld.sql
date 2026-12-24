-- Belege, Kasse und Buchhaltung (Paket „Geld“).
--
-- 1. Gutscheinverkauf als Beleg: neue Belegart invoice_kind 'voucher_sale' – läuft über den bestehenden Beleg-/Zahlungsweg
--    (Nummernkreis, Beleg-Archiv, Kasse/TSE, Z-Bon, DSFinV-K). vouchers.origin sagt, woher der Gutschein kommt:
--      'sold'   = in PodoHero verkauft (Beleg in sold_invoice_id)
--      'gift'   = verschenkt (kein Geldeingang)
--      'legacy' = Altbestand: Verkauf nicht in PodoHero gebucht (Bestand vor dieser Migration, Import)
--    vouchers.vat_rate = Steuersatz des Einzweckgutscheins (USt schon beim Verkauf), vouchers.cancelled_at = Verkauf
--    storniert (nicht mehr einlösbar). Ein verkaufter Gutschein ist im Wert, Zweck und Beleg unveränderlich.
-- 2. payments.vat_parts: Aufteilung einer Zahlung je Steuersatz (brutto und USt in Cent), beim Buchen festgeschrieben.
--    Die letzte Teilzahlung enthält den Cent-Rest – die Summe der Teilzahlungen entspricht genau der USt des Belegs.
--    NULL = Bestand: Kasse rechnet wie bisher (abgeschlossene Tage ändern sich nicht). Danach unveränderlich.
-- 3. invoices.accounting_state/-_started_at: Zwischenstand der Übertragung an die Buchhaltung ('sending' = läuft,
--    'unknown' = Ausgang unklar) gegen doppelte Belege.
-- Keine Datenmigration. Idempotent. Der neue Enum-Wert darf in derselben Transaktion nicht als Literal verwendet werden.
ALTER TYPE "public"."invoice_kind" ADD VALUE IF NOT EXISTS 'voucher_sale';
--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "origin" text DEFAULT 'legacy' NOT NULL;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "vat_rate" integer;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "vat_parts" jsonb;
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "accounting_state" text;
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "accounting_started_at" timestamp with time zone;
--> statement-breakpoint
-- NOT VALID: gilt sofort für jede neue und geänderte Zeile. Bestand wird danach bestätigt; passt er nicht (altes
-- sold_invoice_id, das kein Code je geschrieben hat), bleibt es beim Hinweis – die Migration scheitert nicht daran.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vouchers_sold_invoice_id_invoices_id_fk') THEN
    ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_sold_invoice_id_invoices_id_fk" FOREIGN KEY ("sold_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE restrict ON UPDATE no action NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vouchers_origin_check') THEN
    ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_origin_check" CHECK (
      origin IN ('sold', 'gift', 'legacy') AND (origin = 'sold' OR sold_invoice_id IS NULL) AND (vat_rate IS NULL OR vat_rate IN (0, 7, 19))) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_accounting_state_check') THEN
    ALTER TABLE "invoices" ADD CONSTRAINT "invoices_accounting_state_check" CHECK (accounting_state IS NULL OR accounting_state IN ('sending', 'unknown'));
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE vouchers VALIDATE CONSTRAINT vouchers_sold_invoice_id_invoices_id_fk;
EXCEPTION WHEN foreign_key_violation THEN
  RAISE NOTICE 'vouchers: Altbestand mit sold_invoice_id ohne Beleg – Prüfung gilt nur für neue und geänderte Zeilen.';
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE vouchers VALIDATE CONSTRAINT vouchers_origin_check;
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'vouchers: Altbestand mit sold_invoice_id, aber ohne Herkunft „sold“ – Prüfung gilt nur für neue und geänderte Zeilen.';
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vouchers_sold_invoice" ON "vouchers" USING btree ("organization_id","sold_invoice_id") WHERE "vouchers"."sold_invoice_id" is not null;
--> statement-breakpoint
-- „Schon eingelöst“ (Übernahme) nie negativ – sonst wäre mehr Guthaben da als der Gutschein wert ist. NOT VALID: gilt für
-- jede neue und geänderte Zeile sofort; Bestand wird nur bestätigt, wenn er passt (die Migration scheitert nicht daran).
ALTER TABLE vouchers DROP CONSTRAINT IF EXISTS vouchers_opening_redeemed_nonneg;
--> statement-breakpoint
ALTER TABLE vouchers ADD CONSTRAINT vouchers_opening_redeemed_nonneg CHECK (opening_redeemed_cents >= 0) NOT VALID;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE vouchers VALIDATE CONSTRAINT vouchers_opening_redeemed_nonneg;
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'vouchers: Altbestand mit negativem opening_redeemed_cents – Prüfung gilt nur für neue und geänderte Zeilen.';
END $$;
--> statement-breakpoint
-- Summen der Rechnungsliste, Belegseite und Kasse suchen Zahlungen je Rechnung
CREATE INDEX IF NOT EXISTS "payments_org_invoice" ON "payments" USING btree ("organization_id","invoice_id");
--> statement-breakpoint
DROP TRIGGER IF EXISTS vouchers_fk_same_org ON vouchers;
--> statement-breakpoint
CREATE TRIGGER vouchers_fk_same_org BEFORE INSERT OR UPDATE OF sold_invoice_id, organization_id ON vouchers
  FOR EACH ROW EXECUTE FUNCTION podo_fk_same_org('sold_invoice_id', 'invoices');
--> statement-breakpoint
-- Verkaufte Gutscheine: Wert, Zweck, Steuersatz, Code, Gültigkeit und Beleg sind festgeschrieben; ein Storno bleibt ein Storno.
CREATE OR REPLACE FUNCTION podo_voucher_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.sold_invoice_id IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Verkaufte Gutscheine können nicht gelöscht werden (Verkauf stornieren).' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.sold_invoice_id IS DISTINCT FROM OLD.sold_invoice_id OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
     OR NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.vat_rate IS DISTINCT FROM OLD.vat_rate
     OR NEW.origin IS DISTINCT FROM OLD.origin OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
     OR NEW.opening_redeemed_cents IS DISTINCT FROM OLD.opening_redeemed_cents OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR (OLD.cancelled_at IS NOT NULL AND NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at) THEN
    RAISE EXCEPTION 'Verkaufte Gutscheine sind unveränderbar (Verkauf stornieren).' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_voucher_guard() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS vouchers_guard ON vouchers;
--> statement-breakpoint
CREATE TRIGGER vouchers_guard BEFORE UPDATE OR DELETE ON vouchers
  FOR EACH ROW EXECUTE FUNCTION podo_voucher_guard();
--> statement-breakpoint
-- Steueraufteilung einer Zahlung: nur beim Buchen gesetzt, danach unveränderlich (steht so in TSE, Z-Bon und DSFinV-K)
CREATE OR REPLACE FUNCTION podo_payment_vat_parts_immutable() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.vat_parts IS DISTINCT FROM OLD.vat_parts THEN
    RAISE EXCEPTION 'Die Steueraufteilung einer Zahlung ist unveränderlich.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_payment_vat_parts_immutable() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS payments_vat_parts_immutable ON payments;
--> statement-breakpoint
CREATE TRIGGER payments_vat_parts_immutable BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION podo_payment_vat_parts_immutable();
--> statement-breakpoint
COMMENT ON COLUMN vouchers.origin IS
  'Herkunft: sold (in PodoHero verkauft, Beleg in sold_invoice_id), gift (verschenkt), legacy (Altbestand ohne gebuchten Verkauf) – Migration 0077.';
--> statement-breakpoint
COMMENT ON COLUMN payments.vat_parts IS
  'Aufteilung je Steuersatz [{rate, grossCents, vatCents}], beim Buchen festgeschrieben; NULL = Bestand (Berechnung wie vor Migration 0077).';
--> statement-breakpoint
COMMENT ON COLUMN invoices.accounting_state IS
  'Übertragung an die Buchhaltung: sending = läuft, unknown = Ausgang unklar (nicht automatisch erneut senden), NULL = nicht gesendet bzw. abgeschlossen (external_synced_at) – Migration 0077.';
