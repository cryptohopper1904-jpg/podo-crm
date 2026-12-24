import Link from "next/link";
import type { RiskFlags } from "@/db/schema";
import { StatusButtons } from "@/app/(app)/kalender/status-buttons";
import { appointmentEditLock } from "@/lib/appointment-edit";
import { appointmentNotes, needsConfirmation } from "@/lib/appointment-confirm";
import { timeDe } from "@/lib/format";
import { dotStyle, type TherapistColor } from "@/lib/therapist-colors";
import { RiskBadges } from "./risk-badges";
import { markKinds, type AppointmentMark } from "@/lib/appointment-marks";
import { AppointmentMarks } from "./appointment-marks";
import { Badge } from "./ui";
import { withReturn } from "@/lib/back-link";
import { MoreMenu, moreMenuItemCls } from "./more-menu";

export const SOURCE: Record<string, string> = { manual: "Praxis", doctolib: "Doctolib", online: "Online", phone: "Telefon", whatsapp: "WhatsApp", email: "E-Mail", voice_agent: "KI-Telefon", portal: "Patientenportal", extern: "Extern", import: "Übernommen" };
export const STATUS: Record<string, { label: string; tone: "primary" | "info" | "warn" | "neutral" | "accent" }> = {
  planned: { label: "geplant", tone: "neutral" },
  confirmed: { label: "bestätigt", tone: "info" },
  done: { label: "erledigt", tone: "primary" },
  cancelled: { label: "abgesagt", tone: "neutral" },
  no_show: { label: "nicht erschienen", tone: "accent" },
};

export type ApptRow = {
  a: { id: string; startsAt: Date; endsAt: Date; status: string; source: string; title: string | null; homeVisit: boolean; notes: string | null; therapistId?: string | null };
  patient: { id: string; firstName: string | null; lastName: string; riskFlags: RiskFlags; homeVisit: boolean; city: string | null } | null;
  therapist: string | null;
  /** Termin aus einem Kalender-Abo (nur lesend; Änderungen in der Quelle, z. B. Doctolib) */
  feed?: { label: string; conflict: string | null } | null;
};

/** Feste Breite je Knopf – gleiche Knöpfe sind in allen Zeilen gleich breit, die Hauptaktion steht immer zuerst. */
const SLOT = "min-w-[5.5rem]";
const btnBase = "inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-xl px-3 text-sm font-semibold";
const outline = "border border-border hover:bg-surface-2";
const slotBtn = `${SLOT} ${btnBase}`;
const slotSecondary = `${slotBtn} ${outline}`;
const primaryBtn = "bg-primary text-on-primary hover:bg-primary-hover";

/**
 * Farbe des Statusstreifens: Koralle nur für Problemfälle (nicht erschienen, Überschneidung), Petrol = erledigt,
 * Warnfarbe = Hausbesuch (unterwegs), neutral = offen/bestätigt – ein normaler Tag sieht damit ruhig aus.
 */
export function statusBarCls(a: { status: string; homeVisit: boolean }, overlap: boolean): string {
  if (a.status === "no_show" || (overlap && a.status !== "cancelled")) return "bg-accent";
  if (a.status === "done") return "bg-primary";
  if (a.homeVisit) return "bg-warn";
  return "bg-border-strong";
}

/**
 * Terminzeile (Kalender-Liste, Heute, Behandlung).
 * Schmal (Handy): Statusstreifen · darunter gestapelt Zeit, Name/Infos, Badges, Aktionen. Ab @xl steht die Zeit in
 * einer eigenen Spalte links, ab 62.5rem stehen auch die Aktionen in derselben Zeile.
 * Aktionen: eine umbrechende Zeile, Hauptaktion zuerst (Dokumentieren bzw. Quittung), dann Anamnese · Ändern/Details · Losfahren;
 * die seltenen „Nicht da“/„Absagen“ liegen im „⋯“-Menü (more-menu.tsx, tastaturbedienbar) und zeigen danach eine
 * Meldung mit „Rückgängig“ (status-buttons.tsx).
 * Offenes Menü: die Zeile wird angehoben (z-10) – `@container` bildet je Zeile einen eigenen Stapelkontext, sonst läge das
 * Menü unter der folgenden Zeile.
 * Die Umbrüche hängen an der Breite der Liste (Container-Query), nicht des Fensters – so brechen alle Zeilen
 * einer Liste gleich um.
 */
