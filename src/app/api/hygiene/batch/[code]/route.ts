import { NextResponse, type NextRequest } from "next/server";
import { getAuth } from "@/lib/auth/session";
import { normalizeBatchCode } from "@/lib/hygiene-rules";
import { isIsoDay } from "@/lib/treatment-date";
import { BATCH_CODE_RE, batchStatus } from "@/server/hygiene";

/**
 * Status einer Sterilgut-Charge für den Hinweis im Doku-Formular.
 * Antwort: { code, ok, reason: null|"unknown"|"rejected"|"pending"|"expired", message, result, expiresAt }
 * Enthält keine Patientendaten.
 */
const INVALID = "Chargennummer nicht lesbar (erlaubt: Buchstaben, Ziffern, Punkt, Binde- und Unterstrich).";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/hygiene/batch/[code]">) {
  const auth = await getAuth();
  if (!auth || !auth.can("medical.read")) return NextResponse.json({ error: "Keine Berechtigung, Chargen zu prüfen." }, { status: 403 });
  const { code: raw } = await ctx.params;
  let code: string;
  try {
    code = normalizeBatchCode(decodeURIComponent(raw));
  } catch {
    return NextResponse.json({ error: INVALID }, { status: 400 });
  }
  if (!BATCH_CODE_RE.test(code)) return NextResponse.json({ error: INVALID }, { status: 400 });
  // Behandlungstag beim Nachtragen (?datum=JJJJ-MM-TT) – wie beim Speichern (src/server/records.ts); sonst heute
  const day = req.nextUrl.searchParams.get("datum");
  const status = await batchStatus(auth.organization.id, code, day && isIsoDay(day) ? day : undefined);
  return NextResponse.json(status, { headers: { "Cache-Control": "private, no-store" } });
}
