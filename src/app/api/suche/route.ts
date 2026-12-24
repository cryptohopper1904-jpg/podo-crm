import { NextResponse, type NextRequest } from "next/server";
import { getAuth } from "@/lib/auth/session";
import { returnPath } from "@/lib/back-link";
import { createRateLimiter } from "@/lib/rate-limit";
import { readBodyCapped } from "@/lib/read-body";
import { sealSearch } from "@/server/search-token";

const headers = { "Cache-Control": "private, no-store" };
const MAX_BODY_BYTES = 2_048;
/** Je Benutzer:in und Minute (bewusste Suchen per Enter/Knopf, kein Tippen) */
export const searchLimiter = createRateLimiter({ windowMs: 60_000, max: 90 });
/** je Ziel die weiteren Parameter, die mitgenommen werden dürfen (feste Kürzel) */
const TARGETS = { kunden: "status", rechnungen: "filter" } as const;

/**
 * POST /api/suche  { q, ziel, status?|filter? } → Adresse der Ergebnisliste mit verschlüsseltem Suchtext (`?s=…`).
 * Formular (auch ohne JavaScript): Weiterleitung dorthin; JSON: `{ href }`. Es wird nichts gespeichert, der Suchtext
 * wird nicht protokolliert (src/server/search-token.ts). Gilt trotz POST als Lesezugriff (src/lib/auth/read-requests.ts).
 */
export async function POST(req: NextRequest) {
  const auth = await getAuth();
  if (!auth) return NextResponse.json({ error: "Nicht angemeldet" }, { status: 401, headers });
  if (searchLimiter.limited(`user:${auth.user.id}`)) {
    return NextResponse.json({ error: "Zu viele Anfragen – bitte kurz warten." }, { status: 429, headers: { ...headers, "Retry-After": "30" } });
  }
  const tooLarge = () => NextResponse.json({ error: "Anfrage zu groß" }, { status: 413, headers });
  // erst die angekündigte Länge, dann beim Lesen hart begrenzen (Content-Length kann fehlen oder falsch sein)
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) return tooLarge();
  const raw = await readBodyCapped(req, MAX_BODY_BYTES);
  if (raw === null) return tooLarge();
  const json = (req.headers.get("content-type") ?? "").startsWith("application/json");
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = json ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    data = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return NextResponse.json({ error: "Ungültige Anfrage" }, { status: 400, headers });
  }
  const ziel = data.ziel === "rechnungen" ? "rechnungen" : data.ziel === "kunden" ? "kunden" : null;
  if (!ziel) return NextResponse.json({ error: "Ungültige Anfrage" }, { status: 400, headers });
  const allowed = ziel === "kunden" ? auth.can("patients.read") : auth.can("invoices.read");
  if (!allowed) return NextResponse.json({ error: "Kein Zugriff" }, { status: 403, headers });
  const extra = TARGETS[ziel];
  const value = data[extra];
  const href = returnPath(`/${ziel}`, {
    s: sealSearch(auth, typeof data.q === "string" ? data.q : ""),
    [extra]: typeof value === "string" && /^[a-z]{1,20}$/.test(value) ? value : "",
  });
  // relatives Ziel: unabhängig von Proxy und Host
  return json ? NextResponse.json({ href }, { headers }) : new NextResponse(null, { status: 303, headers: { ...headers, Location: href } });
}
