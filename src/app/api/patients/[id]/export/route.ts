import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { downloadAllowed, SUPPORT_DOWNLOAD_DENIED } from "@/lib/auth/access";
import { getAuth } from "@/lib/auth/session";
import { patientExport } from "@/server/patient-export";

/** Auskunft nach Art. 15 DSGVO / Kopie nach § 630g BGB – maschinenlesbar (Art. 20), Inhalt: src/server/patient-export.ts */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/patients/[id]/export">) {
  const { id } = await ctx.params;
  const auth = await getAuth();
  if (!auth || !auth.can("medical.read") || !auth.can("patients.read")) return NextResponse.json({ error: "Kein Zugriff" }, { status: 403 });
  if (!downloadAllowed(auth, "patient_export")) return NextResponse.json({ error: SUPPORT_DOWNLOAD_DENIED }, { status: 403 });
  const org = auth.organization;
  const data = await patientExport(org, id, auth.can);
  if (!data) return NextResponse.json({ error: "Nicht gefunden" }, { status: 404 });
  await audit({ organizationId: org.id, userId: auth.user.id, action: "patient.export", entity: "patient", entityId: id });
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="auskunft-${data.person.number}${data.unvollstaendig ? "-unvollstaendig" : ""}.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
