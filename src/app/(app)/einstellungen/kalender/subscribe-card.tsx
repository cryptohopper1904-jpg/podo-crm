import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { ActionForm } from "@/components/action-form";
import { Button, Card, CardTitle } from "@/components/ui";
import { db } from "@/db";
import { users } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { calendarSubscribeLinks } from "@/lib/calendar-subscribe";
import { calendarToken } from "@/lib/calendar-token";
import { calendarFeedLinkAction } from "./actions";
import { CopyFeedLink } from "./copy-link";

const linkClass = "inline-flex h-11 items-center rounded-xl border border-border bg-surface px-4 text-[15px] font-semibold hover:bg-surface-2";

/**
 * Eigene Termine in Apple, Google, Microsoft 365 & Co. abonnieren (persönlicher iCal-Feed, nur Initialen und Leistungskürzel).
 * Nur mit integrations.manage (Inhaber:in): Für AVV und Schweigepflicht gegenüber dem Kalender-Anbieter steht die Praxis ein.
 * Die Route prüft das Recht bei jedem Abruf erneut.
 */
export async function SubscribeCard({ auth }: { auth: AuthContext }) {
  if (!auth.can("integrations.manage")) return null;
  // im Support-Modus gehört das Konto einem Plattform-Admin – dessen Link hat in der Praxis nichts zu suchen
  if (auth.support) {
    return (
      <Card id="abonnieren" className="scroll-mt-24">
        <CardTitle>Kalender abonnieren</CardTitle>
        <p className="text-sm text-muted">Im Support-Modus nicht verfügbar.</p>
      </Card>
    );
  }
  // Link nur mit Zufallskomponente der Person (users.calendar_feed_nonce); ohne sie gibt es keinen Feed
  const [me] = await db.select({ nonce: users.calendarFeedNonce }).from(users).where(eq(users.id, auth.user.id)).limit(1);
  const h = await headers();
  const origin = process.env.PUBLIC_URL?.replace(/\/$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host") ?? "localhost"}`;
  let feedUrl: string | null = null;
  let keyMissing = false;
  if (me?.nonce) {
    try {
      feedUrl = `${origin}/api/calendar/${calendarToken(auth.user.id, me.nonce)}.ics`;
    } catch {
      keyMissing = true;
    }
  }
  const links = feedUrl ? calendarSubscribeLinks(feedUrl) : null;
  return (
    <Card id="abonnieren" className="scroll-mt-24">
      <CardTitle>Kalender abonnieren</CardTitle>
      <p className="mb-3 text-sm">
        Zeigt die Termine, bei denen du als Behandler:in eingetragen bist, in deinem eigenen Kalender auf Handy oder Computer – die letzten 30 und die
        nächsten 120 Tage. Arbeitest du mit diesem Konto in mehreren Praxen, sind die Termine aller Praxen enthalten, in denen du Inhaber:in bist.
        Änderungen kommen automatisch an. Das Abo ist nur zum Ansehen, geändert wird in PodoHero.
      </p>
      <p className="mb-3 rounded-xl bg-warn-soft p-3 text-sm text-warn-soft-text">
        <strong>Datenschutz:</strong> Im Abo stehen keine Namen, sondern nur Initialen, Uhrzeit und Leistungskürzel. Auch das können Gesundheitsdaten
        sein, und der Kalender-Anbieter speichert sie. Nutze deshalb ein geschäftliches Konto mit Auftragsverarbeitungsvertrag (AVV), kein privates.
        Richte das Abo nur an deinem eigenen Gerät ein, denn der Link kann im Browserverlauf bleiben.
      </p>
      {keyMissing ? (
        <p className="text-sm text-danger">Der Abo-Link ist auf diesem Server nicht eingerichtet (APP_ENCRYPTION_KEY fehlt).</p>
      ) : feedUrl && links ? (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            <a href={links.apple} className={linkClass}>Apple (iPhone, iPad, Mac)</a>
            <a href={links.google} target="_blank" rel="noopener noreferrer" className={linkClass}>Google Kalender</a>
            <a href={links.microsoft365} target="_blank" rel="noopener noreferrer" className={linkClass}>Outlook (Microsoft 365)</a>
          </div>
          <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-muted">
            <li>Google: bitte am Computer öffnen, die Google-App kann keine Abos hinzufügen. Danach erscheint der Kalender auch auf dem Handy.</li>
            <li>Andere Kalender-App: Link kopieren und dort unter „Kalender abonnieren“ oder „Per URL hinzufügen“ einfügen.</li>
            <li>Wie oft neu abgerufen wird, bestimmt der Kalender-Anbieter. Bei Google kann es bis zu einem Tag dauern.</li>
          </ul>
          <CopyFeedLink url={feedUrl} />
          <code className="mt-2 block break-all rounded-xl bg-surface-2 p-3 text-xs">{feedUrl}</code>
        </>
      ) : (
        <p className="rounded-xl bg-info-soft p-3 text-sm text-info-soft-text">
          Erzeuge zuerst deinen persönlichen Abo-Link. Danach fügst du den Kalender mit einem Klick bei Apple, Google oder Outlook hinzu.
        </p>
      )}
      <div className="mt-3">
        {/* ein Formular: so bleibt nach dem Abschalten die passende Meldung stehen */}
        <ActionForm
          action={calendarFeedLinkAction}
          submit={feedUrl ? "Link neu erzeugen" : "Link erzeugen"}
          variant={feedUrl ? "secondary" : "primary"}
          className="flex flex-col gap-2"
          extra={feedUrl ? <Button type="submit" name="intent" value="off" variant="secondary">Abo abschalten</Button> : null}
        >
          {null}
        </ActionForm>
      </div>
      <p className="mt-2 text-[13px] text-muted">
        Den Link wie ein Passwort behandeln und nicht weitergeben. „Link neu erzeugen“ macht den bisherigen Link ungültig; beim Sperren des Zugangs und
        beim Ändern oder Zurücksetzen des Passworts wird er automatisch verworfen.
        Entferne den Kalender danach auch in der Kalender-App, denn schon übertragene Termine können dort stehen bleiben.
      </p>
    </Card>
  );
}
