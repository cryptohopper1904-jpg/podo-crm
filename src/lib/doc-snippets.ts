/**
 * Eigene Textbausteine der Praxis für die Behandlungsdokumentation – Felder, Grenzen und das Einfügen an der
 * Schreibmarke. Keine Server-Importe (auch im Browser nutzbar). PodoHero liefert keine medizinischen Texte mit.
 */
export const SNIPPET_FIELDS = ["findings", "servicesText", "reaction", "material", "recommendation"] as const;
export type SnippetField = (typeof SNIPPET_FIELDS)[number];
export const isSnippetField = (v: unknown): v is SnippetField => (SNIPPET_FIELDS as readonly unknown[]).includes(v);

/** Beschriftungen wie im Doku-Formular */
export const SNIPPET_FIELD_LABEL: Record<SnippetField, string> = {
  findings: "Befund",
  servicesText: "Durchgeführte Behandlung",
  reaction: "Reaktion / Besonderheiten",
  material: "Material",
  recommendation: "Empfehlung / nächster Termin",
};

export const SNIPPET_TITLE_MAX = 80;
export const SNIPPET_BODY_MAX = 2000;
/** Obergrenze je Praxis (Auswahlliste bleibt bedienbar) */
export const SNIPPET_LIMIT = 200;

export type DocSnippet = { id: string; title: string; body: string; field: SnippetField | null };

/**
 * Fügt `text` an der Schreibmarke ein (ersetzt eine Markierung). Zwischen vorhandenem Text und Baustein steht genau
 * ein Trenner (Leerzeichen bzw. bei `multiline` und Zeilenende ein Zeilenumbruch) – nie doppelt.
 * Einzeilige Felder (`multiline: false`): Zeilenumbrüche des Bausteins werden zu Leerzeichen.
 * `max`: Feldgrenze; passt der Baustein nicht mehr hinein, bleibt der Wert unverändert (`fits: false`).
 */
export function insertSnippet(
  value: string,
  text: string,
  opts: { start?: number | null; end?: number | null; multiline?: boolean; max?: number } = {},
): { value: string; caret: number; fits: boolean } {
  const multiline = opts.multiline ?? true;
  const piece = (multiline ? text.replace(/\r\n?/g, "\n") : text.replace(/\s*[\r\n]+\s*/g, " ")).trim();
  const len = value.length;
  const clamp = (n: number | null | undefined, fallback: number) => (typeof n === "number" && Number.isFinite(n) ? Math.min(Math.max(0, Math.trunc(n)), len) : fallback);
  const start = clamp(opts.start, len);
  const end = Math.max(start, clamp(opts.end, start));
  if (!piece) return { value, caret: end, fits: true };
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before === "" || /\s$/.test(before) ? "" : " ";
  const trail = after === "" || /^\s/.test(after) ? "" : " ";
  const next = before + lead + piece + trail + after;
  if (opts.max !== undefined && next.length > opts.max) return { value, caret: end, fits: false };
  return { value: next, caret: (before + lead + piece).length, fits: true };
}
