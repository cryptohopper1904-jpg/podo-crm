/** Einwilligungen, die in der Akte verwaltet werden (versioniert, nur anhängend gespeichert). */
export const CONSENT_LABELS: Record<string, string> = {
  privacy_notice: "Datenschutzhinweise erhalten",
  photo_documentation: "Fotodokumentation (Behandlung)",
  photo_marketing: "Fotos für Werbung (anonymisiert)",
  email_reminders: "Terminerinnerung per E-Mail",
  sms_reminders: "Terminerinnerung per SMS",
  recall_notices: "Hinweise auf fällige Folgetermine",
  whatsapp: "Kontakt über WhatsApp (nur Organisatorisches)",
  marketing: "Newsletter / Angebote (§ 7 UWG)",
  review_request: "Bitte um Bewertung",
  ai_processing: "KI-Unterstützung (Sprachbericht, Antwortvorschlag)",
  call_recording: "Aufzeichnung von Telefonaten",
  no_show_terms: "Ausfallhonorar-Regelung akzeptiert",
};

/**
 * Eigene, freiwillige Einwilligung für die Rückholung. Wortlaut und Version gehören zusammen: Bei jeder inhaltlichen
 * Änderung die Version erhöhen – sie wird je Einwilligung gespeichert. (Entwurf, anwaltliche Prüfung steht aus.)
 */
export const RECALL_CONSENT_VERSION = "folgetermine-2026-12";
export const RECALL_CONSENT_TEXT =
  "Hinweise auf fällige Folgetermine: Die Praxis darf mich anschreiben, wenn mein letzter Termin länger zurückliegt und noch kein neuer vereinbart ist – auf den Wegen, denen ich zugestimmt habe (E-Mail, SMS oder WhatsApp).";

/** Wortlaut, der beim Erfassen in der Akte vorgelesen bzw. gezeigt wird (nur wo er vom Kurznamen abweicht) */
export const CONSENT_TEXTS: Record<string, string> = { recall_notices: RECALL_CONSENT_TEXT };

/** Textversion einer Einwilligung; `fallback` für alle Arten ohne eigene Version */
export const consentVersion = (type: string, fallback: string) => (type === "recall_notices" ? RECALL_CONSENT_VERSION : fallback);
