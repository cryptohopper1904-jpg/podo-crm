-- Idempotent (IF NOT EXISTS / OR REPLACE) – darf bei Umnummerierung erneut laufen.
--
-- 1) Doppelt abgeschickte Formulare (src/server/form-request.ts): Vor jeder Buchung mit Formular-Kennung wird im Protokoll
--    nach dieser Kennung gesucht. Teilindex nur über die wenigen Einträge mit Kennung, damit die Suche nicht alle
--    Protokolleinträge der Praxis liest. (Die Kennung selbst steht nicht im Index: Unter RLS wertet PostgreSQL „->>“ erst
--    nach der Policy aus und könnte sie dort nicht nutzen – Praxis, Aktion und Zeitraum grenzen genug ein.)
CREATE INDEX IF NOT EXISTS audit_org_request ON audit_log (organization_id, action, at) WHERE (meta ->> 'requestId') IS NOT NULL;
--> statement-breakpoint
-- 2) Verfallene Verordnung wieder aufnehmen: Begründung als Vermerk „reopen“ in prescription_changes (append-only, 0079) statt
--    im Protokoll und statt in prescriptions.reopen_note, das beim nächsten Mal überschrieben würde. Begründung ist Pflicht.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescription_changes_check' AND conrelid = 'public.prescription_changes'::regclass
                    AND pg_get_constraintdef(oid) LIKE '%''reopen''%') THEN
    ALTER TABLE "prescription_changes" DROP CONSTRAINT IF EXISTS "prescription_changes_check", ADD CONSTRAINT "prescription_changes_check" CHECK (
      kind IN ('correction', 'billing_details', 'cancel', 'restore', 'reopen')
      AND jsonb_typeof("values") = 'array'
      AND (note IS NULL OR char_length(btrim(note)) BETWEEN 1 AND 500)
      AND (kind NOT IN ('correction', 'restore', 'reopen') OR (note IS NOT NULL AND char_length(btrim(note)) >= 5))
      AND (kind NOT IN ('correction', 'billing_details') OR jsonb_array_length("values") > 0));
  END IF;
END $$;
--> statement-breakpoint
-- 3) podo_fk_same_org (0054, zuletzt 0057) – nur der Lookup geändert: Passt die Statistik nicht zur Tabelle (viele kleine
--    Praxen, eine stark gewachsene, z. B. während des Imports), hielt der Planer jeden Index mit organization_id für gleich
--    gut und nahm z. B. invoices_org_issued: je Zeile alle Belege der Praxis, zusammen quadratisch. Mit „ORDER BY id“ und
--    enable_sort = off (nur in dieser Funktion) bleiben Zugriffswege, die nach id geordnet sind (…_org_id, …_pkey).
--    Rechte (REVOKE … FROM PUBLIC) bleiben bei CREATE OR REPLACE erhalten.
CREATE OR REPLACE FUNCTION podo_fk_same_org() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  SET enable_sort = off
AS $$
DECLARE
  new_row jsonb := to_jsonb(NEW);
  old_row jsonb;
  i int := 0;
  col text;
  tbl text;
  ref text;
  found_ref uuid;
  label text;
  prev_org text;
  ctx_set boolean := false;
