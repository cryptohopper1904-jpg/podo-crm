-- Härtung Dezember. Idempotent.
--
-- 1) Passwortabfrage in den Einstellungen (Passwort ändern, PIN setzen/entfernen): Fehlversuche je Person dauerhaft
--    zählen, damit an einem offen gelassenen Gerät nicht beliebig oft geraten werden kann (src/lib/auth/password-check.ts).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_check_failures" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_check_until" timestamp with time zone;
--> statement-breakpoint

-- 2) billing_events (Protokoll der Stripe-Webhooks, plattformweit): nur noch innerhalb von withBillingWrite les- und
--    schreibbar (app.billing_write = 'on', src/db/index.ts). Ohne diese Freigabe sieht und schreibt die App nichts.
ALTER TABLE "billing_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS billing_write_only ON "billing_events";
--> statement-breakpoint
CREATE POLICY billing_write_only ON "billing_events"
  USING (current_setting('app.billing_write', true) = 'on')
  WITH CHECK (current_setting('app.billing_write', true) = 'on');
--> statement-breakpoint

-- 3) promo_redemptions (Einlösungen von Aktionscodes): jede Praxis nur die eigene Zeile (app.org_id). Die Auswertung in der
--    Plattform-Konsole liest praxisübergreifend, aber nur mit ausdrücklicher Freigabe (app.platform_read, withPlatformRead).
--    Ohne Kontext und ohne Freigabe: nichts.
ALTER TABLE "promo_redemptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "promo_redemptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "promo_redemptions";
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "promo_redemptions"
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS platform_read ON "promo_redemptions";
--> statement-breakpoint
CREATE POLICY platform_read ON "promo_redemptions" FOR SELECT
  USING (current_setting('app.platform_read', true) = 'on');
--> statement-breakpoint

-- Die Obergrenze eines Codes gilt über alle Praxen: Zählung als Eigentümer, gibt nur eine Anzahl zurück.
-- VOLATILE (Standard): sieht nach dem Warten auf die Zeilensperre des Codes auch gerade bestätigte Einlösungen.
-- Die Lesefreigabe gilt nur während der Zählung (SET an der Funktion dürfte nur ein Superuser anlegen).
CREATE OR REPLACE FUNCTION podo_promo_redemption_count(p_code uuid) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  prev text := coalesce(current_setting('app.platform_read', true), '');
  n integer;
BEGIN
  PERFORM set_config('app.platform_read', 'on', true);
  SELECT count(*) INTO n FROM public.promo_redemptions WHERE code_id = p_code;
  PERFORM set_config('app.platform_read', prev, true);
  RETURN n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_promo_redemption_count(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Wie 0040, aber die Obergrenze zählt über alle Praxen (unter RLS sähe die einlösende Praxis nur sich selbst)
CREATE OR REPLACE FUNCTION podo_promo_redemption_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  c promo_codes%ROWTYPE;
BEGIN
  SELECT * INTO c FROM promo_codes WHERE id = NEW.code_id FOR UPDATE;
  IF NOT FOUND OR NOT c.active OR (c.valid_until IS NOT NULL AND c.valid_until <= now()) THEN
    RAISE EXCEPTION 'promo_code_unavailable';
  END IF;
  IF c.max_redemptions IS NOT NULL AND podo_promo_redemption_count(NEW.code_id) >= c.max_redemptions THEN
    RAISE EXCEPTION 'promo_code_unavailable';
  END IF;
  RETURN NEW;
END $$;
