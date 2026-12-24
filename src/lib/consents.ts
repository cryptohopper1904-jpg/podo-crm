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
export const RECALL_CONSENT_VERSION = "folgetermine-2026-12-b";
export const RECALL_CONSENT_TEXT =
  "Hinweise auf fällige Folgetermine: Die Praxis darf mich anschreiben, wenn mein letzter Termin länger zurückliegt und noch kein neuer vereinbart ist – auf den Wegen, denen ich zugestimmt habe. Freiwillig, jederzeit widerrufbar.";

/** Wortlaut, der beim Erfassen in der Akte vorgelesen bzw. gezeigt wird (nur wo er vom Kurznamen abweicht) */
export const CONSENT_TEXTS: Record<string, string> = { recall_notices: RECALL_CONSENT_TEXT };

/** Textversion einer Einwilligung; `fallback` für alle Arten ohne eigene Version */
export const consentVersion = (type: string, fallback: string) => (type === "recall_notices" ? RECALL_CONSENT_VERSION : fallback);

type ConsentRow = { type: string; granted: boolean; recordedAt: Date | string; via: string | null };

/**
 * Bis 12/2026 speicherte der Online-Anamnesebogen jedes leere Kästchen als „nein“ (via „online-anamnese“). Diese Einträge
 * bleiben stehen und gelten weiter (kein Versand), sind aber keine ausdrückliche Ablehnung. Je Art: der letzte Stand ohne
 * solche Einträge am Ende (`before`) und ob welche folgten (`emptyBox`).
 */
function consentHistory(rows: ConsentRow[]) {
  const byType = Map.groupBy(rows, (r) => r.type);
  return [...byType].map(([type, list]) => {
    const sorted = [...list].sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime() || Number(b.granted) - Number(a.granted));
    let emptyBox = false;
    while (sorted.length && !sorted.at(-1)!.granted && sorted.at(-1)!.via === "online-anamnese") {
      sorted.pop();
      emptyBox = true;
    }
    return { type, before: sorted.at(-1) ?? null, emptyBox };
  });
}

/** Arten mit ausdrücklichem Nein – dort soll die Praxis nicht nachfragen */
export const declinedConsents = (rows: ConsentRow[]): Set<string> => new Set(consentHistory(rows).filter((h) => h.before && !h.before.granted).map((h) => h.type));

/** Arten mit „ja“, auf das nur ein leeres Kästchen im Online-Bogen folgte (möglicher ungewollter Widerruf) */
export const silentWithdrawals = (rows: ConsentRow[]): string[] => consentHistory(rows).filter((h) => h.emptyBox && h.before?.granted).map((h) => h.type);
