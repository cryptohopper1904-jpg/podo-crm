import Link from "next/link";
import { greeting } from "@/lib/greeting";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { Check, Circle, RotateCcw } from "lucide-react";
import { AppointmentRow } from "@/components/appointment-row";
import type { TherapistColor } from "@/lib/therapist-colors";
import { teamColors } from "@/server/therapist-colors";
import { feedOverlapIds } from "@/lib/appointment-overlap";
import { OnboardingCard } from "@/components/onboarding-card";
import { followUpsDue } from "@/server/follow-ups";
import { Badge, Card, CardTitle, Empty, LinkButton, Stat, pageTitleBox, pageTitleCls } from "@/components/ui";
import { withOrg } from "@/db";
import { AI_APPROVAL_PAUSED_HINT, aiProcessingApproved, envAiApproved, isAiProvider } from "@/integrations/ai-approval";
import { hasOwnApiKey } from "@/server/integrations";
import { integrationConnections, invoices, messages, patients, payments, treatmentRecords } from "@/db/schema";
import { HiddenAreaNotice } from "@/components/hidden-area-notice";
import { requireAuth } from "@/lib/auth/session";
import { feature, isGkvArea } from "@/lib/features";
import { berlinDateIso, berlinToUtc, dateDe, money, timeDe, weekdayLong } from "@/lib/format";
import { taskDue } from "@/lib/tasks";
import { canManageTasks, canSeeTasks, listTasks } from "@/server/tasks";
import { setTaskDoneAction } from "./actions";
import { TaskForm } from "./task-form";
import { holidayOn, type StateCode } from "@/lib/holidays";
import { collectiveReminderYear } from "@/lib/year-end";
import { collectiveOverview } from "@/server/appointment-billing";
import { listAppointments } from "@/server/appointments";
import { appointmentMarks } from "@/server/appointment-marks";
import { markKinds, type AppointmentMark } from "@/lib/appointment-marks";
import { MarkLegend } from "@/components/appointment-marks";
import { failingCalendarFeeds } from "@/server/calendar-feeds";
import { voiceQuotaFor } from "@/server/voice";
import { VoiceQuotaBanner } from "@/components/voice-quota-banner";
import { BookingImprintNotice } from "@/components/booking-imprint-notice";
import { bookingBlockedByImprint } from "@/server/portal-booking";
import { pendingAvvPrevious } from "@/server/avv-notice";
import { AvvBanner } from "../einstellungen/avv-banner";
import { todaySections } from "@/lib/view-level";
import { currentViewLevel } from "@/server/view-level";
import { lowStockProducts } from "@/server/products";
import { lowStockSummary } from "@/lib/stock";
import { CHANNEL_LABEL } from "@/lib/reminders";

export const metadata = { title: "Heute" };

const PROVIDER_LABEL: Record<string, string> = {
  lexoffice: "lexoffice", sumup: "SumUp", doctolib: "Doctolib", google_business: "Google", email_imap: "E-Mail", whatsapp: "WhatsApp",
  sms: "SMS", voice_agent: "KI-Telefon", transcription: "Transkription", llm: "KI-Assistent", calendar_ics: "Kalender-Abo", gkv_billing: "GKV-Abrechnung", kim: "KIM",
};

