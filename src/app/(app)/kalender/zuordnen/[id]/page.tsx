import { notFound } from "next/navigation";
import { SOURCE } from "@/components/appointment-row";
import { Card, CardTitle, LinkButton, PageHeader } from "@/components/ui";
import { appointmentNotes, needsConfirmation } from "@/lib/appointment-confirm";
import { requireAuth } from "@/lib/auth/session";
import { dateDe, fullName, timeDe } from "@/lib/format";
import { getAppointment } from "@/server/appointments";
import { AssignForm } from "./assign-form";

export const metadata = { title: "Patient:in zuordnen" };

/** Termin (Kalender-Abo, Online-Buchung, KI-Telefon, eigener) → Patient:in. Zuordnung nur manuell, nie automatisch. */
export default async function AssignAppointmentPage(props: PageProps<"/kalender/zuordnen/[id]">) {
  const auth = await requireAuth("appointments.write");
  const { id } = await props.params;
  const data = await getAppointment(auth, id);
  if (!data) notFound();
  const { appointment: a, patient, feed } = data;
  const notes = appointmentNotes(a, !!patient);
  return (
    <div className="max-w-4xl">
      <PageHeader title="Patient:in zuordnen" subtitle={feed ? `aus Kalender-Abo „${feed.label}“` : (SOURCE[a.source] ?? a.source)} back={{ href: `/kalender/termin/${a.id}`, label: "Termin" }} />
      <Card className="mb-4">
        <CardTitle>{a.title ?? "(ohne Titel)"}</CardTitle>
        <p className="text-sm">{dateDe(a.startsAt)}, {timeDe(a.startsAt)}–{timeDe(a.endsAt)}</p>
        {notes ? <p className="mt-2 whitespace-pre-line text-sm text-muted">{notes}</p> : null}
      </Card>
      <Card>
        <p className="mb-4 text-sm text-muted">
          {feed ? (
            <>
              PodoHero ordnet Termine aus dem Kalender-Abo <strong>nie automatisch</strong> zu – auch nicht bei gleichem Namen. Bitte die richtige
              Patient:in prüfen (z. B. Geburtsdatum in Doctolib) und hier auswählen. Uhrzeit und Titel bleiben weiterhin mit dem Kalender abgeglichen.
            </>
          ) : (
            <>Bitte die richtige Patient:in prüfen (z. B. Geburtsdatum oder Telefonnummer) und hier auswählen.</>
          )}
        </p>
        {patient ? <p className="mb-4 text-sm font-semibold">Zugeordnet: {fullName(patient)} (Nr. {patient.number}) – eine neue Auswahl ersetzt die Zuordnung.</p> : null}
        <AssignForm appointmentId={a.id} currentPatientId={a.patientId} past={a.startsAt < new Date()} />
        {patient && needsConfirmation(a) ? (
          <div className="mt-4 border-t border-border pt-4">
            <LinkButton href={`/kalender/termin/${a.id}`}>Weiter: Termin bestätigen</LinkButton>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
