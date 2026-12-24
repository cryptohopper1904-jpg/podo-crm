/** Ziele, deren Liste per Suchtext geöffnet werden kann */
export type SearchTarget = "kunden" | "rechnungen";

/**
 * Suchtext → Adresse der Ergebnisliste. Der Text geht per POST an /api/suche und steht danach nur verschlüsselt in der
 * Adresse (`?s=…`), also nicht lesbar in Adresszeile, Verlauf und Protokollen.
 */
export async function sealedSearchPath(ziel: SearchTarget, q: string): Promise<string> {
  const res = await fetch("/api/suche", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ q, ziel }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const { href } = (await res.json()) as { href?: unknown };
  if (typeof href !== "string" || !href.startsWith(`/${ziel}`)) throw new Error("Ungültige Antwort");
  return href;
}