export default async function TodayPage(props: PageProps<"/heute">) {
  const auth = await requireAuth();
  // Direktaufruf eines ausgeblendeten Kassen-Bereichs (Weiterleitung aus src/server/features.ts)
  const sp = await props.searchParams;
  const hiddenArea = sp.ausgeblendet;
  // „Aufgabe“ aus der Akte (?aufgabe=<Patient-ID>) bzw. Schnellaktion (?aufgabe=neu): Formular geöffnet, ggf. mit Link zur Akte
  const taskParam = typeof sp.aufgabe === "string" ? sp.aufgabe : null;
  const gkv = feature(auth.organization, "gkvBilling");
  const org = auth.organization.id;
  const today = berlinDateIso();
  const dayStart = berlinToUtc(today, "00:00");
  const [appts, colors] = auth.can("appointments.read") ? await Promise.all([listAppointments(auth, today, 1), teamColors(auth)]) : [[], new Map<string, TherapistColor>()];
  // Symbole N/R wie im Kalender (gleiche Abfrage und Komponente – src/server/appointment-marks.ts)
  const marks = appts.length ? await appointmentMarks(auth, appts.map((r) => r.a.id)) : new Map<string, AppointmentMark>();
  const stats = await withOrg(org, async (tx) => {
    const [open] = auth.can("invoices.read")
      ? await tx.select({ n: count(), sum: sql<number>`coalesce(sum(${invoices.totalCents} - ${invoices.paidCents}),0)` }).from(invoices).where(and(eq(invoices.organizationId, org), inArray(invoices.status, ["issued", "partially_paid"])))
      : [{ n: 0, sum: 0 }];
    const [paidToday] = auth.can("invoices.read")
      ? await tx.select({ sum: sql<number>`coalesce(sum(${payments.amountCents}),0)` }).from(payments).where(and(eq(payments.organizationId, org), sql`${payments.paidAt} >= ${dayStart}`))
      : [{ sum: 0 }];
    const [newMsgs] = auth.can("messages.read")
      ? await tx.select({ n: count() }).from(messages).where(and(eq(messages.organizationId, org), eq(messages.status, "new")))
      : [{ n: 0 }];
    const countersign = auth.can("medical.write")
      ? await tx.select({ n: count() }).from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.countersignRequired, true), sql`not exists (select 1 from record_addenda ra where ra.record_id = ${treatmentRecords.id} and ra.kind = 'countersign')`))
      : [{ n: 0 }];
    const integ = await tx.select().from(integrationConnections).where(eq(integrationConnections.organizationId, org));
    const recent = auth.can("messages.read")
      ? await tx.select().from(messages).where(and(eq(messages.organizationId, org), eq(messages.status, "new"))).orderBy(desc(messages.receivedAt)).limit(3)
      : [];
    return { open, paidToday, newMsgs, countersign: countersign[0]?.n ?? 0, integ, recent };
  });
  // Aufgaben: offene (fällige zuerst) und kürzlich erledigte; anlegen/abhaken darf, wer Termine oder Doku schreibt
  const taskList = await listTasks(auth);
  const manageTasks = canManageTasks(auth) && !auth.readOnly;
  const taskPatient =
    manageTasks && taskParam && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskParam) && auth.can("patients.read")
      ? await withOrg(org, async (tx) => {
          const [p] = await tx.select({ id: patients.id, firstName: patients.firstName, lastName: patients.lastName }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, taskParam)));
          return p ? { id: p.id, name: [p.firstName, p.lastName].filter(Boolean).join(" ") } : null;
        })
      : null;
  const active = appts.filter((r) => r.a.status !== "cancelled");
  const overlaps = feedOverlapIds(appts);
  const feedErrors = auth.can("integrations.manage") ? await failingCalendarFeeds(org) : [];
  // Online-Buchung eingeschaltet, aber wegen fehlender Impressumsangaben gesperrt (nur wer es beheben darf)
  const imprintMissing = auth.can("settings.manage") ? await bookingBlockedByImprint(org) : null;
  // Aktualisierte AVV noch nicht akzeptiert → Hinweis auch hier für die Inhaber:in (Code-Review S1)
  const avvPrevious = await pendingAvvPrevious(auth);
  const homeVisits = active.filter((r) => r.a.homeVisit).length;
  const holiday = holidayOn(today, auth.organization.state as StateCode);
  // Inhaber:innen: Hinweis, wenn das KI-Telefon-Kontingent (fast) erschöpft ist
  const voiceQuota =
    auth.role === "owner" && stats.integ.some((i) => i.provider === "voice_agent" && i.status === "connected") ? await voiceQuotaFor(auth) : null;
  // Inhaber:innen: KI-Anbieter verbunden, aber tatsächlich gesperrt (dieselbe Logik wie processingApproved: keine gültige
  // Bestätigung und keine env-Freigabe für den Plattform-Anbieter ohne Praxisziel) → KI pausiert
  const aiPaused =
    auth.role === "owner" &&
    !auth.support &&
    stats.integ.some((i) => isAiProvider(i.provider) && i.status === "connected" && !aiProcessingApproved({ ...i, config: i.config as Record<string, unknown> }, envAiApproved(i.provider), hasOwnApiKey(i.secretEnc, org)));
  // Jahresende: ab 1. Dezember (und im Januar fürs Vorjahr) an fehlende Sammelrechnungen erinnern
  const reminderYear = auth.can("invoices.write") ? collectiveReminderYear(today) : null;
  const openCollective = reminderYear ? await collectiveOverview(auth, reminderYear) : [];
  // Bestand knapp (Produkte mit Bestandsführung auf/unter Mindestbestand) – nur wer Produkte sehen darf (invoices.read)
  const lowStock = auth.can("invoices.read") ? lowStockSummary(await lowStockProducts(auth)) : { shown: [], more: 0 };
  // Persönliche Ansicht (Einstellungen → Ansicht): blendet nur Karten aus, die Daten bleiben unverändert
  const show = todaySections(await currentViewLevel());
  const quickActions = [
    auth.can("patients.read") ? { href: "/kunden", label: "Patient:in suchen" } : null,
    auth.can("patients.write") ? { href: "/kunden/neu", label: "Neue Patient:in" } : null,
    auth.can("medical.write") ? { href: "/doku", label: "Behandlung dokumentieren" } : null,
    auth.can("invoices.write") ? { href: "/rechnungen/neu", label: "Rechnung schreiben" } : null,
    auth.can("cash.read") ? { href: "/kasse", label: "Kasse" } : null,
    manageTasks ? { href: "/heute?aufgabe=neu#aufgaben", label: "Aufgabe notieren" } : null,
  ].filter((a) => a !== null);
  // GKV Paket B: Folgeverordnung anfordern (Verordnung beendet/letzte Einheit + weitere Termine oder Dauerpatient:in)
  const followUps = auth.can("patients.read") && auth.can("medical.read") ? await followUpsDue(auth) : { total: 0, items: [] };
  const hasTasks = taskList.open.length > 0 || stats.countersign > 0;
  // „Einfach“ zeigt die Karte nur bei offenen Aufgaben – und wenn gerade eine angelegt wird (Schnellaktion, Akte)
  // – Steuerberatung sieht keine Aufgaben (canSeeTasks)
  const showTasks = canSeeTasks(auth) && (show.tasks === "always" || hasTasks || (manageTasks && !!taskParam));
  const sideColumn = (show.inbox && stats.recent.length > 0) || (show.collective && !!reminderYear && openCollective.length > 0) || followUps.total > 0 || showTasks || show.integrations;

  // Handy (< md): erst die heutigen Termine, dann Kennzahlen (2×2), Nebenkarten und zuletzt „Praxis einrichten“ –
  // ab md die gewohnte Reihenfolge (order-Klassen wirken nur unter md; der Termin-Block nutzt dort `contents`).
  return (
    <div className="mx-auto flex max-w-7xl flex-col">
      <header className="mb-6 flex flex-wrap items-end gap-4">
        <div className={pageTitleBox}>
          <p className="text-sm text-muted">{weekdayLong(new Date())}{holiday ? ` · ${holiday}` : ""}</p>
          <h1 className={pageTitleCls}>{greeting()}, {auth.user.name.split(" ")[0]}</h1>
        </div>
        {auth.can("appointments.write") ? <LinkButton href="/kalender/neu">+ Termin</LinkButton> : null}
      </header>

      {isGkvArea(hiddenArea) && !feature(auth.organization, hiddenArea) ? <HiddenAreaNotice area={hiddenArea} settingsLink={auth.can("settings.manage")} /> : null}
      <div className="max-md:order-5"><OnboardingCard auth={auth} /></div>
      {voiceQuota?.entitlement.enabled && (voiceQuota.usage.exceeded || voiceQuota.usage.warn) ? <div className="mb-6"><VoiceQuotaBanner usage={voiceQuota.usage} /></div> : null}
      {aiPaused ? (
        <p role="alert" className="mb-6 rounded-xl border-2 border-accent bg-accent-soft px-4 py-3 text-sm font-semibold text-accent-soft-text">
          {AI_APPROVAL_PAUSED_HINT}{" "}
          <Link href="/einstellungen/schnittstellen" className="touch-target whitespace-nowrap underline">Zu den Schnittstellen</Link>
        </p>
      ) : null}
      {avvPrevious !== undefined ? <div className="mb-6"><AvvBanner previous={avvPrevious} /></div> : null}
      {imprintMissing ? <div className="mb-6"><BookingImprintNotice missing={imprintMissing} /></div> : null}

      {lowStock.shown.length ? (
        <p role="status" className="mb-6 rounded-xl bg-warn-soft px-4 py-3 text-sm text-warn-soft-text max-md:order-2">
          <span className="font-semibold">Bestand knapp: </span>
          {lowStock.shown.map((p, i) => (
            <span key={p.id}>
              {i ? " · " : ""}
              {p.name} ({p.stock} von mind. {p.minStock})
            </span>
          ))}
          {lowStock.more ? <span> und {lowStock.more} weitere</span> : null}
          {" – "}
          <Link href="/produkte/nachbestellen" className="touch-target font-semibold whitespace-nowrap underline">nachbestellen</Link>
        </p>
      ) : null}

      {show.stats ? (
        <section aria-label="Kennzahlen" className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4 max-md:order-3">
          <Stat label="Termine heute" value={active.length} sub={homeVisits ? `davon ${homeVisits} Hausbesuch${homeVisits > 1 ? "e" : ""}` : "keine Hausbesuche"} tone="primary" />
          <Stat label="Eingenommen heute" value={money(Number(stats.paidToday.sum))} sub="alle Zahlarten" tone="info" />
          <Stat label="Offene Posten" value={stats.open.n} sub={money(Number(stats.open.sum))} tone="accent" />
          <Stat label="Neue Nachrichten" value={stats.newMsgs.n} sub="mit KI-Antwortvorschlag" tone="warn" />
        </section>
      ) : null}

      {show.quickActions && quickActions.length ? (
        <nav aria-label="Schnellzugriff" className="mb-6 flex flex-wrap gap-2 max-md:order-1">
          {quickActions.map((a) => (
            <Link key={a.href} href={a.href} className="inline-flex min-h-11 items-center rounded-xl border border-border bg-surface px-4 text-[15px] font-semibold hover:bg-surface-2">
              {a.label}
            </Link>
          ))}
        </nav>
      ) : null}

      <div className="flex flex-wrap items-start gap-6 max-md:contents">
        <Card className="min-w-0 flex-[3_1_480px] max-md:order-2 max-md:mb-6 max-md:flex-none">
          <CardTitle action={<Link href="/kalender" className="text-sm font-semibold text-primary">Kalender</Link>}>
            Heute{show.stats ? null : <span className="ml-2 text-sm font-normal text-muted">{active.length} Termin{active.length === 1 ? "" : "e"}{homeVisits ? ` · ${homeVisits} Hausbesuch${homeVisits > 1 ? "e" : ""}` : ""}</span>}
          </CardTitle>
          {overlaps.size ? (
            <p className="mb-3 rounded-xl bg-accent-soft p-3 text-sm text-accent-soft-text">
              <strong>Überschneidung:</strong> {overlaps.size} Termine heute überschneiden sich mit Terminen aus dem Kalender-Abo (gleiche Behandler:in).
            </p>
          ) : null}
          {feedErrors.length ? (
            <p className="mb-3 rounded-xl bg-warn-soft p-3 text-sm text-warn-soft-text">
              Kalender-Abo {feedErrors.map((f) => `„${f.label}“`).join(", ")}: letzter Abruf fehlgeschlagen –{" "}
              <Link href="/einstellungen/kalender-abo" className="font-semibold underline">prüfen</Link>
            </p>
          ) : null}
          {appts.length === 0 ? <Empty title="Heute keine Termine" /> : appts.map((r) => <AppointmentRow key={r.a.id} row={r} canDoc={auth.can("medical.write")} canEdit={auth.can("appointments.write")} overlap={overlaps.has(r.a.id)} from="/heute" color={r.a.therapistId ? colors.get(r.a.therapistId) : undefined} therapistBadge mark={marks.get(r.a.id)} />)}
          {/* Legende N/R, sobald ein Termin ein Symbol trägt (kompakt, auch auf Touch) */}
          {appts.some((r) => markKinds(marks.get(r.a.id)).length) ? <p className="mt-3 border-t border-border pt-3 text-xs text-muted"><MarkLegend /></p> : null}
        </Card>

        {sideColumn ? (
        <div className="flex min-w-0 flex-[2_1_320px] flex-col gap-6 max-md:order-4 max-md:mb-6 max-md:flex-none">
          {show.inbox && stats.recent.length ? (
            <Card>
              <CardTitle action={<Link href="/posteingang" className="text-sm font-semibold text-primary">Alle</Link>}>Posteingang</CardTitle>
              <ul className="flex flex-col gap-3">
                {stats.recent.map((m) => (
                  <li key={m.id} className="rounded-xl bg-bg p-3">
                    <p className="text-xs text-muted">{CHANNEL_LABEL[m.channel] ?? m.channel} · {timeDe(m.receivedAt)}</p>
                    <p className="mt-1 line-clamp-2 text-sm">{m.body}</p>
                    {m.aiSuggestion ? <p className="mt-2 text-xs font-semibold text-primary">KI-Vorschlag bereit</p> : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {show.collective && reminderYear && openCollective.length ? (
            <Card className="border-accent/40">
              <CardTitle action={<Link href={`/rechnungen/sammelrechnungen?jahr=${reminderYear}`} className="text-sm font-semibold text-primary">Alle</Link>}>
                Sammelrechnungen {reminderYear}
              </CardTitle>
              <p className="mb-3 text-sm text-muted">
                {openCollective.length === 1 ? "1 Patient:in hat" : `${openCollective.length} Patient:innen haben`} noch Behandlungen oder Quittungen aus {reminderYear} ohne Rechnung.
              </p>
              <ul className="flex flex-col gap-2 text-sm">
                {openCollective.slice(0, 5).map((r) => (
                  <li key={r.patientId} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    <span className="text-muted tabular-nums">{r.items} Beh.{r.receiptCount ? ` · ${r.receiptCount} Quittung${r.receiptCount > 1 ? "en" : ""}` : ""}{r.depositCount ? ` · ${r.depositCount} Anzahlung${r.depositCount > 1 ? "en" : ""}` : ""}</span>
                    <Link href={`/rechnungen/neu?sammel=${r.patientId}&jahr=${reminderYear}`} className="font-semibold text-primary">Erstellen</Link>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {followUps.total ? (
            <Card>
              <CardTitle>Folgeverordnung anfordern</CardTitle>
              <ul className="flex flex-col gap-2 text-sm">
                {followUps.items.map((f) => (
                  <li key={f.prescriptionId} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <span className="text-xs text-muted">{f.hint.replace(" – Folgeverordnung anfordern", "")}</span>
                    <Link href={`/kunden/${f.patientId}/verordnungen`} className="font-semibold text-primary">Öffnen</Link>
                  </li>
                ))}
              </ul>
              {followUps.total > followUps.items.length ? <p className="mt-2 text-xs text-muted">und {followUps.total - followUps.items.length} weitere</p> : null}
            </Card>
          ) : null}

          {showTasks ? (
          <Card id="aufgaben" className="scroll-mt-4">
            <CardTitle>Aufgaben</CardTitle>
            {stats.countersign ? <p className="mb-2 text-sm"><Badge tone="warn">{stats.countersign} Einträge warten auf Gegenzeichnung</Badge></p> : null}
            {taskList.open.length === 0 && !stats.countersign ? <p className="text-sm text-muted">Alles erledigt.</p> : (
              <ul className="flex flex-col text-sm">
                {taskList.open.map((t) => {
                  const due = taskDue(t.dueAt, today);
                  return (
                    <li key={t.id} className="flex items-start gap-1 border-t border-border first:border-t-0">
                      {manageTasks && t.manual ? (
                        <form action={setTaskDoneAction} className="-ml-2 shrink-0">
                          <input type="hidden" name="id" value={t.id} />
                          <input type="hidden" name="done" value="1" />
                          <button type="submit" className="group inline-flex size-11 cursor-pointer items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-primary" aria-label={`Erledigt: ${t.title}`} title="Als erledigt abhaken">
                            <Circle size={22} aria-hidden className="group-hover:hidden" />
                            <Check size={22} aria-hidden className="hidden group-hover:block" />
                          </button>
                        </form>
                      ) : (
                        <span className="mt-4 mr-2 size-2 shrink-0 rounded-full bg-accent" aria-hidden />
                      )}
                      <div className="min-w-0 flex-1 py-2.5">
                        <p className="text-[15px] leading-6 wrap-break-word">{t.title}</p>
                        {t.dueAt || t.patient || !t.manual ? (
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-5 text-muted">
                            {t.dueAt ? (
                              due === "overdue" ? <Badge tone="accent">überfällig seit {dateDe(t.dueAt)}</Badge> : due === "today" ? <Badge tone="warn">heute fällig</Badge> : <span>fällig am {dateDe(t.dueAt)}</span>
                            ) : null}
                            {t.patient ? <Link href={`/kunden/${t.patient.id}`} className="font-semibold text-primary hover:underline">Akte {t.patient.name}</Link> : null}
                            {!t.manual ? auth.can("medical.read") ? <Link href="/hygiene" className="font-semibold text-primary hover:underline">Im Bereich Hygiene erledigen</Link> : <span>wird im Bereich Hygiene erledigt</span> : null}
                          </p>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {taskList.openTotal > taskList.open.length ? <p className="mt-2 text-xs text-muted">und {taskList.openTotal - taskList.open.length} weitere offene Aufgaben</p> : null}
            {taskList.recentlyDone.length ? (
              <details className="group mt-2 border-t border-border">
                <summary className="flex min-h-11 cursor-pointer list-none items-center text-sm font-semibold text-primary [&::-webkit-details-marker]:hidden">Zuletzt erledigt ({taskList.recentlyDone.length})</summary>
                <ul className="flex flex-col text-sm">
                  {taskList.recentlyDone.map((t) => (
                    <li key={t.id} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 text-muted line-through wrap-break-word">{t.title}</span>
                      {manageTasks ? (
                        <form action={setTaskDoneAction} className="shrink-0">
                          <input type="hidden" name="id" value={t.id} />
                          <input type="hidden" name="done" value="0" />
                          <button type="submit" className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl px-2 text-sm font-semibold text-primary hover:bg-surface-2" aria-label={`Wieder öffnen: ${t.title}`}>
                            <RotateCcw size={16} aria-hidden /> Wieder öffnen
                          </button>
                        </form>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {manageTasks ? (
              <details className="group mt-2 border-t border-border" open={!!taskParam}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center text-sm font-semibold text-primary [&::-webkit-details-marker]:hidden">+ Aufgabe hinzufügen</summary>
                <div className="pt-1 pb-1">
                  <TaskForm key={taskPatient?.id ?? "ohne"} patient={taskPatient} todayIso={today} />
                </div>
              </details>
            ) : null}
          </Card>
          ) : null}

          {show.integrations ? (
          <Card>
            <CardTitle action={auth.can("integrations.manage") ? <Link href="/einstellungen/schnittstellen" className="text-sm font-semibold text-primary">Verwalten</Link> : null}>Schnittstellen</CardTitle>
            <div className="grid grid-cols-2 gap-2">
              {stats.integ.filter((i) => gkv || i.provider !== "gkv_billing").map((i) => (
                <div key={i.id} className="flex items-center gap-2 rounded-xl bg-bg px-3 py-2.5">
                  <span className={`size-2.5 rounded-full ${i.status === "connected" ? "bg-primary" : i.status === "error" ? "bg-danger" : i.status === "mock" ? "bg-[#e9b931]" : "bg-border-strong"}`} aria-hidden />
                  <span className="flex-1 text-sm font-medium">{PROVIDER_LABEL[i.provider] ?? i.provider}</span>
                  <span className="text-xs text-muted">{i.status === "connected" ? "verbunden" : i.status === "mock" ? "Testmodus" : i.status === "error" ? "Fehler" : "aus"}</span>
                </div>
              ))}
            </div>
          </Card>
          ) : null}
        </div>
        ) : null}
      </div>
    </div>
  );
}
