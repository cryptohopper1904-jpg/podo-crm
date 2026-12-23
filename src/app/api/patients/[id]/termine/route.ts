import { NextResponse, type NextRequest } from "next/server";
import { slipIcs, slipIcsFilename } from "@/lib/appointment-slip";
import { audit } from "@/lib/audit";
import { downloadAllowed, SUPPORT_DOWNLOAD_DENIED } from "@/lib/auth/access";
import { getAuth } from "@/lib/auth/session";
import { berlinDateIso } from "@/lib/format";
import { appointmentSlip } from "@/server/appointment-slip";

/**
 * Kalenderdatei (.ics) mit den kommenden Terminen einer Person – zum Herunterladen und Weitergeben an die Patient:in.
 * Titel neutral („Termin Praxis <Name>“), keine Leistung, keine Notiz, kein Name der Person (auch nicht im Dateinamen).
 * `?termin=<id>`: nur dieser Termin. Jeder Download steht im Protokoll (appointment.ics). Nicht cachen.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/patients/[id]/termine">) {
  const { id } = await ctx.params;
  const auth = await getAuth();
  if (!auth || !auth.can("appointments.read") || !auth.can("patients.read")) return NextResponse.json({ error: "Kein Zugriff" }, { status: 403 });
  if (!downloadAllowed(auth, "appointment_ics")) return NextResponse.json({ error: SUPPORT_DOWNLOAD_DENIED }, { status: 403 });
  const data = await appointmentSlip(auth, id, req.nextUrl.searchParams.get("termin"));
  if (!data || data.appointments.length === 0) return NextResponse.json({ error: "Kein kommender Termin gefunden." }, { status: 404 });
  // wer hat wann Termine welcher Akte heruntergeladen – ohne Zeiten und Inhalte
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "appointment.ics", entity: "patient", entityId: id, meta: { count: data.appointments.length } });
  const filename = slipIcsFilename(data.appointments.map((a) => berlinDateIso(a.startsAt)));
  return new NextResponse(slipIcs(data.practice, data.appointments), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
