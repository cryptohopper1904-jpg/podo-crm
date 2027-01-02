/**
 * Qualifikation der Praxis nach Podologen- und Heilpraktikergesetz – organizations.settings.qualification.
 * Reine Funktionen ohne Server-Importe.
 *
 * Rechtslage (Stand 02.01.2027):
 *  - Heilkunde ohne Erlaubnis ist strafbar (§§ 1, 5 HeilprG). Podolog:innen ohne Heilpraktikererlaubnis brauchen für
 *    Heilbehandlungen eine ärztliche Verordnung; eine auf die Podologie beschränkte Erlaubnis ist möglich
 *    (BVerwG, Urteil vom 29.08.2024, 3 C 4.23).
 *  - Die Beschränkung gehört zur Bezeichnung („Heilpraktikerin, beschränkt auf das Gebiet der Podologie“).
 *  - Keine Heilkunde im Umherziehen (§§ 3, 5a HeilprG): Nordrhein-Westfalen zählt dazu eine reine Hausbesuchspraxis.
 *  - Kassenleistungen setzen weiterhin eine Heilmittelverordnung voraus.
 */
import { isValidIsoDate } from "./iso-date";

export const QUALIFICATION_KINDS = ["podologist", "hp_podology", "hp_full"] as const;
export type QualificationKind = (typeof QUALIFICATION_KINDS)[number];

export const QUALIFICATION_LABEL: Record<QualificationKind, string> = {
  podologist: "Podologie ohne Heilpraktikererlaubnis",
  hp_podology: "Podologie mit Heilpraktikererlaubnis, beschränkt auf die Podologie",
  hp_full: "Uneingeschränkte Heilpraktikererlaubnis",
};

export const QUALIFICATION_HINT: Record<QualificationKind, string> = {
  podologist: "Heilbehandlungen nur mit ärztlicher Verordnung, auch bei Selbstzahler:innen. Kosmetische Fußpflege ist ohne möglich.",
  hp_podology: "Podologische Heilbehandlungen sind auch ohne ärztliche Verordnung möglich. Für alles außerhalb der Podologie gilt die Erlaubnis nicht.",
  hp_full: "Heilbehandlungen sind auch ohne ärztliche Verordnung möglich, auch außerhalb der Podologie.",
};

/** Hinweis auf Rechnungen mit Heilbehandlungen, wenn keine Heilpraktikererlaubnis vorliegt */
export const PRESCRIPTION_NOTE = "Ohne Heilpraktikererlaubnis setzt eine Heilbehandlung eine ärztliche Verordnung voraus, auch bei Selbstzahler:innen.";

/** Pflichten mit Heilpraktikererlaubnis (Einrichtung und Einstellungen) */
export const LICENCE_NOTES = [
  "Die Erlaubnis gilt nur für die Person, auf die sie ausgestellt ist, nicht für das ganze Team.",
  "Mit der Krankenkasse abrechnen kannst du weiterhin nur mit ärztlicher Verordnung.",
  "Heilkunde im Umherziehen ist verboten (§ 3 Heilpraktikergesetz). In Nordrhein-Westfalen ist deshalb eine reine Hausbesuchspraxis nicht erlaubt, Hausbesuche neben eigenen Praxisräumen sind dort zulässig. In anderen Bundesländern klärst du das vorher mit deinem Gesundheitsamt.",
  "Melde deine Tätigkeit vor dem Start beim Gesundheitsamt an, auch bei Umzug oder Schließung. Frist und Form regelt dein Bundesland.",
  "Bei einer beschränkten Erlaubnis darfst du dich nicht nur „Heilpraktikerin“ oder „Heilpraktiker“ nennen. Der Zusatz „eingeschränkt auf das Gebiet der Podologie“ gehört dazu, auch auf Website und Praxisschild.",
] as const;

export const TITLE_FORMS = ["f", "m", "n"] as const;
export type TitleForm = (typeof TITLE_FORMS)[number];
export const TITLE_FORM_LABEL: Record<TitleForm, string> = { f: "Heilpraktikerin", m: "Heilpraktiker", n: "Heilpraktiker:in" };
/** Bezeichnung mit beschränkter Erlaubnis (Wortlaut Pitt, 02.01.2027); auch zur Auswahl im Impressum */
export const SECTORAL_TITLE: Record<TitleForm, string> = {
  f: "Podologin & Heilpraktikerin eingeschränkt auf das Gebiet der Podologie (Sektorale Heilpraktikerin)",
  m: "Podologe & Heilpraktiker eingeschränkt auf das Gebiet der Podologie (Sektoraler Heilpraktiker)",
  n: "Podolog:in & Heilpraktiker:in eingeschränkt auf das Gebiet der Podologie (Sektorale:r Heilpraktiker:in)",
};
const RESTRICTION = "beschränkt auf das Gebiet der Podologie";

export type Qualification =
  | { kind: "podologist" }
  | { kind: "hp_podology" | "hp_full"; holder: string; titleForm: TitleForm; authority: string; issuedOn: string };

export const QUALIFICATION_LIMITS = { holder: 90, authority: 200 } as const;

export const isQualificationKind = (v: unknown): v is QualificationKind => QUALIFICATION_KINDS.includes(v as QualificationKind);

