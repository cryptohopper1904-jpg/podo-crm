-- 0072: Kontaktformular der Website (/kontakt) – Verlaufseintrag „inquiry“ (Anfrage einer Praxis) im Vertriebstool.
-- Die Anfrage wird als Lead mit Quelle „Kontaktformular Website“ gespeichert (src/server/kontakt.ts); im Verlauf steht
-- der Wunsch (Testzugang, Vorführung, Rückruf). Keine neue Tabelle, keine neue Spalte: nur der CHECK der Verlaufsarten
-- wird erweitert. Idempotent (DROP IF EXISTS + ADD), die bisherige App-Version schreibt weiter nur die alten Arten.
ALTER TABLE sales_lead_events DROP CONSTRAINT IF EXISTS sales_lead_events_kind_check;--> statement-breakpoint
ALTER TABLE sales_lead_events ADD CONSTRAINT sales_lead_events_kind_check CHECK (kind IN ('note', 'status', 'reply', 'campaign', 'consent', 'letter', 'inquiry'));
