/** Aufruf der Live-Patientensuche im Browser – gemeinsam für Kopfzeile und Patient:innen-Auswahl in Formularen. */
import { isSearchable } from "./patient-search";

export type Suggestion = {
  id: string;
  number: number;
  lastName: string;
  firstName: string | null;
  birthDate: string | null;
  city: string | null;
  deceased: boolean;
};
export type SuggestResult = { hits: Suggestion[]; more: boolean; didYouMean: { query: string; patients: Suggestion[] } | null };

/** Tippen entprellen */
export const SUGGEST_DEBOUNCE_MS = 200;

/** Suchtext wie auf dem Server zusammengefasst; "" = noch zu kurz oder zu lang */
export function suggestQuery(raw: string): string {
  const q = raw.replace(/\s+/g, " ").trim();
  return isSearchable(q) ? q : "";
}

export async function fetchSuggestions(q: string, signal: AbortSignal): Promise<SuggestResult> {
  // POST: Suchtext nicht in Adresse/Proxy-Logs
  const res = await fetch("/api/patienten/vorschlaege", {
    method: "POST",
    signal,
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ q }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const json = (await res.json()) as Partial<SuggestResult>;
  return { hits: json.hits ?? [], more: !!json.more, didYouMean: json.didYouMean ?? null };
}

/** „TT.MM.JJJJ“ aus dem ISO-Datum, sonst null */
export const birthLabel = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : null);
