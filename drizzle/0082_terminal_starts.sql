-- Idempotent. Alle Starts der Kartenzahlung am Terminal je Rechnung (src/server/card-payments.ts), neuester zuletzt.
-- checkout_ref kannte nur den letzten Vorgang: Ein Zahlungslink oder ein neuer Start verdrängte den vorigen, eine später
-- doch bezahlte Karte fand ihre Rechnung nicht mehr. Ältere Rechnungen behalten ihren Vermerk in checkout_ref.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "terminal_refs" text[] DEFAULT '{}'::text[] NOT NULL;
