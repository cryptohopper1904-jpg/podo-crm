import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { withOrg } from "@/db";
import { appointments, braceEpisodes, integrationConnections, patients, services } from "@/db/schema";
import { RiskBadges } from "@/components/risk-badges";
import { LastFindingCard } from "@/components/last-finding";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth/session";
import { feature } from "@/lib/features";
import { berlinDateIso, fullName, timeDe } from "@/lib/format";
import { appointmentLinkable, earliestTreatmentDay } from "@/lib/treatment-date";
import { invoicedAppointmentIdsInTx } from "@/server/appointment-invoiced";
import { backdatablePrescriptions } from "@/server/prescriptions";
import { undocumentedAppointments } from "@/server/records";
import { lastFinding } from "@/server/last-finding";
import { canEditSnippets, listDocSnippets } from "@/server/doc-snippets";
import { DokuForm } from "../doku-form";
import { BackLink, pageTitleCls } from "@/components/ui";

export const metadata = { title: "Behandlung dokumentieren" };

export default async function NewRecordPage(props: PageProps<"/kunden/[id]/doku/neu">) {
  const { id } = await props.params;
  const sp = await props.searchParams;
  const appointmentId = typeof sp.termin === "string" ? sp.termin : undefined;
  const auth = await requireAuth("medical.write");
  const org = auth.organization.id;
  const data = await withOrg(org, async (tx) => {
    const [p] = await tx.select().from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, id)));
    if (!p) return null;
    const svc = await tx.select({ id: services.id, code: services.code, name: services.name }).from(services).where(and(eq(services.organizationId, org), eq(services.active, true))).orderBy(asc(services.code));
    const [brace] = await tx.select().from(braceEpisodes).where(and(eq(braceEpisodes.organizationId, org), eq(braceEpisodes.patientId, id), eq(braceEpisodes.status, "active"))).limit(1);
    const [voice] = await tx.select().from(integrationConnections).where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, "transcription")));
    const [appt] = appointmentId && /^[0-9a-f-]{36}$/.test(appointmentId)
      ? await tx.select({ id: appointments.id, prescriptionId: appointments.prescriptionId, status: appointments.status, startsAt: appointments.startsAt }).from(appointments).where(and(eq(appointments.organizationId, org), eq(appointments.id, appointmentId), eq(appointments.patientId, id)))
      : [];
    const vos = feature(auth.organization, "verordnungen") ? await backdatablePrescriptions(tx, org, id, appt?.prescriptionId) : [];
    const openAppointments = await undocumentedAppointments(tx, org, id);
    const invoiced = appt ? (await invoicedAppointmentIdsInTx(tx, org, [appt.id], { deposits: true })).has(appt.id) : false;
    const last = await lastFinding(auth, tx, id);
    return { last, openAppointments, invoiced, p, svc, brace, voiceEnabled: !!voice && voice.status !== "disconnected", vos, defaultVo: appt?.prescriptionId ?? null, appt: appt ?? null };
  });
  if (!data) notFound();
  // der letzte Eintrag wird hier gelesen wie auf seiner eigenen Seite – gleiches Protokoll
  if (data.last) await audit({ organizationId: org, userId: auth.user.id, action: "record.read", entity: "treatment_record", entityId: data.last.id });
  // Behandlungsdatum: Tag des Termins, wenn er sich verknüpfen lässt. Liegt er länger zurück als nachgetragen werden darf,
  // bleibt das Feld leer (mit Hinweis) – „heute“ wäre ein falsches Behandlungsdatum. Ohne Termin: heute.
  const today = berlinDateIso();
  const earliest = earliestTreatmentDay();
  const apptDay = data.appt && appointmentLinkable(data.appt) ? berlinDateIso(data.appt.startsAt) : null;
  const defaultTreatedOn = !apptDay ? today : apptDay >= earliest ? apptDay : "";
  const snippets = await listDocSnippets(auth);
  return (
    <div className="mx-auto max-w-4xl">
      <header className="mb-6">
        <BackLink href={`/kunden/${id}`} label={`Akte ${fullName(data.p)}`} />
        <h1 className={pageTitleCls}>{fullName(data.p)}</h1>
        <div className="mt-2"><RiskBadges flags={data.p.riskFlags} /></div>
      </header>
      {auth.can("medical.read") ? <LastFindingCard patientId={id} last={data.last} risks={data.p.riskFlags} newTab className="mb-6" /> : null}
      <DokuForm
        patientId={id}
        appointment={data.appt ? { id: data.appt.id, day: berlinDateIso(data.appt.startsAt), time: timeDe(data.appt.startsAt), linkable: !!apptDay, invoiced: data.invoiced } : null}
        openAppointments={data.openAppointments}
        services={data.svc}
        activeBrace={data.brace ? { id: data.brace.id, side: data.brace.side, toe: data.brace.toe, braceType: data.brace.braceType, stage: data.brace.stage } : null}
        voiceEnabled={data.voiceEnabled}
        prescriptions={data.vos}
        defaultPrescriptionId={data.defaultVo}
        treatedOn={{ value: defaultTreatedOn, min: earliest, max: today }}
        patientName={[data.p.firstName, data.p.lastName].filter(Boolean).join(" ")}
        snippets={snippets}
        canEditSnippets={canEditSnippets(auth) && !auth.readOnly}
      />
    </div>
  );
}
