import Link from "next/link";
import { eq } from "drizzle-orm";
import { Download } from "lucide-react";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import { Badge, Card, CardTitle } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { dateDe } from "@/lib/format";
import { CASH_REGISTER_NOTE, DELETION_GRACE_DAYS, deletionDueAt, isWithinGrace, platformDeletion } from "@/lib/org-deletion";
import { accessMode } from "@/lib/plans";
import { isAutoDeletion } from "@/lib/readonly-expiry";
import { CANCEL_FAILED_MESSAGE, cancelStateFromSettings, hasRunningSubscription } from "@/lib/subscription-cancel";
import { readonlyDeletionNotice } from "@/server/readonly-expiry";
import { DeletionCancel, DeletionRequest } from "./deletion-panel";

export const metadata = { title: "Daten & Kündigung" };

function RetentionNotice() {
  return (
    <div className="rounded-xl bg-warn-soft p-4 text-sm text-warn-soft-text">
      <p className="font-semibold">Deine Aufbewahrungspflichten bleiben bestehen</p>
      <ul className="mt-2 list-disc pl-5">
        <li>Behandlungsdokumentation: <strong>10 Jahre</strong> nach Abschluss der Behandlung (§ 630f Abs. 3 BGB)</li>
        <li>
          Rechnungen, Quittungen, Zahlungsbelege und andere Buchungsbelege: <strong>8 Jahre</strong> ab Ende des Ausstellungsjahres (§ 147 AO, § 14b UStG)
        </li>
        <li>Bücher, Jahresabschlüsse und Kassenaufzeichnungen (Einzelaufzeichnungen, TSE-/DSFinV-K-Export): <strong>10 Jahre</strong> (§ 147 AO)</li>
        <li>
          Arbeitsanweisungen und Organisationsunterlagen (Verfahrensdokumentation, Einrichtungsprotokolle der Kasse, Kassenmeldung ans Finanzamt,
          Angaben zum TSE-Zertifikat): <strong>10 Jahre</strong> (§ 147 AO)
        </li>
      </ul>
      <p className="mt-2">
        Steuerliche Fristen enden frühestens zu diesem Zeitpunkt – solange die Unterlagen für eine noch offene Steuerfestsetzung von Bedeutung sind, laufen
        sie nicht ab (Ablaufhemmung, § 147 Abs. 3 S. 5 AO).
      </p>
      <p className="mt-2">
        Datenschutz: Archivierte Belege (Original-PDF) und die beim Ausstellen festgehaltenen Empfängerangaben bleiben auch nach dem Löschen der
        Kontaktdaten einer Person mindestens bis zum Fristende erhalten – sie werden nur noch für diese Aufbewahrungspflicht verarbeitet (Art. 17
        Abs. 3 lit. b DSGVO, § 147 AO). Die Löschung nach Fristablauf erfolgt derzeit nicht automatisch, sondern auf Antrag.
      </p>
      <p className="mt-2">
        Diese Pflichten treffen die Praxis. Erstelle deshalb <strong>vor</strong> der Kündigung einen vollständigen Export und bewahre ihn sicher
        auf. Wir löschen alle Daten {DELETION_GRACE_DAYS} Tage nach dem Antrag endgültig (spätestens 14 Tage danach). Verschlüsselte Datensicherungen laufen
        spätestens 30 Tage nach der Löschung aus. Eine Kopie für dich bewahren wir nicht auf. Ohne Löschantrag bleibt die Praxis nach Vertragsende
        höchstens 12 Monate im Nur-Lesen-Modus und wird dann gelöscht (Ankündigung mindestens 30 Tage vorher).
      </p>
      <p className="mt-2">
        Der Komplett-Export enthält <strong>nicht</strong> den DSFinV-K-Export (Kasse → DSFinV-K-Export, ggf. mehrere Zeiträume – max. 3 Jahre je
        Export) und den TSE-Export (bei deinem TSE-Anbieter): Erstelle beide für <strong>alle Zeiträume bis zur Kündigung</strong> separat und
        bewahre sie 10 Jahre auf – nach der Löschung lassen sie sich über PodoHero nicht mehr erzeugen.
      </p>
      <p className="mt-2" data-testid="kassenabmeldung">{CASH_REGISTER_NOTE}</p>
    </div>
  );
}

