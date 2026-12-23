-- Praxis-Alltag: eigene Textbausteine für die Behandlungsdokumentation, Index für offene Aufgaben.
--
-- 1. doc_snippets: Textbausteine der Praxis (Titel, Text, optional Zielfeld der Doku). PodoHero liefert KEINE
--    medizinischen Texte mit – die Tabelle ist nach der Migration leer. Kein Bezug zu Patient:innen oder Benutzern
--    (keine Fremdschlüssel außer der Praxis) → keine zusätzlichen Praxis-Abgleich-Trigger nötig.
--    RLS + FORCE (USING + WITH CHECK auf app.org_id) nach dem Muster der übrigen Mandanten-Tabellen.
-- 2. tasks: Teilindex für die offenen Aufgaben auf „Heute“ (Tabelle und RLS bestehen seit 0000/0001).
-- Idempotent: IF NOT EXISTS, Constraints nur wenn fehlend, DROP POLICY IF EXISTS.
CREATE TABLE IF NOT EXISTS "doc_snippets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"field" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'doc_snippets_organization_id_organizations_id_fk') THEN
    ALTER TABLE "doc_snippets" ADD CONSTRAINT "doc_snippets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'doc_snippets_title_len') THEN
    ALTER TABLE "doc_snippets" ADD CONSTRAINT "doc_snippets_title_len" CHECK (char_length(btrim("title")) BETWEEN 1 AND 80);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'doc_snippets_body_len') THEN
    ALTER TABLE "doc_snippets" ADD CONSTRAINT "doc_snippets_body_len" CHECK (char_length(btrim("body")) BETWEEN 1 AND 2000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'doc_snippets_field_known') THEN
    ALTER TABLE "doc_snippets" ADD CONSTRAINT "doc_snippets_field_known" CHECK ("field" IS NULL OR "field" IN ('findings', 'servicesText', 'material', 'reaction', 'recommendation'));
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doc_snippets_org_title" ON "doc_snippets" USING btree ("organization_id", "title");
--> statement-breakpoint
ALTER TABLE "doc_snippets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "doc_snippets" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "doc_snippets";
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "doc_snippets"
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_org_open" ON "tasks" USING btree ("organization_id", "due_at") WHERE "done_at" IS NULL;

--> statement-breakpoint
-- Selbst angelegte Aufgaben (kind 'manual'): Titel höchstens 140 Zeichen. Automatisch erzeugte Hygiene-Aufgaben sind
-- ausgenommen, ihr Titel enthält Gerätename und Seriennummer und kann länger sein. NOT VALID: Altbestand bleibt unberührt.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tasks_manual_title_len') THEN
    ALTER TABLE "tasks" ADD CONSTRAINT "tasks_manual_title_len" CHECK ("kind" <> 'manual' OR char_length("title") <= 140) NOT VALID;
  END IF;
END $$;
