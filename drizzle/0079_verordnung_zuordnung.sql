-- Behandlung nachträglich einer Verordnung zuordnen (Prüfung Verordnungsablauf). Idempotent.
--
-- 1. record_prescription_links – Zuordnung einer OHNE Verordnung gespeicherten Behandlung zu einer Verordnung derselben
--    Person, mit Begründung, Person und Zeitpunkt. Der Behandlungseintrag und seine Hash-Kette bleiben unverändert
--    (treatment_records.prescription_id bleibt leer). Je Eintrag höchstens eine Zuordnung, append-only.
-- 2. podo_treatment_signature_check – die Unterschrift gehört zur Verordnung des Eintrags ODER seiner Zuordnung.
--
-- Verweise nur innerhalb der Praxis (podo_fk_same_org, podo_user_in_org), RLS + FORCE wie alle Praxis-Tabellen.
CREATE TABLE IF NOT EXISTS "record_prescription_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"prescription_id" uuid NOT NULL,
	"note" text NOT NULL,
	"frequency_deviation" jsonb,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'record_prescription_links_organization_id_organizations_id_fk') THEN
    ALTER TABLE "record_prescription_links" ADD CONSTRAINT "record_prescription_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'record_prescription_links_record_id_treatment_records_id_fk') THEN
    ALTER TABLE "record_prescription_links" ADD CONSTRAINT "record_prescription_links_record_id_treatment_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."treatment_records"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'record_prescription_links_patient_id_patients_id_fk') THEN
    ALTER TABLE "record_prescription_links" ADD CONSTRAINT "record_prescription_links_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'record_prescription_links_prescription_id_prescriptions_id_fk') THEN
    ALTER TABLE "record_prescription_links" ADD CONSTRAINT "record_prescription_links_prescription_id_prescriptions_id_fk" FOREIGN KEY ("prescription_id") REFERENCES "public"."prescriptions"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'record_prescription_links_created_by_users_id_fk') THEN
    ALTER TABLE "record_prescription_links" ADD CONSTRAINT "record_prescription_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'record_prescription_links_note_check') THEN
    ALTER TABLE "record_prescription_links" ADD CONSTRAINT "record_prescription_links_note_check" CHECK (char_length(btrim("note")) BETWEEN 5 AND 500);
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "record_prescription_links_record" ON "record_prescription_links" USING btree ("record_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "record_prescription_links_org_prescription" ON "record_prescription_links" USING btree ("organization_id","prescription_id");
--> statement-breakpoint
ALTER TABLE "record_prescription_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "record_prescription_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "record_prescription_links";
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "record_prescription_links"
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Nur Einträge ohne eigene Verordnung, gleiche Person, und nur auf Verordnungen, die noch nicht abrechnungsreif,
-- abgerechnet oder storniert sind (deren Beträge stehen fest).
CREATE OR REPLACE FUNCTION podo_record_prescription_link_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r_patient uuid; r_prescription uuid; v_patient uuid; v_status text;
BEGIN
  SELECT t.patient_id, t.prescription_id INTO r_patient, r_prescription
    FROM treatment_records t WHERE t.id = NEW.record_id AND t.organization_id = NEW.organization_id;
  SELECT p.patient_id, p.status::text INTO v_patient, v_status
    FROM prescriptions p WHERE p.id = NEW.prescription_id AND p.organization_id = NEW.organization_id;
  IF r_patient IS DISTINCT FROM NEW.patient_id OR v_patient IS DISTINCT FROM NEW.patient_id THEN
    RAISE EXCEPTION 'Behandlung und Verordnung gehören nicht zur selben Person.' USING ERRCODE = 'P0001';
  END IF;
  IF r_prescription IS NOT NULL THEN
    RAISE EXCEPTION 'Die Behandlung ist schon auf eine Verordnung gebucht.' USING ERRCODE = 'P0001';
  END IF;
  IF v_status NOT IN ('open', 'active', 'expired') THEN
    RAISE EXCEPTION 'Auf diese Verordnung kann keine Behandlung mehr gebucht werden.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_record_prescription_link_check() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_prescription_links_match ON record_prescription_links;
--> statement-breakpoint
CREATE TRIGGER record_prescription_links_match BEFORE INSERT ON record_prescription_links
  FOR EACH ROW EXECUTE FUNCTION podo_record_prescription_link_check();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION podo_record_prescription_link_immutable() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Die Zuordnung einer Behandlung zu einer Verordnung ist unveränderbar.' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_record_prescription_link_immutable() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_prescription_links_immutable ON record_prescription_links;
--> statement-breakpoint
CREATE TRIGGER record_prescription_links_immutable BEFORE UPDATE OR DELETE ON record_prescription_links
  FOR EACH ROW EXECUTE FUNCTION podo_record_prescription_link_immutable();
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_prescription_links_no_truncate ON record_prescription_links;
--> statement-breakpoint
CREATE TRIGGER record_prescription_links_no_truncate BEFORE TRUNCATE ON record_prescription_links
  FOR EACH STATEMENT EXECUTE FUNCTION podo_record_prescription_link_immutable();
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_prescription_links_fk_same_org ON record_prescription_links;
--> statement-breakpoint
CREATE TRIGGER record_prescription_links_fk_same_org BEFORE INSERT OR UPDATE OF record_id, patient_id, prescription_id, organization_id ON record_prescription_links
  FOR EACH ROW EXECUTE FUNCTION podo_fk_same_org('record_id', 'treatment_records', 'patient_id', 'patients', 'prescription_id', 'prescriptions');
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_prescription_links_user_in_org ON record_prescription_links;
--> statement-breakpoint
CREATE TRIGGER record_prescription_links_user_in_org BEFORE INSERT OR UPDATE OF created_by, organization_id ON record_prescription_links
  FOR EACH ROW EXECUTE FUNCTION podo_user_in_org('created_by', 'actor');
--> statement-breakpoint
-- Unterschrift: Verordnung des Eintrags, sonst die nachträglich zugeordnete (sonst unverändert wie 0064)
CREATE OR REPLACE FUNCTION podo_treatment_signature_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r_patient uuid; r_prescription uuid; ok boolean;
BEGIN
  SELECT true, t.patient_id, coalesce(t.prescription_id, l.prescription_id) INTO ok, r_patient, r_prescription
    FROM treatment_records t
    LEFT JOIN record_prescription_links l ON l.record_id = t.id AND l.organization_id = t.organization_id
    WHERE t.id = NEW.record_id AND t.organization_id = NEW.organization_id;
  IF ok IS NOT TRUE OR r_patient IS DISTINCT FROM NEW.patient_id OR r_prescription IS DISTINCT FROM NEW.prescription_id THEN
    RAISE EXCEPTION 'Unterschrift passt nicht zum Behandlungseintrag.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_treatment_signature_check() FROM PUBLIC;
--> statement-breakpoint
COMMENT ON TABLE record_prescription_links IS
  'Nachträgliche Zuordnung einer ohne Verordnung gespeicherten Behandlung zu einer Verordnung (append-only, Migration 0079).';
--> statement-breakpoint
-- 3. prescription_changes – Berichtigungen, Storno und Rücknahme einer Verordnung mit altem und neuem Wert je Angabe,
--    Begründung, Person und Zeitpunkt. Append-only: Die Verordnung selbst zeigt nur den neuen Stand. Das Protokoll
--    (audit_log) enthält weiter nur Feldnamen. Gelöscht wird nur mit der Person (podo_delete_patient) bzw. der Praxis.
CREATE TABLE IF NOT EXISTS "prescription_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"prescription_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"values" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"doctor_changed_on" date,
	"typo" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescription_changes_organization_id_organizations_id_fk') THEN
    ALTER TABLE "prescription_changes" ADD CONSTRAINT "prescription_changes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescription_changes_prescription_id_prescriptions_id_fk') THEN
    ALTER TABLE "prescription_changes" ADD CONSTRAINT "prescription_changes_prescription_id_prescriptions_id_fk" FOREIGN KEY ("prescription_id") REFERENCES "public"."prescriptions"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescription_changes_patient_id_patients_id_fk') THEN
    ALTER TABLE "prescription_changes" ADD CONSTRAINT "prescription_changes_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescription_changes_created_by_users_id_fk') THEN
    ALTER TABLE "prescription_changes" ADD CONSTRAINT "prescription_changes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
  -- Begründung Pflicht bei Berichtigung und Rücknahme; Storno ohne Behandlung und Verordnungsart dürfen ohne
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescription_changes_check') THEN
    ALTER TABLE "prescription_changes" ADD CONSTRAINT "prescription_changes_check" CHECK (
      kind IN ('correction', 'billing_details', 'cancel', 'restore')
      AND jsonb_typeof("values") = 'array'
      AND (note IS NULL OR char_length(btrim(note)) BETWEEN 1 AND 500)
      AND (kind NOT IN ('correction', 'restore') OR (note IS NOT NULL AND char_length(btrim(note)) >= 5))
      AND (kind NOT IN ('correction', 'billing_details') OR jsonb_array_length("values") > 0));
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prescription_changes_org_prescription" ON "prescription_changes" USING btree ("organization_id","prescription_id");
--> statement-breakpoint
ALTER TABLE "prescription_changes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "prescription_changes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "prescription_changes";
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "prescription_changes"
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION podo_prescription_change_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM prescriptions p
                    WHERE p.id = NEW.prescription_id AND p.organization_id = NEW.organization_id AND p.patient_id = NEW.patient_id) THEN
      RAISE EXCEPTION 'Änderungsvermerk passt nicht zur Verordnung.' USING ERRCODE = 'P0001';
    END IF;
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' THEN
    IF podo_owner_delete_allowed(TG_RELID, OLD.patient_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'Der Änderungsvermerk einer Verordnung ist unveränderbar.' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_prescription_change_guard() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prescription_changes_guard ON prescription_changes;
--> statement-breakpoint
CREATE TRIGGER prescription_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON prescription_changes
  FOR EACH ROW EXECUTE FUNCTION podo_prescription_change_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS prescription_changes_no_truncate ON prescription_changes;
--> statement-breakpoint
CREATE TRIGGER prescription_changes_no_truncate BEFORE TRUNCATE ON prescription_changes
  FOR EACH STATEMENT EXECUTE FUNCTION podo_prescription_change_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS prescription_changes_fk_same_org ON prescription_changes;
--> statement-breakpoint
CREATE TRIGGER prescription_changes_fk_same_org BEFORE INSERT OR UPDATE OF prescription_id, patient_id, organization_id ON prescription_changes
  FOR EACH ROW EXECUTE FUNCTION podo_fk_same_org('prescription_id', 'prescriptions', 'patient_id', 'patients');
--> statement-breakpoint
DROP TRIGGER IF EXISTS prescription_changes_user_in_org ON prescription_changes;
--> statement-breakpoint
CREATE TRIGGER prescription_changes_user_in_org BEFORE INSERT OR UPDATE OF created_by, organization_id ON prescription_changes
  FOR EACH ROW EXECUTE FUNCTION podo_user_in_org('created_by', 'actor');
--> statement-breakpoint
COMMENT ON TABLE prescription_changes IS
  'Berichtigung, Storno und Rücknahme einer Verordnung mit altem und neuem Wert (append-only, Migration 0079).';
--> statement-breakpoint
-- 4. Einmal abgerechnete Verordnung (billed_at gesetzt oder Korrekturvermerk): weiter nur „Korrektur nötig“,
--    „abrechnungsreif“ und „abgerechnet“ – kein Storno, keine Wiederaufnahme. Sonst ließe sich die Behandlung nach der
--    Kassenabrechnung ein zweites Mal privat abrechnen. Angaben ändern sich nur im Status „Korrektur nötig“.
--    Ergänzt podo_prescription_billed_lock (unverändert).
CREATE OR REPLACE FUNCTION podo_prescription_rebill_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  k text;
  o jsonb;
  n jsonb;
BEGIN
  IF OLD.billed_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM prescription_corrections pc WHERE pc.prescription_id = OLD.id AND pc.organization_id = OLD.organization_id) THEN
    RETURN NEW;
  END IF;
  IF OLD.billed_at IS NOT NULL AND NEW.billed_at IS NULL THEN
    RAISE EXCEPTION 'Die Verordnung war schon abgerechnet – der Zeitpunkt der Abrechnung bleibt.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('billed', 'correction_needed', 'billing_ready') THEN
    RAISE EXCEPTION 'Die Verordnung war schon abgerechnet – weiter nur über „Korrektur nötig“ und einen Abrechnungslauf.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status NOT IN ('billed', 'correction_needed') THEN
    o := to_jsonb(OLD);
    n := to_jsonb(NEW);
    FOREACH k IN ARRAY ARRAY['patient_id', 'issued_at', 'doctor_name', 'doctor_lanr', 'doctor_bsnr', 'diagnosis_group', 'icd10', 'icd10_second',
                             'diagnosis_text', 'leitsymptomatik', 'leitsymptomatik_text', 'remedy', 'units', 'positions', 'frequency_per_week', 'home_visit',
                             'urgent', 'insurer_ik', 'insurance_number', 'insured_status', 'accident', 'bvg', 'doctor_signed', 'scan_media_id'] LOOP
      IF (n->k) IS DISTINCT FROM (o->k) THEN
        RAISE EXCEPTION 'Die Verordnung war schon abgerechnet – Angaben nur im Status „Korrektur nötig“ ändern.' USING ERRCODE = 'check_violation';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_prescription_rebill_guard() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prescriptions_rebill_guard ON prescriptions;
--> statement-breakpoint
CREATE TRIGGER prescriptions_rebill_guard BEFORE UPDATE ON prescriptions
  FOR EACH ROW EXECUTE FUNCTION podo_prescription_rebill_guard();
