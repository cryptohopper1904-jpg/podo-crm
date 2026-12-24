-- Idempotent (IF NOT EXISTS / OR REPLACE) – darf bei Umnummerierung erneut laufen.
--
-- 1) Doppelt abgeschickte Formulare (src/server/form-request.ts): Vor jeder Buchung mit Formular-Kennung wird im Protokoll
--    nach dieser Kennung gesucht. Teilindex nur über die wenigen Einträge mit Kennung, damit die Suche nicht alle
--    Protokolleinträge der Praxis liest. (Die Kennung selbst steht nicht im Index: Unter RLS wertet PostgreSQL „->>“ erst
--    nach der Policy aus und könnte sie dort nicht nutzen – Praxis, Aktion und Zeitraum grenzen genug ein.)
CREATE INDEX IF NOT EXISTS audit_org_request ON audit_log (organization_id, action, at) WHERE (meta ->> 'requestId') IS NOT NULL;
