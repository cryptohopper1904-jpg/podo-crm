/**
 * Kontaktformular der Website (/kontakt): Felder, Auswahlwerte, Validierung und Texte – rein und testbar, ohne
 * Server-Abhängigkeiten (wird auch vom Formular im Browser gelesen).
 * - Die Anfrage selbst wird nach Art. 6 Abs. 1 lit. b DSGVO beantwortet und ist KEINE Werbe-Einwilligung.
 * - Das getrennte, nicht vorangekreuzte Kästchen für Neuigkeiten (WERBUNG_WORTLAUT) ist nur ein unbestätigter Wunsch:
 *   ohne Bestätigungslink keine gültige Einwilligung, kein Versand, keine längere Speicherdauer.
 * - Eine Telefonnummer dient nur der Antwort auf diese Anfrage (Rückrufbitte), nicht als Einwilligung in Werbeanrufe.
 */
import { z } from "zod";
import { SELF_SOURCE } from "../vertrieb/dsgvo";

/** Quelle am Lead (Vertriebstool: Herkunft und Filter „Quelle“) */
export const KONTAKT_SOURCE = SELF_SOURCE;

export const WUENSCHE = ["testzugang", "vorfuehrung", "rueckruf"] as const;
export type Wunsch = (typeof WUENSCHE)[number];
export const WUNSCH_LABEL: Record<Wunsch, string> = {
  testzugang: "Testzugang",
  vorfuehrung: "Vorführung per Video (20 Minuten)",
  rueckruf: "Rückruf",
};

export const BEHANDLER = ["1", "2-3", "4+"] as const;
export const BEHANDLER_LABEL: Record<(typeof BEHANDLER)[number], string> = { "1": "1", "2-3": "2 bis 3", "4+": "4 oder mehr" };

export const SOFTWARE = ["pododesk", "tinana", "buchnerflow", "excel-papier", "andere", "keine"] as const;
export const SOFTWARE_LABEL: Record<(typeof SOFTWARE)[number], string> = {
  pododesk: "pododesk",
  tinana: "tinana",
  buchnerflow: "buchnerFLOW",
  "excel-papier": "Excel oder Papier",
  andere: "andere Software",
  keine: "noch keine",
};

export const KASSE = ["ja", "nein"] as const;
export const KASSE_LABEL: Record<(typeof KASSE)[number], string> = { ja: "ja", nein: "nein" };

/** Längengrenzen je Feld (auch als maxLength im Formular) */
export const MAX = { praxis: 120, name: 100, email: 254, telefon: 40, nachricht: 2000 } as const;

/** Wortlaut des Kästchens (rechtlich vorgegeben) – steht bei gesetztem Kästchen mit Zeitpunkt im Verlaufseintrag */
export const WERBUNG_WORTLAUT =
  "Ja, Pitt Petruschke (PodoHero) darf mir Neuigkeiten zur Praxissoftware PodoHero per E-Mail senden (neue Funktionen, Starttermine, Angebote). Die Einwilligung ist freiwillig und für meine Anfrage nicht nötig. Ich kann sie jederzeit widerrufen, zum Beispiel über den Abmeldelink in jeder E-Mail oder per Nachricht an die Adresse im Impressum.";

/** Hinweis am Kästchen: Neuigkeiten erst nach Bestätigung (Double-Opt-in, Versand noch nicht eingerichtet) */
export const WERBUNG_HINWEIS =
  "Neuigkeiten erhalten Sie erst, wenn Sie Ihre Adresse über einen Link in einer E-Mail bestätigt haben. Solange dieser Versand nicht eingerichtet ist, verschicken wir keine.";
/** Anzeige im Vertriebstool bei gesetztem Kästchen */
export const WERBUNG_UNBESTAETIGT = "Neuigkeiten gewünscht – nicht bestätigt, kein Versand";

/** Steuerzeichen raus, Leerraum zusammenziehen (einzeilige Felder) */
const oneLine = (v: unknown) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim() : "");
/** Mehrzeiliger Text: Zeilenumbrüche bleiben, übrige Steuerzeichen raus */
const multiLine = (v: unknown) =>
  typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : "";
const optional = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() ? v.trim() : null), z.enum(values, { error: "Bitte eine der Möglichkeiten wählen." }).nullable());

/**
 * Praxisname und Name stehen später in Listen, E-Mails und Briefvorlagen: keine Internetadressen, keine Platzhalter
 * ({{…}}) und keine unsichtbaren Zeichen (Formatzeichen \p{Cf} wie Nullbreite/Schreibrichtung, U+2028/2029). Geprüft wird
 * die Rohfassung – oneLine würde einige dieser Zeichen sonst still in Leerzeichen verwandeln.
 */
const nameFeld = (leer: string, max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" ? v : ""),
    z
      .string()
      .refine((s) => !/:\/\/|www\./i.test(s), "Bitte hier keine Internetadresse eintragen.")
      .refine((s) => !s.includes("{{"), "Bitte keine doppelten geschweiften Klammern verwenden.")
      .refine((s) => !/[\p{Cf}\u2028\u2029]/u.test(s), "Der Text enthält unsichtbare Zeichen. Bitte tippen Sie ihn neu ein, statt ihn einzufügen.")
      .transform(oneLine)
      .pipe(z.string().min(2, leer).max(max, `Höchstens ${max} Zeichen.`)),
  );

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const PHONE_RE = /^\+?[0-9][0-9 ()/.-]{4,}$/;

