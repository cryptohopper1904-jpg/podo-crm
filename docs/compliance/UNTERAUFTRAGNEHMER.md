# Unterauftragnehmer / AVV-Kette

> Interne Arbeitsliste. Veröffentlicht wird `docs/legal/UNTERAUFTRAGNEHMER.md` (Website: `/unterauftragnehmer`).
> TODO (Betreiber): Anbieter des Plattform-Versands (`SMTP_URL` in `deploy/.env`) mit Sitz, Standort und AVV dort eintragen,
> BEVOR Praxis- oder Vertriebs-E-Mails darüber versendet werden (Datenschutzerklärung Abschnitt 6a/7 verweist auf die Liste).

| Dienst | Zweck | Standort | AVV | Hinweis |
|---|---|---|---|---|
| Hoster (eigener Server) | Betrieb | DE | **abschließen** | § 203-Verpflichtung |
| lexoffice / Lexware | Buchhaltung | DE | über Lexware | keine Gesundheitsdaten übertragen |
| SumUp | Kartenzahlung | EU | Händlervertrag | nur Betrag/Referenz |
| Doctolib | Online-Termine | EU/DE | über Doctolib | Partner-API beantragen |
| Google Business Profile | Bewertungen | USA (DPF) | Google-Bedingungen | keine Gesundheitsdaten in Antworten |
| WhatsApp Business (über BSP, z. B. 360dialog) | Organisatorische Nachrichten | EU/USA | **abschließen** | nur mit Einwilligung, keine Befunde |
| SMS (z. B. seven.io, sipgate) | Erinnerungen | DE | **abschließen** | |
| KI/LLM (z. B. Mistral EU, Azure OpenAI EU) | Sprachbericht, Antwortvorschläge | EU | **Pflicht + Zero Data Retention** | vorher kein Echtbetrieb |
| Transkription | Sprachbericht | EU/selbst gehostet | **Pflicht** | Alternative: Whisper selbst hosten |
| KI-Telefon (Vapi/Retell/Fonio/sipgate) | Anrufannahme | prüfen | **Pflicht** | AI-Act-Hinweis zu Beginn |
