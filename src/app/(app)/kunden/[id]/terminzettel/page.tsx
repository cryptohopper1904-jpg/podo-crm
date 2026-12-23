import { notFound } from "next/navigation";
import { CalendarDays } from "lucide-react";
import { PracticeLogo } from "@/components/practice-logo";
import { PrintButton } from "@/components/print-button";
import { BackLink, Empty } from "@/components/ui";
import { practiceAddress, SLIP_CANCEL_HINT } from "@/lib/appointment-slip";
import { requireAuth } from "@/lib/auth/session";
import { downloadAllowed } from "@/lib/auth/access";
import { fullName, timeDe, TZ } from "@/lib/format";
import { appointmentSlip } from "@/server/appointment-slip";

export const metadata = { title: "Terminzettel" };

const dayLong = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });

/**
 * Terminzettel für Patient:innen (Druckansicht, „als PDF speichern“ über den Druckdialog).
 * Datensparsam: Name, Datum, Uhrzeit, Praxisname, Adresse, Telefon – keine Leistung, keine Gesundheitsangabe.
 * `?termin=<id>`: nur dieser Termin; sonst alle kommenden (geplant/bestätigt). Texte in der Sie-Form.
 */
export default async function AppointmentSlipPage(props: PageProps<"/kunden/[id]/terminzettel">) {
  const { id } = await props.params;
  const sp = await props.searchParams;
  const only = typeof sp.termin === "string" ? sp.termin : null;
  const auth = await requireAuth("appointments.read");
  if (!auth.can("patients.read")) notFound();
  const data = await appointmentSlip(auth, id, only);
  if (!data) notFound();
  const { practice, appointments: appts } = data;
  const address = practiceAddress(practice);
  const back = only ? { href: `/kalender/termin/${only}`, label: "Termin" } : { href: `/kunden/${id}`, label: `Akte ${fullName(data.patient)}` };
  const icsHref = `/api/patients/${id}/termine${only ? `?termin=${only}` : ""}`;

  return (
    <article className="mx-auto max-w-xl bg-surface p-6 sm:p-8 print:max-w-none print:p-0">
      <div className="no-print mb-6 flex flex-wrap items-center justify-between gap-3">
        <BackLink {...back} />
        {appts.length ? (
          <div className="flex flex-wrap gap-2">
            {downloadAllowed(auth, "appointment_ics") ? (
              <a
                href={icsHref}
                download
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 text-[15px] font-semibold whitespace-nowrap text-text hover:bg-surface-2"
              >
                <CalendarDays size={18} aria-hidden /> Kalenderdatei (.ics)
              </a>
            ) : null}
            <PrintButton label="Terminzettel drucken" />
          </div>
        ) : null}
      </div>
      {appts.length === 0 ? (
        <Empty title="Kein kommender Termin">Für diese Person ist kein geplanter oder bestätigter Termin in der Zukunft eingetragen.</Empty>
      ) : (
        <div className="break-inside-avoid rounded-2xl border border-border p-6 print:rounded-none print:border-0 print:p-0">
          <header className="flex items-start gap-4 border-b border-border pb-4">
            <div className="min-w-0 flex-1">
              <p className="font-display text-2xl font-semibold tracking-tight wrap-break-word">{practice.name}</p>
              <p className="mt-1 text-sm text-muted">{appts.length === 1 ? "Ihr nächster Termin" : "Ihre nächsten Termine"}</p>
            </div>
            <PracticeLogo organizationId={auth.organization.id} kind="compact" alt={practice.name} className="h-12 w-auto max-w-24 print:h-10" />
          </header>
          <p className="mt-4 text-[15px]">
            <span className="text-muted">Termin für </span>
            <span className="font-semibold wrap-break-word">{fullName(data.patient)}</span>
          </p>
          <ul className="mt-3 flex flex-col">
            {appts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-border py-3 first:border-t-0">
                <span className="text-lg font-semibold">{dayLong.format(a.startsAt)}</span>
                <span className="text-lg font-semibold tabular-nums">
                  {timeDe(a.startsAt)} Uhr{a.homeVisit ? <span className="ml-2 text-sm font-normal text-muted">Hausbesuch</span> : null}
                </span>
              </li>
            ))}
          </ul>
          <footer className="mt-4 border-t border-border pt-4 text-sm">
            <p>{SLIP_CANCEL_HINT}</p>
            <p className="mt-3 font-semibold wrap-break-word">{practice.name}</p>
            {address ? <p className="wrap-break-word">{address}</p> : null}
            {practice.phone ? <p>Telefon: {practice.phone}</p> : null}
          </footer>
        </div>
      )}
    </article>
  );
}
