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
