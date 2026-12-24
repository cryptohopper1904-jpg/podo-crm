-- E-Mail-Bestätigung vor Annahme einer Einladung; Tageskontingent des Plattform-Mailservers. Idempotent.
--
-- 1) users.email_verified_at: Wer eine Einladung einer Praxis annimmt, muss nachgewiesen haben, dass ihm die eingeladene
--    Adresse gehört (sonst könnte jemand mit einem selbst registrierten Konto auf eine fremde Adresse deren Einladungen
--    übernehmen). NULL = nicht bestätigt. Alle Konten, die es beim Anlegen der Spalte schon gibt, gelten als bestätigt
--    (bisher gab es keine Selbstregistrierung) – außer Konten mit dem Startpasswort einer Praxis: Für deren eigene
--    Einladung ist keine Bestätigung nötig (invite_auto). Nur beim Anlegen der Spalte, nicht bei erneutem Einspielen.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'email_verified_at'
  ) THEN
    ALTER TABLE public.users ADD COLUMN email_verified_at timestamptz;
    UPDATE public.users SET email_verified_at = now() WHERE NOT must_change_password;
  END IF;
END $$;
--> statement-breakpoint

--    Einmal-Links: nur der sha256 des Tokens, 30 Minuten gültig. Kein Praxisbezug, keine RLS (wie password_resets).
CREATE TABLE IF NOT EXISTS "email_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_verifications_token" ON "email_verifications" USING btree ("token_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_verifications_user" ON "email_verifications" USING btree ("user_id");
--> statement-breakpoint

-- 2) Tageskontingent des Plattform-Mailservers (Testphase/Kostenlos-Tarif) dauerhaft zählen statt nur im Arbeitsspeicher.
--    Je Praxis, Berliner Kalendertag und Kontingent eine Zeile; keine Empfänger, keine Inhalte.
CREATE TABLE IF NOT EXISTS "mail_relay_counters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
	"day" date NOT NULL,
	"quota" text NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mail_relay_counters_day" ON "mail_relay_counters" USING btree ("organization_id","day","quota");
--> statement-breakpoint
ALTER TABLE "mail_relay_counters" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_relay_counters" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "mail_relay_counters";
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "mail_relay_counters"
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