export function AppointmentRow({ row, canDoc, canEdit, overlap = false, from, color, billable = false, therapistBadge = false, mark, size = "normal" }: {
  row: ApptRow;
  canDoc: boolean;
  canEdit: boolean;
  overlap?: boolean;
  /**
   * Seite, auf die „Zurück“ im Termin führt (src/lib/back-link.ts): Kalender-Ansicht mit Query, oder „/heute“ bzw.
   * „/doku“ – dort wird `von` immer angehängt, da der Standard im Termin der Kalender ist.
   */
  from?: string;
  /** Kalenderfarbe der Behandler:in – als Farbpunkt vor dem Namen (der Statusstreifen bleibt) */
  color?: TherapistColor;
  /**
   * Erledigter Termin ist noch nicht abgerechnet und die Person darf Belege ausstellen → „Quittung“ direkt in der Zeile
   * (die aufrufende Seite prüft Recht und Abrechnungsstand, z. B. billedAppointmentIds).
   */
  billable?: boolean;
  /** Behandler:in als rundes Kürzel-Badge in der Kalenderfarbe statt als Name (Heute, Kalender-Liste) */
  therapistBadge?: boolean;
  /** Symbole N (Neupatient:in) und R (Rechnung offen/geschrieben) – src/server/appointment-marks.ts */
  mark?: AppointmentMark | null;
  /**
   * „Heute“: `focus` = aktueller/nächster Termin (Name und Zeit groß, alle Aktionen sichtbar), `compact` = übrige Termine
   * (Status in der Zeitzeile, ohne Herkunft; seltenere Aktionen im „⋯“-Menü, auf dem Handy auch „Dokumentieren“).
   */
  size?: "normal" | "focus" | "compact";
}) {
  const { a, patient, feed } = row;
  const apptHref = from ? withReturn(`/kalender/termin/${a.id}`, from, !from.startsWith("/kalender")) : `/kalender/termin/${a.id}`;
  const st = STATUS[a.status];
  const cancelled = a.status === "cancelled";
  const open = !cancelled && a.status !== "done";
  const showDoc = canDoc && !!patient && open;
  // ohne Person: Kalender-Abo, Online-Buchung und KI-Telefon (eigene Termine ohne Person sind gewollt, z. B. „Teambesprechung“)
  const assign = canEdit && !patient && !cancelled && (!!feed || needsConfirmation(a));
  const confirm = canEdit && !!patient && needsConfirmation(a);
  const showDrive = canEdit && !!patient && (a.homeVisit || patient.homeVisit) && open;
  const showStatus = canEdit && open;
  // Doctolib/Kalender-Abo/extern: Absage in der Quelle (Server lehnt sie hier ab)
  const showCancel = showStatus && !feed && a.source !== "doctolib" && a.source !== "extern";
  // übernommene Termine (Quelle „import“) nie abrechnen (S1)
  const showReceipt = billable && !!patient && a.status === "done" && a.source !== "import";
  const who = patient ? [patient.firstName, patient.lastName].filter(Boolean).join(" ") : (a.title ?? "");
  // Markierungen rechts neben dem Namen: N/R und Kürzel der Behandler:in (gleiche Komponente wie in Tag/Woche)
  const hasMarks = markKinds(mark).length > 0 || (therapistBadge && !!row.therapist);
  const changeLabel = canEdit && a.status !== "done" && !appointmentEditLock(a, !!feed) ? "Ändern" : "Details";
  const label = `${timeDe(a.startsAt)} ${who}`.trim();
  const focus = size === "focus";
  if (size === "compact") {
    return (
      <div data-appt-row="kompakt" data-row-id={a.id} data-cancelled={cancelled || undefined} className="@container border-t border-border py-2 first:border-t-0 has-[[data-more-menu]:not([hidden])]:relative has-[[data-more-menu]:not([hidden])]:z-10">
        <div className="flex gap-3">
          <span data-status-bar className={`w-1 shrink-0 self-stretch rounded ${statusBarCls(a, overlap)}`} aria-hidden />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <div className="min-w-0 flex-[1_1_12rem]">
              <p className="flex flex-wrap items-center gap-x-2 text-sm">
                <Link href={apptHref} className="inline-block py-0.5 font-semibold whitespace-nowrap tabular-nums text-muted hover:text-primary" title="Termin öffnen (verschieben, abrechnen)">
                  {timeDe(a.startsAt)}–{timeDe(a.endsAt)}
                </Link>
                {a.status === "planned" ? <span className="text-[13px] text-muted">{st.label}</span> : <Badge tone={st.tone} className="py-0.5!">{st.label}</Badge>}
                {overlap && !cancelled ? <Badge tone="accent" className="py-0.5!">Überschneidung</Badge> : null}
              </p>
              <p className={`font-semibold ${hasMarks ? "flex items-start gap-2" : ""}`}>
                <span className={`min-w-0 ${cancelled ? "text-muted line-through" : ""}`}>
                  {patient ? <Link href={`/kunden/${patient.id}`} className="inline-block py-0.5 hover:text-primary">{who}</Link> : a.title}
                </span>
                {hasMarks ? <AppointmentMarks mark={mark} therapist={therapistBadge ? row.therapist : null} color={color} /> : null}
              </p>
              <p className="text-[13px] leading-5 text-muted">
                {[patient ? a.title : appointmentNotes(a, false), a.homeVisit ? `Hausbesuch${patient?.city ? ` ${patient.city}` : ""}` : null, feed ? `aus Kalender-Abo ${feed.label}` : null].filter(Boolean).join(" · ")}
              </p>
              {patient ? <RiskBadges flags={patient.riskFlags} compact /> : null}
              {feed?.conflict === "local_change" ? <Badge tone="warn">in PodoHero geändert – Kalender-Änderung nicht übernommen</Badge> : null}
            </div>
            {assign ? <Link href={`/kalender/zuordnen/${a.id}`} className={`${btnBase} ${outline}`}>Patient:in zuordnen</Link> : null}
            {confirm ? <StatusButtons id={a.id} label={label} confirm className={`${slotSecondary} hidden! @md:inline-flex!`} /> : null}
            {showDoc && patient ? <Link href={`/kunden/${patient.id}/doku/neu?termin=${a.id}`} className={`${slotSecondary} hidden! @md:inline-flex!`}>Dokumentieren</Link> : null}
            {/* erledigt/abgesagt: „Quittung“ und „Details“ immer nebeneinander auf einer Höhe */}
            <div className="flex gap-1.5 empty:hidden">
              {!showDoc && showReceipt ? <Link href={`/rechnungen/neu?termin=${a.id}&art=quittung`} className={slotSecondary} title="Quittung für diese Behandlung ausstellen (Zahlung jetzt annehmen)">Quittung</Link> : null}
              {showStatus || showDoc || showDrive ? null : <Link href={apptHref} className={slotSecondary}>{changeLabel}</Link>}
            </div>
          </div>
          {showStatus || showDoc || showDrive ? (
            <MoreMenu label={`Weitere Aktionen für ${label}`} className={`w-11 ${btnBase} ${outline} cursor-pointer`}>
              {confirm ? <StatusButtons id={a.id} label={label} confirm className={`${moreMenuItemCls} @md:hidden`} /> : null}
              {showDoc && patient ? <Link href={`/kunden/${patient.id}/doku/neu?termin=${a.id}`} className={`${moreMenuItemCls} @md:hidden`}>Dokumentieren</Link> : null}
              {showDoc && patient ? <Link href={`/kunden/${patient.id}/anamnese/bogen?termin=${a.id}`} className={moreMenuItemCls}>Anamnese</Link> : null}
              <Link href={apptHref} className={moreMenuItemCls}>{changeLabel}</Link>
              {showDrive ? <Link href={`/touren/losfahren?termin=${a.id}`} className={moreMenuItemCls}>Losfahren</Link> : null}
              {showStatus ? <StatusButtons id={a.id} label={label} noShow cancel={showCancel} className={moreMenuItemCls} /> : null}
            </MoreMenu>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div data-appt-row data-row-id={a.id} data-cancelled={cancelled || undefined} className={`@container py-3 ${focus ? "" : "border-t border-border first:border-t-0"} has-[[data-more-menu]:not([hidden])]:relative has-[[data-more-menu]:not([hidden])]:z-10`}>
      <div className="grid grid-cols-[4px_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 @xl:grid-cols-[6.75rem_4px_minmax(0,1fr)_7.5rem] @xl:gap-y-2 @min-[62.5rem]:grid-cols-[6.75rem_4px_minmax(10rem,1fr)_7.5rem_28.5rem]">
        <span
          data-status-bar
          className={`col-start-1 row-span-4 row-start-1 w-1 self-stretch rounded @xl:col-start-2 @xl:row-span-2 @min-[62.5rem]:row-span-1 ${statusBarCls(a, overlap)}`}
          aria-hidden
        />
        <Link href={apptHref} className={`col-start-2 row-start-1 justify-self-start whitespace-nowrap text-sm font-semibold tabular-nums text-muted hover:text-primary @xl:col-start-1 @xl:text-base @xl:text-text${focus ? " text-base text-text" : ""}`} title="Termin öffnen (verschieben, abrechnen)">
          {timeDe(a.startsAt)}–{timeDe(a.endsAt)}
        </Link>
        <div className="col-start-2 row-start-2 min-w-0 @xl:col-start-3 @xl:row-start-1">
          {/* abgesagt: keine Deckkraft (Kontrast), sondern durchgestrichen + gedämpft; das Badge „abgesagt“ steht daneben */}
          <p className={`font-semibold ${focus ? "font-display text-2xl leading-tight" : ""} ${hasMarks ? "flex items-start justify-between gap-2" : ""}`}>
            <span className={`min-w-0 ${cancelled ? "text-muted line-through" : ""}`}>
              {patient ? <Link href={`/kunden/${patient.id}`} className="hover:text-primary">{[patient.firstName, patient.lastName].filter(Boolean).join(" ")}</Link> : a.title}
            </span>
            {hasMarks ? <AppointmentMarks mark={mark} therapist={therapistBadge ? row.therapist : null} color={color} /> : null}
          </p>
          <p className="text-sm text-muted">{patient ? a.title : appointmentNotes(a, false)}{a.homeVisit ? ` · Hausbesuch${patient?.city ? ` ${patient.city}` : ""}` : ""}{row.therapist && !therapistBadge ? (
              <>
                {" · "}
                <span className="wrap-break-word @xl:whitespace-nowrap">
                  {color ? <span className="mr-1 inline-block size-2.5 rounded-full align-[-1px]" style={dotStyle(color)} aria-hidden /> : null}
                  {row.therapist}
                </span>
              </>
            ) : null}
          </p>
          {patient ? <div className="mt-1"><RiskBadges flags={patient.riskFlags} compact /></div> : null}
          {feed || (overlap && !cancelled) ? (
            <div className="mt-1 flex flex-wrap gap-1.5">
              {feed ? (
                <Badge tone="info" className="max-w-56 truncate">
                  <span title={`Importiert aus dem Kalender-Abo „${feed.label}“ – Änderungen bitte in der Quelle (z. B. Doctolib) vornehmen`}>aus Kalender-Abo · {feed.label}</span>
                </Badge>
              ) : null}
              {overlap && !cancelled ? <Badge tone="accent">Überschneidung</Badge> : null}
              {feed?.conflict === "local_change" ? <Badge tone="warn">in PodoHero geändert – Kalender-Änderung nicht übernommen</Badge> : null}
            </div>
          ) : null}
        </div>
        <div className="col-start-2 row-start-3 flex flex-wrap items-start gap-1.5 @xl:col-start-4 @xl:row-start-1 @xl:flex-col">
          <Badge tone="neutral">{SOURCE[a.source] ?? a.source}</Badge>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        <div data-appt-actions className="col-start-2 row-start-4 flex flex-wrap gap-1.5 pt-1 @xl:col-start-3 @xl:col-end-[-1] @xl:row-start-2 @xl:pt-0 @min-[62.5rem]:col-start-5 @min-[62.5rem]:col-end-6 @min-[62.5rem]:row-start-1">
          {assign ? (
            <Link href={`/kalender/zuordnen/${a.id}`} className={`${btnBase} ${outline}`}>Patient:in zuordnen</Link>
          ) : showDoc && patient ? (
            <>
              <Link href={`/kunden/${patient.id}/doku/neu?termin=${a.id}`} className={`${slotBtn} ${primaryBtn}`}>Dokumentieren</Link>
              <Link href={`/kunden/${patient.id}/anamnese/bogen?termin=${a.id}`} className={slotSecondary} title="Anamnesebogen am iPad – Datum und Name sind vorausgefüllt">Anamnese</Link>
            </>
          ) : showReceipt ? (
            <Link href={`/rechnungen/neu?termin=${a.id}&art=quittung`} className={`${slotBtn} ${primaryBtn}`} title="Quittung für diese Behandlung ausstellen (Zahlung jetzt annehmen)">
              Quittung
            </Link>
          ) : null}
          {confirm ? <StatusButtons id={a.id} label={label} confirm className={slotSecondary} /> : null}
          <Link href={apptHref} className={slotSecondary}>
            {/* Nur die Beschriftung: erledigte Termine heißen hier „Details“ statt „Ändern“ (Praxis-Wunsch). Die Detailseite
                bleibt bearbeitbar – Sperren regelt allein appointmentEditLock (Doctolib, Kalender-Abo, abgerechnet). */}
            {changeLabel}
          </Link>
          {showDrive ? <Link href={`/touren/losfahren?termin=${a.id}`} className={slotSecondary}>Losfahren</Link> : null}
          {showStatus ? (
            <MoreMenu label={`Weitere Aktionen für ${label}`} className={`w-11 ${btnBase} ${outline} cursor-pointer`}>
              <StatusButtons id={a.id} label={label} noShow cancel={showCancel} className={moreMenuItemCls} />
            </MoreMenu>
          ) : null}
        </div>
      </div>
    </div>
  );
}
