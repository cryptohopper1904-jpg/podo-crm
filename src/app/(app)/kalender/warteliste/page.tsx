import Link from "next/link";
import { Phone } from "lucide-react";
import { Badge, Button, Card, CardTitle, Empty, LinkButton, PageHeader, contentNarrow } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { dateDe, timeDe } from "@/lib/format";
import { CHANNEL_LABEL } from "@/lib/reminders";
import { notifyLabel } from "@/lib/waitlist";
import { telHref } from "@/lib/website";
import { openOffers, waitlistOverview } from "@/server/waitlist";
import { resolveWaitlistAction } from "../../kunden/[id]/waitlist-actions";

export const metadata = { title: "Warteliste" };

const item = "flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border py-3 first:border-t-0";
const nameLink = "inline-flex min-h-11 items-center font-semibold hover:text-primary";

/** Warteliste der Praxis: wer wartet, seit wann, mit welchen Wünschen – und welche Angebote gerade laufen. */
export default async function WaitlistPage() {
  const auth = await requireAuth("appointments.write");
  const [entries, offers] = await Promise.all([waitlistOverview(auth), openOffers(auth)]);
  const offered = new Set(offers.map((o) => o.patientId));
  const canOpen = auth.can("patients.read");
  const name = (patientId: string, label: string) => (canOpen ? <Link href={`/kunden/${patientId}`} className={nameLink}>{label}</Link> : <span className="font-semibold">{label}</span>);
  return (
    <div className={contentNarrow}>
      <PageHeader title="Warteliste" subtitle={entries.length === 1 ? "1 Eintrag" : `${entries.length} Einträge`} back={{ href: "/kalender", label: "Kalender" }} />
      {offers.length ? (
        <Card className="mb-6">
          <CardTitle>Laufende Angebote</CardTitle>
          <ul>
            {offers.map((o) => (
              <li key={o.id} data-testid="warteliste-angebot" className={item}>
                <div className="min-w-0 flex-[1_1_16rem]">
                  {name(o.patientId, [o.firstName, o.lastName].filter(Boolean).join(" "))}
                  <p className="text-sm text-muted">
                    Freier Termin {dateDe(o.startsAt)}, {timeDe(o.startsAt)} Uhr{o.channel ? ` · per ${CHANNEL_LABEL[o.channel] ?? o.channel}` : ""} · gilt bis {dateDe(o.expiresAt)}, {timeDe(o.expiresAt)} Uhr
                  </p>
                </div>
                <LinkButton variant="secondary" href={`/kalender/termin/${o.appointmentId}`}>Termin</LinkButton>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card>
        <CardTitle>Wer wartet</CardTitle>
        {entries.length === 0 ? (
          <Empty title="Niemand auf der Warteliste">Eintragen kannst du in der Akte unter „Warteliste“. Wird ein passender Termin frei, geht automatisch ein Angebot raus, wenn die Person das möchte.</Empty>
        ) : (
          <ul>
            {entries.map((e) => {
              const tel = telHref(e.phone);
              return (
                <li key={e.id} data-testid="warteliste-eintrag" className={item}>
                  <div className="min-w-0 flex-[1_1_16rem]">
                    <div className="flex flex-wrap items-center gap-x-2">
                      {name(e.patientId, e.name)}
                      {offered.has(e.patientId) ? <Badge tone="info">Angebot läuft</Badge> : null}
                    </div>
                    <p className="text-sm">{e.wishes}</p>
                    <p className="text-sm text-muted">wartet seit {dateDe(e.createdAt)}{e.note ? ` · ${e.note}` : ""}</p>
                    <p className="text-sm text-muted">{notifyLabel(e.notifyWanted)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {tel ? (
                      <LinkButton href={tel} aria-label={`${e.name} anrufen`}>
                        <Phone size={18} aria-hidden /> Anrufen
                      </LinkButton>
                    ) : canOpen ? (
                      <span className="text-sm text-muted">keine Telefonnummer</span>
                    ) : null}
                    <form action={resolveWaitlistAction}>
                      <input type="hidden" name="id" value={e.id} />
                      <input type="hidden" name="patientId" value={e.patientId} />
                      <Button type="submit" variant="secondary" aria-label={`Eintrag von ${e.name} erledigt`}>Erledigt</Button>
                    </form>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <p className="mt-4 text-sm text-muted">Angebote gehen nur an Personen, die um eine Nachricht gebeten und dem Weg (E-Mail, SMS oder WhatsApp) zugestimmt haben. Bei älteren Einträgen ist der Wunsch nicht festgehalten; sie bekommen weiter Angebote, wenn eine Einwilligung vorliegt. Alle anderen erscheinen als Anruf-Vorschlag im Posteingang.</p>
    </div>
  );
}
