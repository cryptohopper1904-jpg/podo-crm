-- Sicherheitsprüfung (zweite Runde, KI-typische Fehler + AppSec). Idempotent.
--
-- 1) Kalender-Abo-Link (ausgehender iCal-Feed): Zufallskomponente je Person. Der Link enthält einen HMAC über
--    Benutzer-ID UND diesen Wert – „Link neu erzeugen“ ersetzt ihn, der alte Link ist sofort wertlos; NULL = kein Feed.
--    Bestehende Links (HMAC nur über die Benutzer-ID, ohne Ablauf und ohne Widerruf) gelten ab jetzt nicht mehr:
--    jede Person erzeugt den Link einmal neu (Einstellungen → Schnittstellen).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "calendar_feed_nonce" text;
--> statement-breakpoint

-- 2) Einladungen ins Team: Eine Mitgliedschaft ist „ausstehend“ (invite_pending), bis die Person sie bestätigt –
--    bestehende Konten ausdrücklich nach der Anmeldung, für die Einladung neu angelegte Konten (invite_auto) mit der
--    ersten Anmeldung und dem eigenen Passwort. Ausstehend heißt immer: nicht aktiv (kein Zugriff, kein Praxis-Wechsel, kein Kalender-Feed).
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_pending" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_auto" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT IF EXISTS "memberships_invite_not_active";
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_invite_not_active" CHECK (NOT ("invite_pending" AND "active"));
--> statement-breakpoint

--    Startpasswort: Ein für die Einladung neu angelegtes Konto hat zunächst ein Passwort, das die einladende Praxis kennt.
--    Solange must_change_password gesetzt ist, gibt es keinen Praxiszugriff und keine Einladung kann angenommen werden –
--    die Person legt zuerst ein eigenes Passwort fest. Bestehende Konten sind nicht betroffen (Standard false).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "must_change_password" boolean NOT NULL DEFAULT false;
--> statement-breakpoint

-- 3) Abo-/Tariffelder der Praxis schützen: Die App-Rolle darf die eigene Zeile in organizations ändern (Stammdaten,
--    Einstellungen – Migration 0069). Tarif, Abo-Status, Fristen, Plätze, Stripe-Zuordnung und die reservierten
--    Schlüssel in settings (Zusatzmodule, Kündigungs-/Löschzustand, Aktionscode-Merker) dürfen sich dabei NICHT ändern,
--    außer die Transaktion hat app.billing_write = 'on' gesetzt (Helfer withBillingWrite, src/db/index.ts – nur
--    Abrechnung, Plattform-Konsole, Aktionscodes, Kündigung, Nur-Lesen-Ablauf). Der Tabellen-Eigentümer (Migrationen,
--    Löschlauf, Wartung) ist ausgenommen. Schutz gegen Programmierfehler in Praxis-Formularen (z. B. ein Feld zu viel
--    im UPDATE) – keine Grenze gegen SQL-Injection (die App-Rolle kann die Einstellung selbst setzen, wie app.org_id).
CREATE OR REPLACE FUNCTION podo_org_billing_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  k text;
  reserved CONSTANT text[] := ARRAY[
    'voiceAddon', 'websiteAddon', 'readonlyExpiry', 'deletionReason', 'promoReturnFree', 'purgeStartedAt',
    'billingCancelAtPeriodEnd', 'billingCancelReason', 'billingCancelMarks', 'billingCancelError', 'billingLastEventAt',
    'demo'
  ];
BEGIN
  IF coalesce(current_setting('app.billing_write', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF pg_has_role(current_user, (SELECT c.relowner FROM pg_class c WHERE c.oid = TG_RELID), 'USAGE') THEN
    RETURN NEW;
  END IF;
  IF NEW.plan IS DISTINCT FROM OLD.plan
     OR NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.current_period_end IS DISTINCT FROM OLD.current_period_end
     OR NEW.past_due_since IS DISTINCT FROM OLD.past_due_since
     OR NEW.seats IS DISTINCT FROM OLD.seats
     OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id
     OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id THEN
    RAISE EXCEPTION 'podo_billing_guard: Tarif- und Abo-Felder der Praxis sind geschützt'
      USING ERRCODE = '42501', HINT = 'Nur über withBillingWrite (Abrechnung, Plattform-Konsole) änderbar.';
  END IF;
  IF NEW.settings IS DISTINCT FROM OLD.settings THEN
    FOREACH k IN ARRAY reserved LOOP
      IF (coalesce(NEW.settings, '{}'::jsonb) -> k) IS DISTINCT FROM (coalesce(OLD.settings, '{}'::jsonb) -> k) THEN
        RAISE EXCEPTION 'podo_billing_guard: Einstellung % der Praxis ist geschützt', k
          USING ERRCODE = '42501', HINT = 'Nur über withBillingWrite (Abrechnung, Plattform-Konsole) änderbar.';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_org_billing_guard() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS organizations_billing_guard ON "organizations";
--> statement-breakpoint
CREATE TRIGGER organizations_billing_guard BEFORE UPDATE ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION podo_org_billing_guard();
