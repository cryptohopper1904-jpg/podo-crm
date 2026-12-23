"use client";

import { ActionForm } from "@/components/action-form";
import { Notice } from "@/components/ui";
import { avvBannerNews, LEGAL_VERSIONS } from "@/lib/legal";
import { ONLINE_REQUEST_RETENTION_MONTHS } from "@/lib/online-request";
import { acceptAvvAction } from "./actions";

/**
 * Aktualisierte AVV bestätigen (nur Inhaber:in; über allen Einstellungs-Bereichen und auf „Heute“). Gespeichert werden
 * Version, Zeitpunkt und Person; erst ab RETENTION_MIN_AVV gilt die Standardweisung zur Löschung unbestätigter
 * Online-Anfragen (§ 3 Nr. 4) – der Hinweis dazu erscheint nur, solange die bisherige Zustimmung älter ist, und steht dann
 * immer sichtbar am Knopf (die Zustimmung löst eine Löschung aus; das darf nicht im Aufklapper versteckt sein). Ebenso der Hinweis
 * auf Nur-Lesen-Modus und Löschung nach Vertragsende (§ 10 Nr. 2) bei Zustimmung vor 0.4 (Recht R-1) und auf die Übernahme
 * aus anderer Praxissoftware (§ 2) bei Zustimmung vor 0.5 – reiner Hinweis, der Übernahme-Assistent bleibt nutzbar.
 */
export function AvvBanner({ previous }: { previous: string | null }) {
  const { retention: retentionNew, readonly: readonlyNote, import: importNote } = avvBannerNews(previous);
  return (
    <Notice
      tone="info"
      role="status"
      title={`Neue Fassung des Vertrags zur Datenverarbeitung (AVV) – Version ${LEGAL_VERSIONS.avv}`}
      action={
        <ActionForm action={acceptAvvAction} submit={`AVV ${LEGAL_VERSIONS.avv} akzeptieren`} className="flex flex-col gap-2 sm:max-w-80">
          <input type="hidden" name="avv" value={LEGAL_VERSIONS.avv} />
          {retentionNew ? (
            <p data-testid="avv-loeschhinweis" className="font-semibold">
              Mit der Zustimmung werden nicht zugeordnete Online-Anfragen gelöscht, die älter als {ONLINE_REQUEST_RETENTION_MONTHS} Monate sind.
            </p>
          ) : null}
        </ActionForm>
      }
    >
      <div className="flex flex-wrap items-start gap-x-4">
        {/* Einzeiler: die Änderungen stehen im Aufklapper, der Vertragstext ist immer einen Klick entfernt */}
        <details className="min-w-0 flex-[1_1_100%] sm:flex-[1_1_16rem]">
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-2">Was ändert sich?</summary>
          <p className="pb-2">
            {previous ? `Du hast bisher Version ${previous} akzeptiert. ` : null}
            {retentionNew ? (
              <>
                Neu ist u. a. die Standardweisung, Online-Anfragen, die nicht zu einem Termin oder einer Behandlung geführt haben, {ONLINE_REQUEST_RETENTION_MONTHS} Monate nach Eingang
                automatisch zu löschen (§ 3 Nr. 4). Bis du die neue Fassung akzeptierst, findet diese Löschung für deine Praxis nicht statt. Mit deiner
                Zustimmung werden beim nächsten nächtlichen Lauf auch bestehende Online-Anfragen gelöscht, die älter als {ONLINE_REQUEST_RETENTION_MONTHS} Monate sind und keiner Person
                zugeordnet wurden. Anfragen, die du behalten musst, ordne vorher einer Person zu.{" "}
              </>
            ) : null}
            {readonlyNote ? <span data-testid="avv-neu-nur-lesen">{readonlyNote} </span> : null}
            {importNote ? <span data-testid="avv-neu-uebernahme">{importNote} </span> : null}
          </p>
        </details>
        <a href="/avv" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">AVV lesen</a>
      </div>
    </Notice>
  );
}
