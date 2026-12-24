import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/session";
import { newAppointmentData } from "../data";

/**
 * GET /kalender/neu/daten[?patient=<Kennung>] → Leistungen, Team und ggf. die vorausgewählte Person für das Fenster
 * „Neuer Termin“ im Kalender. In der Adresse steht nur die Kennung, nie ein Name.
 * Gleiche Rechte wie die Seite /kalender/neu (appointments.write); nicht zwischenspeichern.
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth("appointments.write");
  return NextResponse.json(await newAppointmentData(auth, req.nextUrl.searchParams.get("patient")), { headers: { "Cache-Control": "private, no-store" } });
}