BEGIN
  IF NEW.organization_id IS NULL THEN
    RETURN NEW; -- NOT NULL der Spalte greift
  END IF;
  IF TG_OP = 'UPDATE' THEN
    old_row := to_jsonb(OLD);
  END IF;
  prev_org := coalesce(current_setting('app.org_id', true), '');
  WHILE i + 1 < TG_NARGS LOOP
    col := TG_ARGV[i];
    tbl := TG_ARGV[i + 1];
    i := i + 2;
    -- Tippfehler/umbenannte Spalte in den Trigger-Argumenten: laut scheitern statt still nichts zu prüfen
    IF NOT (new_row ? col) THEN
      RAISE EXCEPTION 'podo_fk_same_org: Spalte %.% fehlt (Trigger-Argumente prüfen)', TG_TABLE_NAME, col;
    END IF;
    ref := new_row ->> col;
    CONTINUE WHEN ref IS NULL;
    CONTINUE WHEN TG_OP = 'UPDATE'
      AND ref IS NOT DISTINCT FROM (old_row ->> col)
      AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id;
    IF NOT ctx_set THEN
      -- Erst hier (vor dem ersten Lookup), nicht am Anfang: Schreibvorgänge ohne Lookup (NULL setzen, Verweis
      -- unverändert) brauchen keine Prüfung – z. B. ON DELETE SET NULL, ausgelöst aus einer anderen Praxis.
      -- Zeile für eine andere Praxis als den gesetzten Kontext: ohne Lookup ablehnen. Sonst wäre die Funktion (sie
      -- liest als Eigentümer im Kontext der NEUEN Zeile) ein Orakel „gehört Datensatz X zu Praxis Y?“ – die
      -- RLS-Prüfung (WITH CHECK) läuft erst nach den BEFORE-Triggern. Ohne Kontext (Owner-/Superuser-Wartung) wird
      -- normal geprüft.
      -- Leerer Kontext (AppSec L1): Für Tabellen mit erzwungenem RLS würde die Policy die Zeile ohnehin ablehnen – vorher
      -- aber verriete die Antwort (Trigger-Fehler vs. RLS-Fehler), ob der Verweis in der Zielpraxis existiert. Deshalb
      -- einheitlich ablehnen, außer für Rollen, die RLS umgehen (Superuser-Wartung). Tabellen ohne RLS (patient_links,
      -- promo_redemptions) bleiben wie bisher: dort ist dieser Trigger die einzige Prüfung. Betriebsannahme: Die App meldet
      -- sich direkt als ihre Rolle an (kein Superuser/BYPASSRLS, kein SET ROLE von einer solchen Anmelderolle aus) –
      -- in SECURITY DEFINER ist session_user die einzige sichtbare Identität des Aufrufers.
      IF prev_org = ''
         AND (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class c WHERE c.oid = TG_RELID)
         AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = session_user AND (r.rolsuper OR r.rolbypassrls)) THEN
        RAISE EXCEPTION 'Kein Praxis-Kontext gesetzt.' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF prev_org <> '' AND prev_org <> NEW.organization_id::text THEN
        RAISE EXCEPTION 'Zeile gehört nicht zur Praxis des aktuellen Kontexts.' USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- nur für die Abfragen dieser Funktion; Wert des Aufrufers am Ende wiederherstellen
      PERFORM set_config('app.org_id', NEW.organization_id::text, true);
      ctx_set := true;
    END IF;
    -- (organization_id, id): passt zum eindeutigen Index <tabelle>_org_id (Index-Only-Scan). „id zwischen X und X“ mit
    -- ORDER BY id statt „id = X“: s. Kopf dieses Abschnitts.
    EXECUTE format('SELECT t.id FROM public.%I t WHERE t.organization_id = $1 AND t.id >= $2 AND t.id <= $2 ORDER BY t.id LIMIT 1', tbl)
      INTO found_ref USING NEW.organization_id, ref::uuid;
    IF found_ref IS NULL THEN
      label := CASE tbl
        WHEN 'patients' THEN 'Patient:in'
        WHEN 'appointments' THEN 'Termin'
        WHEN 'invoices' THEN 'Rechnung'
        WHEN 'treatment_records' THEN 'Dokumentation'
        WHEN 'prescriptions' THEN 'Verordnung'
        WHEN 'services' THEN 'Leistung'
        WHEN 'billing_contacts' THEN 'Rechnungsempfänger:in'
        WHEN 'locations' THEN 'Standort'
        WHEN 'brace_episodes' THEN 'Spangen-Behandlung'
        WHEN 'vouchers' THEN 'Gutschein'
        WHEN 'devices' THEN 'Gerät'
        ELSE 'Verknüpfter Datensatz'
      END;
      RAISE EXCEPTION '% gehört nicht zu dieser Praxis.', label
        USING ERRCODE = 'foreign_key_violation',
              DETAIL = format('%s.%s → %s', TG_TABLE_NAME, col, tbl);
    END IF;
  END LOOP;
  IF ctx_set THEN
    PERFORM set_config('app.org_id', prev_org, true);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_fk_same_org() FROM PUBLIC;
--> statement-breakpoint
-- 4) Zugriffsprotokoll: IP-Adressen nach 2 Jahren entfernen (docs/compliance/LOESCHKONZEPT.md). Der Eintrag selbst bleibt
--    vollständig und unveränderbar. Eigene Trigger-Funktion statt einer Ausnahme in podo_forbid_change, das auch die
--    medizinische Dokumentation schützt. Erlaubt ist genau: Spalte ip → NULL, Eintrag älter als 2 Jahre, alle anderen
--    Spalten gleich, ausgeführt als Tabelleneigentümer (also über podo_audit_ip_retention).
CREATE OR REPLACE FUNCTION podo_audit_log_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.ip IS NOT NULL AND NEW.ip IS NULL AND OLD.at < now() - interval '2 years'
       AND to_jsonb(NEW) - 'ip' = to_jsonb(OLD) - 'ip'
       AND current_user = (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = TG_RELID) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Das Zugriffsprotokoll ist unveränderbar.' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_audit_log_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION podo_audit_log_guard();
--> statement-breakpoint
-- RLS ist erzwungen, gilt also auch für den Eigentümer: Er sieht und ändert ohne Praxis-Kontext nur die alten Einträge.
-- Die App-Rolle ist nie Eigentümerin (Muster owner_read, 0022).
DROP POLICY IF EXISTS audit_retention_read ON audit_log;
--> statement-breakpoint
CREATE POLICY audit_retention_read ON audit_log FOR SELECT
  USING (at < now() - interval '2 years' AND current_user = (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = 'public.audit_log'::regclass));
--> statement-breakpoint
DROP POLICY IF EXISTS audit_retention_update ON audit_log;
--> statement-breakpoint
CREATE POLICY audit_retention_update ON audit_log FOR UPDATE
  USING (at < now() - interval '2 years' AND current_user = (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = 'public.audit_log'::regclass))
  WITH CHECK (ip IS NULL);
--> statement-breakpoint
-- Täglich über /api/cron/aufbewahrung; ohne Parameter, liefert nur die Anzahl. EXECUTE für die App-Rolle: scripts/migrate.ts
CREATE OR REPLACE FUNCTION podo_audit_ip_retention() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE n integer;
BEGIN
  UPDATE audit_log SET ip = NULL WHERE ip IS NOT NULL AND at < now() - interval '2 years';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION podo_audit_ip_retention() FROM PUBLIC;
