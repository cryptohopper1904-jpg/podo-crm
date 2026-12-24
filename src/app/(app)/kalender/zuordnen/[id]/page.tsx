import { notFound } from "next/navigation";
import { and, asc, eq, isNull } from "drizzle-orm";
import { Card, CardTitle, PageHeader } from "@/components/ui";
import { withOrg } from "@/db";
import { appointments, calendarFeedEvents, calendarFeeds, patients } from "@/db/schema";
import { requireAuth } from "@/lib/auth/session";
import { berlinDateIso, dateDe, timeDe } from "@/lib/format";
import { appointmentView } from "@/server/medical-view";
import { AssignForm } from "./assign-form";

export const metadata = { title: "Patient:in zuordnen" };

/** Importierter Termin (Kalender-Abo) → Patient:in. Zuordnung nur manuell, nie automatisch. */
export default async function AssignFeedAppointmentPage(props: PageProps<"/kalender/zuordnen/[id]">) {
  const auth = await requireAuth("appointments.write");
  const { id } = await props.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const org = auth.organization.id;
  const data = await withOrg(org, async (tx) => {
    const [row] = await tx
      .select({ a: appointments, feedLabel: calendarFeeds.label })
      .from(appointments)
      .innerJoin(calendarFeedEvents, and(eq(calendarFeedEvents.organizationId, org), eq(calendarFeedEvents.appointmentId, appointments.id)))
      .innerJoin(calendarFeeds, eq(calendarFeeds.id, calendarFeedEvents.feedId))
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, id)));
    if (!row) return null;
    const pts = await tx
      .select({ id: patients.id, number: patients.number, firstName: patients.firstName, lastName: patients.lastName })
      .from(patients)
      .where(and(eq(patients.organizationId, org), isNull(patients.archivedAt)))
      .orderBy(asc(patients.lastName))
      .limit(2000);
    return { ...row, pts };
  });
  if (!data) notFound();
  const a = appointmentView(auth, data.a);
  return (
    <div className="max-w-4xl">
      <PageHeader title="Patient:in zuordnen" subtitle={`aus Kalender-Abo „${data.feedLabel}“`} back={{ href: `/kalender?datum=${berlinDateIso(a.startsAt)}`, label: "Kalender" }} />
      <Card className="mb-4">
        <CardTitle>{a.title ?? "(ohne Titel)"}</CardTitle>
        <p className="text-sm">{dateDe(a.startsAt)}, {timeDe(a.startsAt)}–{timeDe(a.endsAt)}</p>
        {a.notes ? <p className="mt-2 whitespace-pre-line text-sm text-muted">{a.notes}</p> : null}
      </Card>
      <Card>
        <p className="mb-4 text-sm text-muted">
          PodoHero ordnet Termine aus dem Kalender-Abo <strong>nie automatisch</strong> zu – auch nicht bei gleichem Namen. Bitte die richtige
          Patient:in prüfen (z. B. Geburtsdatum in Doctolib) und hier auswählen. Uhrzeit und Titel bleiben weiterhin mit dem Kalender abgeglichen.
        </p>
        {a.patientId ? <p className="mb-4 text-sm font-semibold">Bereits zugeordnet – eine neue Auswahl ersetzt die Zuordnung.</p> : null}
        <AssignForm appointmentId={a.id} patients={data.pts} />
      </Card>
    </div>
  );
}