/** Eingaben prüfen (Einrichtung und Einstellungen); `today` als JJJJ-MM-TT */
export function parseQualification(input: Record<string, unknown>, today: string): { value: Qualification } | { error: string } {
  const text = (k: string) => (typeof input[k] === "string" ? (input[k] as string).trim() : "");
  const kind = input.qualificationKind;
  if (!isQualificationKind(kind)) return { error: "Bitte die Qualifikation wählen." };
  if (kind === "podologist") return { value: { kind } };
  const [holder, authority, issuedOn, titleForm] = [text("licenceHolder"), text("licenceAuthority"), text("licenceIssuedOn"), text("licenceTitleForm")];
  if (!holder || holder.length > QUALIFICATION_LIMITS.holder) return { error: "Bitte angeben, auf wen die Heilpraktikererlaubnis ausgestellt ist (höchstens 90 Zeichen)." };
  if (!TITLE_FORMS.includes(titleForm as TitleForm)) return { error: "Bitte die Bezeichnung wählen." };
  if (!authority || authority.length > QUALIFICATION_LIMITS.authority) return { error: "Bitte die Behörde angeben, die die Erlaubnis erteilt hat (höchstens 200 Zeichen)." };
  if (!isValidIsoDate(issuedOn, { minYear: 1939 }) || issuedOn > today) return { error: "Bitte das Datum der Erlaubnis prüfen. Es darf nicht in der Zukunft liegen." };
  if (input.licenceConfirmed !== "on") return { error: "Bitte bestätigen, dass die Erlaubnis vorliegt." };
  return { value: { kind, holder, titleForm: titleForm as TitleForm, authority, issuedOn } };
}

/** Gespeicherte Qualifikation; null = nicht angegeben (Bestandspraxen) oder unvollständig */
export function readQualification(settings: unknown): Qualification | null {
  const q = settings && typeof settings === "object" ? (settings as Record<string, unknown>).qualification : null;
  if (!q || typeof q !== "object") return null;
  const r = q as Record<string, unknown>;
  const parsed = parseQualification(
    { qualificationKind: r.kind, licenceHolder: r.holder, licenceTitleForm: r.titleForm, licenceAuthority: r.authority, licenceIssuedOn: r.issuedOn, licenceConfirmed: "on" },
    "9999-12-31",
  );
  return "value" in parsed ? parsed.value : null;
}

/** Zulässige Bezeichnung der Person; ohne Erlaubnis null */
export function personTitle(q: Qualification | null): string | null {
  if (!q || q.kind === "podologist") return null;
  return q.kind === "hp_podology" ? SECTORAL_TITLE[q.titleForm] : TITLE_FORM_LABEL[q.titleForm];
}

/** Fußzeile der Belege: mit Namen, weil die Erlaubnis nur für diese Person gilt und nicht für das Team */
export function qualificationTitle(q: Qualification | null): string | null {
  const title = personTitle(q);
  return title && q && q.kind !== "podologist" ? `${q.holder}: ${title}` : null;
}

/** Zeile unter der Unterschrift: die automatische Bezeichnung nur bei der Person, der die Erlaubnis gehört */
export function signatureLine(author: string | null, documentTitle: string | null | undefined, q: Qualification | null | undefined): string {
  const auto = qualificationTitle(q ?? null);
  const own = !!q && q.kind !== "podologist" && author?.trim().toLowerCase() === q.holder.toLowerCase();
  const title = auto && documentTitle === auto ? (own ? personTitle(q) : null) : documentTitle;
  return [author, title].filter(Boolean).join(", ");
}

/** Eigener Text der Praxis, der der angegebenen Erlaubnis widerspricht; null = in Ordnung */
export function titleConflict(text: string | null, q: Qualification | null): string | null {
  if (!text || !q || q.kind === "hp_full" || !/heilprakti/i.test(text)) return null;
  if (q.kind === "podologist") return "Die Berufsbezeichnung nennt eine Heilpraktikererlaubnis, unter „Qualifikation“ ist aber keine angegeben.";
  return /podolog/i.test(text.replace(/podolog(in|e|:in)\b/gi, "")) ? null : "Die Berufsbezeichnung braucht den Zusatz „eingeschränkt auf das Gebiet der Podologie“.";
}

/**
 * Fußzeile der Belege nach einer Änderung: leere oder automatisch gesetzte Angaben folgen der Qualifikation,
 * eigene Texte der Praxis bleiben stehen.
 */
export function nextDocumentTitle(current: string | null, before: Qualification | null, after: Qualification): string | null {
  return !current || current === qualificationTitle(before) ? qualificationTitle(after) : current;
}

/** Zeile fürs Impressum; leer ohne Erlaubnis */
export function licenceImprintLine(settings: unknown): string {
  const q = readQualification(settings);
  if (!q || q.kind === "podologist") return "";
  const scope = q.kind === "hp_podology" ? `, ${RESTRICTION}` : "";
  return `${q.holder}: Erlaubnis zur Ausübung der Heilkunde nach § 1 Heilpraktikergesetz${scope}, erteilt durch ${q.authority}. Regelungen: Heilpraktikergesetz und Erste Durchführungsverordnung, abrufbar unter gesetze-im-internet.de`;
}

/** true = die Praxis hat angegeben, keine Heilpraktikererlaubnis zu haben */
export const needsPrescription = (settings: unknown) => readQualification(settings)?.kind === "podologist";
