/** Anzeige-Metadaten der Schnittstellen für die Einstellungen (Felder, Hinweise, Datenschutz). */
import { KIM_CONNECTION_PROVIDER } from "./kim/provider";
import type { ProviderId } from "./types";

export interface ProviderField {
  name: string;
  /** einzeilige Beschriftung (lange Erklärungen in `hint`) */
  label: string;
  /** Zusatz unter dem Feld */
  hint?: string;
  placeholder?: string;
}

export interface ProviderInfo {
  /** `integration_provider` der Verbindung (KIM: siehe src/integrations/kim/provider.ts) */
  provider: ProviderId;
  /** Anzeige-/Fach-ID, falls abweichend vom gespeicherten Provider (z. B. „kim“) */
  key?: string;
  label: string;
  description: string;
  privacy: string;
  docs?: string;
  /** ersetzt den Standardhinweis unter der Webhook-Adresse */
  webhookNote?: string;
  secretFields: ProviderField[];
  configFields: ProviderField[];
}

export const PROVIDER_CATALOG: ProviderInfo[] = [
  {
    provider: "lexoffice",
    label: "lexoffice / Lexware Office",
    description:
      "Buchhaltung: Kontakte und Belege (Voucher-API). Rechnungsnummern, Mischzahlungen und Gutscheine bleiben im CRM führend – lexoffice erhält nur Buchungsbelege.",
    privacy: "AVV mit Lexware nötig. Übertragen werden nur Name, Anschrift und Beträge – keine Diagnosen oder Befunde.",
    docs: "https://developers.lexware.io/docs/",
    secretFields: [{ name: "apiKey", label: "API-Schlüssel" }],
    configFields: [],
  },
  {
    provider: "sumup",
    label: "SumUp",
    description: "Kartenzahlung am Solo-Terminal (Cloud API) und Zahlungslinks. Kassierst du direkt in der SumUp-Kasse, brauchst du diese Verbindung nicht. Die TSE-Angaben aus SumUp gehören nicht hierher.",
    privacy: "AVV/Zahlungsdienstvertrag mit SumUp. Als Beschreibung nur Rechnungsnummer, keine Leistungsdetails.",
    docs: "https://developer.sumup.com/api",
    // SumUp signiert die Rückmeldungen an return_url nicht (developer.sumup.com/resources/events, Stand 02.01.2027), die Route lehnt sie ab
    webhookNote: "Diese Adresse schickt PodoHero bei jeder Zahlung selbst mit, du musst sie nicht in SumUp eintragen. Bezahlte Beträge bucht PodoHero derzeit nicht automatisch: Bitte prüf den Eingang in SumUp und trag ihn an der Rechnung ein.",
    secretFields: [
      { name: "apiKey", label: "Geheimer API-Schlüssel (Secret Key)", hint: "me.sumup.com → Einstellungen → Für Entwickler → Toolkit → API Keys → „Create“. Nicht den Public Key nehmen" },
      { name: "webhookSecret", label: "Signing Secret (optional)", hint: "kann leer bleiben" },
    ],
    configFields: [
      { name: "merchantCode", label: "Händlercode (Merchant Code)", hint: "Kennung deines SumUp-Kontos, steht im SumUp-Profil", placeholder: "z. B. MK01A8C2" },
      { name: "readerId", label: "Terminal-ID (Reader ID)", hint: "Beginnt mit „rdr_“. SumUp vergibt sie beim Koppeln über die Cloud API. Der Kopplungscode am Solo-Terminal ist nicht die Terminal-ID", placeholder: "rdr_…" },
    ],
  },
  {
    provider: "doctolib",
    label: "Doctolib",
    description:
      "Die Partner-API ist nur für zugelassene Partner verfügbar. Bis dahin: CSV-Import/-Export (Einstellungen → Import) und Auswertung von Bestätigungsmails.",
    privacy: "AVV mit Doctolib prüfen. Automatische Auswertung von Mails nur, wenn der Vertrag sie erlaubt.",
    secretFields: [],
    configFields: [],
  },
  {
    provider: "google_business",
    label: "Google Unternehmensprofil",
    description: "Bewertungen lesen und beantworten. Der API-Zugang muss bei Google beantragt werden (OAuth).",
    privacy:
      "Antworten sind öffentlich: niemals bestätigen, dass jemand Patient:in ist, keine Behandlungs- oder Gesundheitsangaben (Schweigepflicht, § 203 StGB).",
    docs: "https://developers.google.com/my-business",
    secretFields: [{ name: "accessToken", label: "OAuth-Access-Token" }],
    configFields: [
      { name: "accountId", label: "Konto-ID" },
      { name: "locationId", label: "Standort-ID" },
      { name: "placeId", label: "Place-ID", hint: "für den Bewertungslink" },
    ],
  },
  {
    provider: "email_imap",
    label: "E-Mail (SMTP/IMAP)",
    description: "Versand (Rechnungen, Erinnerungen, Antworten) über das Praxispostfach per SMTP. Ohne eigenes E-Mail-Konto gehen in der Regel keine E-Mails an Patient:innen raus.",
    privacy: "Postfach bei einem Anbieter mit AVV und Serverstandort EU. Gesundheitsdaten nur verschlüsselt (TLS) übertragen.",
    secretFields: [{ name: "password", label: "Passwort / App-Passwort" }],
    configFields: [
      { name: "smtpHost", label: "SMTP-Server" },
      { name: "smtpPort", label: "SMTP-Port", hint: "587 STARTTLS / 465 TLS", placeholder: "587" },
      { name: "fromAddress", label: "Absenderadresse", hint: "leer = Benutzername", placeholder: "praxis@example.de" },
      { name: "imapHost", label: "IMAP-Server" },
      { name: "user", label: "Benutzername" },
    ],
  },
  {
    provider: KIM_CONNECTION_PROVIDER,
    key: "kim",
    label: "KIM (Kommunikation im Medizinwesen, TI)",
    description:
      "KIM-Postfach der Praxis: Arztbriefe und Rückfragen empfangen, Antworten senden. Verbindung zum KIM-Clientmodul bzw. TI-Gateway deines KIM-Anbieters über POP3S (Abruf) und SMTPS (Versand). Voraussetzung: SMC-B, Konnektor oder TI-Gateway, KIM-Vertrag – siehe Einstellungen → TI.",
    privacy:
      "Ende-zu-Ende-Verschlüsselung und Signatur übernimmt das Clientmodul des zugelassenen KIM-Anbieters. PodoHero ist kein zertifiziertes TI-Produkt. Anhänge werden nicht gespeichert, nur ihre Namen. Nachrichten werden auf dem Server nur gelöscht, wenn „Nach Abruf löschen“ = ja.",
    docs: "https://fachportal.gematik.de/anwendungen/kommunikation-im-medizinwesen",
    secretFields: [{ name: "password", label: "Passwort (KIM-Konto)" }],
    configFields: [
      { name: "address", label: "KIM-Adresse der Praxis", placeholder: "praxis@anbieter.kim.telematik" },
      { name: "user", label: "Benutzername", hint: "Format laut KIM-Anbieter" },
      { name: "pop3Host", label: "POP3S-Host", hint: "Clientmodul/Gateway" },
      { name: "pop3Port", label: "POP3S-Port", placeholder: "995" },
      { name: "smtpHost", label: "SMTPS-Host", hint: "Clientmodul/Gateway" },
      { name: "smtpPort", label: "SMTPS-Port", placeholder: "465" },
      { name: "deleteAfterFetch", label: "Nach Abruf löschen (ja/nein)", placeholder: "nein" },
    ],
  },
  {
    provider: "whatsapp",
    label: "WhatsApp Business (Cloud API)",
    description: "Terminerinnerungen und Rückfragen über einen Business Solution Provider (z. B. 360dialog).",
    privacy:
      "Nur organisatorische Inhalte (Termine) – keine medizinischen Inhalte. Ausdrückliche Einwilligung „WhatsApp“ mit Risikohinweis (Meta) nötig, AVV mit dem BSP.",
    docs: "https://developers.facebook.com/docs/whatsapp/cloud-api",
    secretFields: [
      { name: "accessToken", label: "Access-Token" },
      { name: "appSecret", label: "App-Secret", hint: "für die Webhook-Signatur" },
    ],
    configFields: [
      { name: "phoneNumberId", label: "Phone-Number-ID" },
      { name: "verifyToken", label: "Webhook-Verify-Token" },
    ],
  },
  {
    provider: "sms",
    label: "SMS (seven.io)",
    description: "Terminerinnerungen per SMS über einen deutschen Anbieter.",
    privacy: "AVV mit dem SMS-Anbieter. Nur Termin und Praxisname, keine Behandlungsdetails.",
    docs: "https://docs.seven.io/",
    secretFields: [{ name: "apiKey", label: "API-Schlüssel" }],
    configFields: [{ name: "sender", label: "Absendername", placeholder: "Podologie" }],
  },
  {
    provider: "voice_agent",
    label: "KI-Telefonagent",
    description: "Anrufe annehmen, freie Termine nennen, Terminwünsche, Absagewünsche und Rückrufbitten in den Posteingang (Vapi oder Retell AI). Einrichtung mit Assistent unter „Telefon“.",
    privacy: "KI-Hinweis zu Gesprächsbeginn (AI Act Art. 50), Transkript nur mit Ansage und Einstellung, EU-Verarbeitung und AVV.",
    secretFields: [
      { name: "vapiSecret", label: "Vapi: Server-URL-Secret", hint: "optional – sonst gilt das Webhook-Token" },
      { name: "retellApiKey", label: "Retell: API-Schlüssel", hint: "prüft x-retell-signature" },
    ],
    configFields: [{ name: "vendor", label: "Anbieter (vapi oder retell)", placeholder: "vapi" }],
  },
  {
    provider: "transcription",
    label: "Transkription (Sprachbericht)",
    description: "Wandelt diktierte Behandlungsberichte in Text um (Whisper-kompatibler Endpunkt).",
    privacy: "Audio enthält Gesundheitsdaten: nur EU-Anbieter mit AVV und Zero Data Retention, kein Training auf Patientendaten.",
    secretFields: [{ name: "apiKey", label: "API-Schlüssel" }],
    configFields: [
      { name: "baseUrl", label: "Basis-URL", placeholder: "https://…/v1" },
      { name: "model", label: "Modell", placeholder: "whisper-1" },
    ],
  },
  {
    provider: "llm",
    label: "KI-Sprachmodell",
    description: "Strukturiert Sprachberichte, schlägt Antworten vor und fasst News zusammen (OpenAI-kompatibler Endpunkt).",
    privacy:
      "Nur EU-Anbieter mit AVV und Zero Data Retention (z. B. Azure OpenAI EU, Mistral, Claude über AWS Bedrock Frankfurt). Namen, Telefonnummern, E-Mails und Datumsangaben werden vor dem Versand entfernt.",
    secretFields: [{ name: "apiKey", label: "API-Schlüssel" }],
    configFields: [
      { name: "baseUrl", label: "Basis-URL", placeholder: "https://…/v1" },
      { name: "model", label: "Modell" },
    ],
  },
];

/** Anbieter ohne (umgesetzte) Signatur: Webhook nur mit zufälligem Token `?token=` */
export const TOKEN_WEBHOOK_PROVIDERS: ProviderId[] = ["lexoffice", "sms"];
/** Anbieter mit HMAC-Signatur: Geheimnis ist Pflicht */
export const HMAC_WEBHOOK_SECRET: Partial<Record<ProviderId, string>> = { sumup: "webhookSecret", whatsapp: "appSecret" };

export const STATUS_LABEL: Record<string, string> = {
  mock: "Testmodus",
  connected: "verbunden",
  error: "Fehler",
  disconnected: "aus",
};