export const anfrageSchema = z.object({
  praxis: nameFeld("Bitte den Namen Ihrer Praxis angeben.", MAX.praxis),
  name: nameFeld("Bitte Ihren Namen angeben.", MAX.name),
  email: z.preprocess(
    (v) => oneLine(v).toLowerCase(),
    z.string().min(1, "Bitte Ihre E-Mail-Adresse angeben.").max(MAX.email, "Die E-Mail-Adresse ist zu lang.").regex(EMAIL_RE, "Bitte eine gültige E-Mail-Adresse angeben."),
  ),
  telefon: z.preprocess(
    (v) => oneLine(v) || null,
    z.string().max(MAX.telefon, `Höchstens ${MAX.telefon} Zeichen.`).regex(PHONE_RE, "Bitte eine gültige Telefonnummer angeben (nur Ziffern, Leerzeichen, + ( ) / -).").nullable(),
  ),
  behandler: optional(BEHANDLER),
  software: optional(SOFTWARE),
  kasse: optional(KASSE),
  wunsch: z.preprocess((v) => (typeof v === "string" ? v.trim() : ""), z.enum(WUENSCHE, { error: "Bitte wählen Sie, was wir für Sie tun können." })),
  nachricht: z.preprocess((v) => multiLine(v) || null, z.string().max(MAX.nachricht, `Höchstens ${MAX.nachricht} Zeichen.`).nullable()),
  werbung: z.preprocess((v) => v === "on" || v === "1" || v === true, z.boolean()),
});

export type Anfrage = z.infer<typeof anfrageSchema>;
export type AnfrageFeld = keyof Anfrage;
export type FeldFehler = Partial<Record<AnfrageFeld, string>>;

/** Prüft die Formularwerte; je Feld höchstens eine Meldung. Rückruf ohne Telefonnummer ist ein Feldfehler. */
export function parseAnfrage(raw: Record<string, unknown>): { ok: true; data: Anfrage } | { ok: false; errors: FeldFehler } {
  const r = anfrageSchema.safeParse(raw);
  const errors: FeldFehler = {};
  if (!r.success) {
    for (const i of r.error.issues) {
      const k = i.path[0] as AnfrageFeld | undefined;
      if (k && !errors[k]) errors[k] = i.message;
    }
    return { ok: false, errors };
  }
  if (r.data.wunsch === "rueckruf" && !r.data.telefon) return { ok: false, errors: { telefon: "Für einen Rückruf brauchen wir Ihre Telefonnummer." } };
  return { ok: true, data: r.data };
}

/** Formularwerte als Zeichenketten (höchstens so lang wie erlaubt) – für die erneute Anzeige nach einem Fehler */
export function rawValues(fd: { get(name: string): unknown }): Record<AnfrageFeld, string> {
  const s = (k: string, max: number) => {
    const v = fd.get(k);
    return typeof v === "string" ? v.slice(0, max) : "";
  };
  return {
    praxis: s("praxis", MAX.praxis),
    name: s("name", MAX.name),
    email: s("email", MAX.email),
    telefon: s("telefon", MAX.telefon),
    behandler: s("behandler", 20),
    software: s("software", 20),
    kasse: s("kasse", 20),
    wunsch: s("wunsch", 20),
    nachricht: s("nachricht", MAX.nachricht),
    werbung: s("werbung", 5),
  };
}

/** Strukturierte Angaben der Anfrage für den Verlauf im Vertriebstool (sales_lead_events.meta, kind „inquiry“) */
export type AnfrageMeta = {
  wunsch: Wunsch;
  wunschLabel: string;
  ansprechperson: string;
  praxis: string;
  behandler: string | null;
  software: string | null;
  kasse: string | null;
  /** nur zur Antwort auf diese Anfrage (Rückrufbitte) – keine Einwilligung in Werbeanrufe */
  telefon: string | null;
  /** Kästchen „Neuigkeiten“ gesetzt: Wortlaut und Zeitpunkt – unbestätigt, KEINE gültige Einwilligung */
  werbung: { wortlaut: string; zeitpunkt: string } | null;
};

export function anfrageMeta(a: Anfrage, now = new Date()): AnfrageMeta {
  return {
    wunsch: a.wunsch,
    wunschLabel: WUNSCH_LABEL[a.wunsch],
    ansprechperson: a.name,
    praxis: a.praxis,
    behandler: a.behandler ? BEHANDLER_LABEL[a.behandler] : null,
    software: a.software ? SOFTWARE_LABEL[a.software] : null,
    kasse: a.kasse ? KASSE_LABEL[a.kasse] : null,
    telefon: a.telefon,
    werbung: a.werbung ? { wortlaut: WERBUNG_WORTLAUT, zeitpunkt: now.toISOString() } : null,
  };
}

/** Zeilen für die Betreiber-Benachrichtigung; ohneNeuigkeiten: Kästchen weglassen (Adresse auf der Sperrliste) */
export function anfrageZeilen(m: AnfrageMeta, opts: { ohneNeuigkeiten?: boolean } = {}): string[] {
  return [
    `Wunsch: ${m.wunschLabel}`,
    `Praxis: ${m.praxis}`,
    `Ansprechperson: ${m.ansprechperson}`,
    m.telefon ? `${m.wunsch === "rueckruf" ? "Rückrufbitte unter" : "Telefon für Rückfragen zu dieser Anfrage"}: ${m.telefon} (keine Einwilligung in Werbeanrufe)` : null,
    m.behandler ? `Behandler:innen: ${m.behandler}` : null,
    m.software ? `Bisherige Software: ${m.software}` : null,
    m.kasse ? `Kassenzulassung: ${m.kasse}` : null,
    opts.ohneNeuigkeiten ? null : m.werbung ? WERBUNG_UNBESTAETIGT : "Neuigkeiten per E-Mail: nein (keine Werbe-Einwilligung)",
  ].filter((x): x is string => !!x);
}