export default async function DataSettings() {
  const auth = await requireAuth("settings.manage");
  if (auth.role !== "owner" || auth.support) {
    return (
      <Card>
        <CardTitle>Daten & Kündigung</CardTitle>
        <p className="text-sm text-muted">Vollständiger Export und Kündigung sind nur für Inhaber:innen der Praxis möglich.</p>
      </Card>
    );
  }
  const [org] = await db
    .select({
      name: organizations.name,
      at: organizations.deletionRequestedAt,
      plan: organizations.plan,
      subscriptionStatus: organizations.subscriptionStatus,
      stripeSubscriptionId: organizations.stripeSubscriptionId,
      currentPeriodEnd: organizations.currentPeriodEnd,
      pastDueSince: organizations.pastDueSince,
      trialEndsAt: organizations.trialEndsAt,
      seats: organizations.seats,
      settings: organizations.settings,
    })
    .from(organizations)
    .where(eq(organizations.id, auth.organization.id));
  const requestedAt = org?.at ?? null;
  const auto = isAutoDeletion(org?.settings);
  const platform = platformDeletion(org?.settings, requestedAt);
  const expiry = await readonlyDeletionNotice(auth.organization.id);
  const running = !!org && hasRunningSubscription(org);
  // Abo bzw. Testphase beendet (Nur-Lesen-Modus): bis zur Löschung nur lesen und exportieren (Recht R-6)
  const readonly = !!org && accessMode(org).mode === "readonly";
  const cancel = cancelStateFromSettings(org?.settings);
  const periodEnd = org?.currentPeriodEnd ? dateDe(org.currentPeriodEnd) : "Ende des Abrechnungszeitraums";
  const aboLink = <Link href="/einstellungen/abo" className="font-semibold underline">Abo</Link>;

  return (
    <div className="flex flex-col gap-6">
      {requestedAt && auto ? (
        <Card className="border-danger/50" data-testid="auto-loeschung">
          <CardTitle>Löschung angekündigt <Badge tone="accent">Nur-Lesen-Modus endet</Badge></CardTitle>
          <p className="text-[15px]">
            {expiry?.kind === "trial"
              ? "Deine Testphase ist beendet. Der Nur-Lesen-Modus endet grundsätzlich 12 Monate nach Ende der Testphase;"
              : "Dein Vertrag ist beendet. Der Nur-Lesen-Modus endet grundsätzlich 12 Monate nach Vertragsende;"}{" "}
            wir löschen deine Praxis am <strong>{dateDe(deletionDueAt(requestedAt))}</strong> endgültig (spätestens 14 Tage danach) – mit allen
            Daten, Fotos und Zugängen. Bis dahin kannst du alles lesen und exportieren – erstelle jetzt den vollständigen Export.
          </p>
          <p className="mt-2 text-[15px]">
            Möchtest du PodoHero weiter nutzen, wähle unter <Link href="/einstellungen/abo" className="font-semibold text-primary underline">Abo</Link> einen
            Tarif (bis 20 Patient:innen auch kostenlos) – dann entfällt die Löschung.
          </p>
        </Card>
      ) : requestedAt && platform === "test" ? (
        <Card className="border-danger/50">
          <CardTitle>Testpraxis wird gelöscht</CardTitle>
          <p className="text-[15px]">
            PodoHero hat diese Testpraxis am <strong>{dateDe(requestedAt)}</strong> zur Löschung vorgemerkt. Sie wird im nächsten nächtlichen Lauf mit allen
            Daten und Zugängen endgültig gelöscht. Enthält sie echte Daten, nimm die Löschung jetzt zurück.
          </p>
          <div className="mt-4"><DeletionCancel /></div>
        </Card>
      ) : requestedAt ? (
        <Card className="border-danger/50">
          <CardTitle>Löschung beantragt <Badge tone="accent">Karenzzeit</Badge></CardTitle>
          <p className="text-[15px]">
            {platform ? "Von PodoHero eingetragen am" : "Beantragt am"} <strong>{dateDe(requestedAt)}</strong>. Wir löschen die Praxis am <strong>{dateDe(deletionDueAt(requestedAt))}</strong> endgültig
            (spätestens 14 Tage danach) – mit allen Daten, Fotos und Zugängen. Bis dahin kannst du {readonly ? "lesen" : "weiterarbeiten"} und exportieren.
          </p>
          {running && cancel.cancelAtPeriodEnd ? (
            <p className="mt-2 text-[15px]" data-testid="abo-kuendigung-status">
              Dein Abo ist zum <strong>{periodEnd}</strong> gekündigt; danach wird nichts mehr abgebucht.
              {cancel.reason !== "deletion_request" ? " Die Kündigung wurde separat ausgesprochen und bleibt auch bei einer Rücknahme des Löschantrags bestehen." : null}
            </p>
          ) : running && cancel.error ? (
            <p role="alert" className="mt-3 rounded-xl bg-warn-soft px-4 py-3 text-sm font-medium text-warn-soft-text" data-testid="abo-kuendigung-status">
              {CANCEL_FAILED_MESSAGE} Zum Kündigen: {aboLink}.
            </p>
          ) : running ? (
            <p role="alert" className="mt-3 rounded-xl bg-warn-soft px-4 py-3 text-sm font-medium text-warn-soft-text" data-testid="abo-kuendigung-status">
              Dein Abo ist derzeit nicht gekündigt (z. B. weil die Kündigung im Kundenportal zurückgenommen wurde). Damit nach dem Ende des
              Abrechnungszeitraums nichts mehr abgebucht wird, kündige es unter {aboLink}.
            </p>
          ) : null}
          <div className="mt-4">
            {isWithinGrace(requestedAt) ? (
              <DeletionCancel />
            ) : (
              <p className="text-sm text-muted">Die Karenzzeit ist abgelaufen; die Löschung erfolgt im nächsten Löschlauf.</p>
            )}
          </div>
        </Card>
      ) : null}

      {!requestedAt && expiry ? (
        <Card className="border-danger/50" data-testid="nur-lesen-ablauf">
          <CardTitle>Nur-Lesen-Modus endet</CardTitle>
          <p className="text-[15px]">
            {expiry.kind === "trial"
              ? "Deine Testphase ist beendet. Der Nur-Lesen-Modus endet grundsätzlich 12 Monate nach Ende der Testphase;"
              : "Dein Vertrag ist beendet. Der Nur-Lesen-Modus endet grundsätzlich 12 Monate nach Vertragsende;"}{" "}
            wir löschen deine Praxis am <strong>{dateDe(expiry.deletionAt)}</strong> endgültig (spätestens 14 Tage danach). Erstelle vorher den
            vollständigen Export. Mit einem Tarif unter{" "}
            <Link href="/einstellungen/abo" className="font-semibold text-primary underline">Abo</Link> entfällt die Löschung.
          </p>
        </Card>
      ) : null}

      <Card>
        <CardTitle>Vollständiger Datenexport</CardTitle>
        <p className="text-[15px] text-muted">
          ZIP-Datei mit allen Daten deiner Praxis: jede Tabelle als JSON, alle Fotos und Dokumente entschlüsselt (Ordner je Patientennummer) und eine
          Erläuterung (README.txt). Zugangsdaten, Passwörter und 2FA-Geheimnisse sind nicht enthalten. Der Export wird im Zugriffsprotokoll vermerkt.
        </p>
        <p className="mt-2 text-[15px] text-muted" data-testid="export-belege">
          Rechnungen und Zahlungsbelege sind als Original-PDF mit Prüfsumme enthalten, das Kassenbuch als Tabelle. Den DSFinV-K-Export (Kasse →
          DSFinV-K-Export) und den TSE-Export (bei deinem TSE-Anbieter) erstellst du separat.
        </p>
        <p className="mt-2 text-sm text-muted">Enthält Gesundheitsdaten – nur auf einem verschlüsselten, geschützten Gerät speichern. Höchstens ein Export alle 10 Minuten.</p>
        <a
          href="/api/export/praxis"
          download
          className="mt-4 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-[15px] font-semibold text-on-primary hover:bg-primary-hover"
        >
          <Download size={18} aria-hidden /> Export herunterladen (ZIP)
        </a>
      </Card>

      {!requestedAt ? (
        <Card>
          <CardTitle>Praxis kündigen & löschen</CardTitle>
          <p className="mb-4 text-[15px] text-muted">
            Mit der Kündigung beantragst du die vollständige Löschung deiner Praxis: alle Patient:innen, Doku, Fotos, Rechnungen, Termine und Zugänge.
            Nach {DELETION_GRACE_DAYS} Tagen Karenzzeit wird endgültig gelöscht; bis dahin kannst du den Antrag zurücknehmen. Der Löschantrag gilt
            zugleich als Kündigung deines Abos zum Ende des laufenden Abrechnungszeitraums; danach wird nichts mehr abgebucht. Nimmst du den
            Löschantrag vor dem Ende des Abrechnungszeitraums zurück, gilt auch die Kündigung als zurückgenommen und dein Abo läuft weiter. Ist
            das Abo bereits beendet, kannst du bis zur Löschung lesen und exportieren. Ohne Löschantrag bleibt die Praxis nach Vertragsende im
            Nur-Lesen-Modus, bis du wieder einen Tarif wählst – höchstens 12 Monate. Möchtest du nur das Abo kündigen und deine Daten behalten, nutze „Abo kündigen“ unter{" "}
            <Link href="/einstellungen/abo" className="font-semibold text-primary underline">Abo</Link>.
          </p>
          {running && cancel.cancelAtPeriodEnd ? (
            <p className="mb-4 text-sm text-muted">Hinweis: Dein Abo ist bereits zum {periodEnd} gekündigt. Diese Kündigung bleibt auch bestehen, wenn du einen Löschantrag zurücknimmst.</p>
          ) : null}
          <RetentionNotice />
          <div className="mt-5">
            <DeletionRequest practiceName={org?.name ?? auth.organization.name} />
          </div>
        </Card>
      ) : (
        <RetentionNotice />
      )}
    </div>
  );
}
