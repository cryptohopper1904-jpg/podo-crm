import { Suspense } from "react";
import { Badge, Card, Table } from "@/components/ui";
import { dateDe } from "@/lib/format";
import { PLAN_IDS, PLANS, isPlanId, VOICE_ADDON_PLANS } from "@/lib/plans";
import { audit } from "@/lib/audit";
import { listPractices, requirePlatformAdmin } from "@/server/platform";
import { platformHealth } from "@/server/platform-stats";
import { HealthCard } from "./analytics/usage-dashboard";
import { SubscriptionTaxCard } from "./subscription-tax";
import { ManualNoticeForm } from "./manual-notice-form";
import { MANUAL_NOTICE_VIAS } from "@/lib/readonly-expiry";
import { OpenDemoButton } from "@/components/org-switcher";
import { loadSwitcherModel } from "@/server/org-switcher";
import { ConfirmEmailForm } from "./confirm-email-form";
import { deletionDueAt, isWithinGrace, TEST_DELETION_MAX_DAYS } from "@/lib/org-deletion";
import { DeletePracticeForm, WithdrawDeletionForm } from "./practice-deletion-form";
import { ResetButton } from "./reset-button";
import { WEBSITE_ADDON_PLANS } from "@/lib/website";
import { enterSupportAction, extendTrialAction, setPlanAction, setVoiceAddonAction, setWebsiteAddonAction } from "./actions";

export const metadata = { title: "Admin" };

const ERR: Record<string, string> = {
  "keine-freigabe": "Für diese Praxis gibt es keine gültige Support-Freigabe. Ohne Freigabe der Praxis ist kein Zugriff möglich.",
  eingabe: "Eingaben ungültig.",
};

const OK: Record<string, string> = {
  loeschung: "Die Praxis ist zur Löschung vorgemerkt. Die Inhaber:in ist per E-Mail informiert.",
  "loeschung-ohne-mail": "Die Testpraxis ist zur Löschung vorgemerkt. Die Inhaber:in war per E-Mail nicht erreichbar.",
  "loeschung-abo": "Die Praxis ist zur Löschung vorgemerkt, aber das Abo ließ sich nicht kündigen. Was zu tun ist, steht unter „Abo-Kündigung prüfen“.",
  ruecknahme: "Die Löschung ist zurückgenommen. Die Praxis bleibt bestehen.",
  "ruecknahme-abo": "Die Löschung ist zurückgenommen, aber die Abo-Kündigung nicht. Was zu tun ist, steht unter „Abo-Kündigung prüfen“.",
};

const MAIL_LABELS: Record<string, string> = {
  sent: "versendet",
  not_configured: "kein Plattform-SMTP",
  failed: "Versand fehlgeschlagen",
  no_recipient: "keine Inhaber:in",
  unknown: "Lauf abgebrochen, Versand unklar",
  none: "noch offen",
};

export default async function PlatformPage({ searchParams }: PageProps<"/admin">) {
  const row = await requirePlatformAdmin();
  const { fehler, hinweis } = await searchParams;
  const practices = await listPractices(row.user.id);
  const now = new Date();
  const health = await platformHealth();
  const { demoOrgId } = await loadSwitcherModel({ userId: row.user.id, currentOrgId: row.session.organizationId, isPlatformAdmin: true, totpEnabled: true, support: false });
  // Plattform-weiter Eintrag (ohne Praxisbezug): wer hat wann die Praxisliste angesehen
  await audit({ userId: row.user.id, action: "platform.view", entity: "platform", meta: { area: "overview", practices: practices.length } });
  return (
    <div className="mx-auto max-w-7xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-3xl font-semibold">Admin</h1>
        <div className="flex flex-wrap items-center gap-2">
          {demoOrgId ? <OpenDemoButton organizationId={demoOrgId} /> : null}
        </div>
      </div>
      <p className="mt-1 text-sm text-muted">
        Betreiber-Konsole. Keine Patientendaten – nur Abo-Daten und Anzahlen. Änderungen werden im Protokoll der jeweiligen Praxis vermerkt.
        Support-Zugriff ist nur mit Freigabe der Praxis möglich.
      </p>
      {typeof fehler === "string" && ERR[fehler] ? <p role="alert" className="mt-4 rounded-xl bg-accent-soft px-4 py-3 text-sm font-medium text-accent-soft-text">{ERR[fehler]}</p> : null}
      {typeof hinweis === "string" && Object.hasOwn(OK, hinweis) ? <p role="status" className="mt-4 rounded-xl bg-primary-soft px-4 py-3 text-sm font-medium">{OK[hinweis]}</p> : null}
      {practices.some((p) => p.readonlyExpiry?.needsManualNotice) ? (
        <Card className="mt-6 border-2 border-danger" data-testid="ankuendigung-pflichtaktion" role="alert">
          <h2 className="font-display text-xl font-semibold text-danger">Pflichtaktion: Löschankündigung nicht zugestellt</h2>
          <p className="mt-1 text-sm">
            Die E-Mail mit der Ankündigung der Löschung (Ende des Nur-Lesen-Modus, AGB § 9 Nr. 2) ist nicht zugestellt. Bis du die Ankündigung
            selbst in Textform verschickt und hier vermerkt hast, wird die Praxis <strong>nicht</strong> gelöscht und kein Löschantrag gestellt. Die
            Löschung erfolgt frühestens 30 Tage nach dem Zugang deiner Ankündigung.
          </p>
          <ul className="mt-3 flex flex-col gap-4 text-sm">
            {practices.filter((p) => p.readonlyExpiry?.needsManualNotice).map((p) => (
              <li key={p.id}>
                <a href={`#praxis-${p.id}`} className="font-semibold underline">{p.name}</a>: angekündigt am {dateDe(p.readonlyExpiry!.noticeSentAt)} ·{" "}
                {MAIL_LABELS[p.readonlyExpiry!.noticeMail ?? "none"]} · Inhaber:innen: {p.owners.map((o) => o.email).join(", ") || "keine"}
                <ManualNoticeForm organizationId={p.id} today={new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" })} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {practices.some((p) => p.billingProblem) ? (
        <Card className="mt-6 border-danger/50" data-testid="abo-kuendigung-probleme">
          <h2 className="font-display text-xl font-semibold">Abo-Kündigung prüfen</h2>
          <p className="mt-1 text-sm text-muted">
            Löschantrag gestellt (gilt als Kündigung, AGB § 8 Nr. 3), aber das Stripe-Abo ist nicht gekündigt: im Stripe-Dashboard zum Periodenende
            kündigen bzw. die Praxis kontaktieren – der Löschlauf beendet ein noch laufendes Abo sonst sofort. Rücknahme fehlgeschlagen: Die Praxis
            will weitermachen, ihr Abo endet aber zum Periodenende – Kündigung im Stripe-Dashboard zurücknehmen. Löschlauf begonnen: Abo/Kunde
            bei Stripe sind ggf. schon beendet – Löschlauf wiederholen oder (Antrag zurückgenommen, Tarif gebucht) mit der Praxis klären.
          </p>
          <ul className="mt-3 list-disc pl-5 text-sm">
            {practices.filter((p) => p.billingProblem).map((p) => (
              <li key={p.id}>
                <a href={`#praxis-${p.id}`} className="font-semibold underline">{p.name}</a>: {p.billingProblem}
                {p.deletionRequestedAt ? ` (Löschantrag vom ${dateDe(p.deletionRequestedAt)})` : ""}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {practices.some((p) => p.readonlyExpiry) ? (
        <Card className="mt-6" data-testid="nur-lesen-ablauf">
          <h2 className="font-display text-xl font-semibold">Ende des Nur-Lesen-Modus (automatische Löschung)</h2>
          <p className="mt-1 text-sm text-muted">
            Praxen, deren Löschung nach 12 Monaten Nur-Lesen-Modus angekündigt ist (AGB § 9 Nr. 2). Gelöscht wird nur durch den Löschlauf; bucht die
            Praxis vorher einen Tarif, entfällt die Löschung. Ist die E-Mail nicht versendet, bitte selbst in Textform ankündigen und oben vermerken
            (Pflichtaktion) – ohne zugestellte Ankündigung wird nicht gelöscht.
          </p>
          <ul className="mt-3 list-disc pl-5 text-sm">
            {practices.filter((p) => p.readonlyExpiry).map((p) => {
              const x = p.readonlyExpiry!;
              const mailOk = x.noticeMail === "sent";
              return (
                <li key={p.id}>
                  <a href={`#praxis-${p.id}`} className="font-semibold underline">{p.name}</a>: Löschung ab {dateDe(x.deletionAt)}
                  {x.auto ? " (Löschantrag gestellt)" : ""}
                  {x.noticeSentAt ? ` · angekündigt am ${dateDe(x.noticeSentAt)}` : ""} ·{" "}
                  <span className={mailOk || x.manualNoticeAt ? "" : "font-semibold text-danger"}>{mailOk ? "E-Mail versendet" : `E-Mail nicht versendet (${MAIL_LABELS[x.noticeMail ?? "none"]})`}</span>
                  {x.manualNoticeAt ? ` · von Hand angekündigt (${x.manualNoticeVia ? MANUAL_NOTICE_VIAS[x.manualNoticeVia] : "Textform"}), zugegangen am ${dateDe(x.manualNoticeAt)}` : ""}
                  {x.reminderMail ? ` · Erinnerung: ${x.reminderMail === "sent" ? "versendet" : MAIL_LABELS[x.reminderMail]}` : ""}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
      <Suspense fallback={null}><SubscriptionTaxCard /></Suspense>
      <div className="mt-6"><HealthCard health={health} /></div>
      <Card className="mt-6">
        <h2 className="font-display text-xl font-semibold">E-Mail-Adresse von Hand bestätigen</h2>
        <p className="mt-1 text-sm text-muted">
          Nur wenn der Bestätigungslink nicht ankommt oder kein E-Mail-Versand eingerichtet ist. Mit bestätigter Adresse kann das Konto Einladungen von Praxen
          annehmen – deshalb vorher prüfen, wem die Adresse gehört. Wird protokolliert.
        </p>
        <ConfirmEmailForm />
      </Card>
      <h2 className="mt-10 font-display text-2xl font-semibold">Praxen verwalten</h2>
      <Card className="mt-4 p-0">
        <Table>
          <thead>
            <tr><th scope="col">Praxis</th><th scope="col">Tarif</th><th scope="col">Test bis</th><th scope="col">Plätze</th><th scope="col">Patient:innen</th><th scope="col">Termine 30 T.</th><th scope="col">Angelegt</th><th scope="col">Aktionen</th></tr>
          </thead>
          <tbody>
            {practices.map((p) => (
              <tr key={p.id} id={`praxis-${p.id}`} className="scroll-mt-24 target:bg-primary-soft">
                <td className="font-semibold">{p.name}{p.demo ? <> <Badge tone="info">Demo</Badge></> : null}</td>
                <td><p>{isPlanId(p.plan) ? PLANS[p.plan].label : p.plan}</p><Badge tone={p.subscriptionStatus === "active" ? "primary" : p.subscriptionStatus === "trialing" ? "info" : "accent"}>{p.subscriptionStatus}</Badge></td>
                <td>{dateDe(p.trialEndsAt)}</td>
                <td className="tabular-nums">{p.usedSeats} / {p.seats}</td>
                <td className="tabular-nums">{p.patients}</td>
                <td className="tabular-nums">{p.appointments30d}</td>
                <td>{dateDe(p.createdAt)}</td>
                <td>
                  <div className="flex min-w-72 flex-col gap-2">
                    <form action={setPlanAction} className="flex items-center gap-2">
                      <input type="hidden" name="organizationId" value={p.id} />
                      <label className="sr-only" htmlFor={`plan-${p.id}`}>Tarif</label>
                      <select id={`plan-${p.id}`} name="plan" defaultValue={p.plan} className="h-9 rounded-lg border border-border-input bg-surface px-2 text-sm">
                        {PLAN_IDS.map((id) => <option key={id} value={id}>{PLANS[id].label}</option>)}
                      </select>
                      <label className="sr-only" htmlFor={`seats-${p.id}`}>Plätze</label>
                      <input id={`seats-${p.id}`} name="seats" type="number" min={1} max={999} defaultValue={p.seats} className="h-9 w-16 rounded-lg border border-border-input bg-surface px-2 text-sm" />
                      <button className="text-sm font-semibold text-primary">setzen</button>
                    </form>
                    <form action={extendTrialAction} className="flex items-center gap-2">
                      <input type="hidden" name="organizationId" value={p.id} />
                      <label className="sr-only" htmlFor={`days-${p.id}`}>Tage</label>
                      <input id={`days-${p.id}`} name="days" type="number" min={1} max={90} defaultValue={14} className="h-9 w-16 rounded-lg border border-border-input bg-surface px-2 text-sm" />
                      <button className="text-sm font-semibold text-primary">Test verlängern</button>
                    </form>
                    {isPlanId(p.plan) && VOICE_ADDON_PLANS.includes(p.plan) ? (
                      <form action={setVoiceAddonAction} className="flex items-center gap-2">
                        <input type="hidden" name="organizationId" value={p.id} />
                        <input type="hidden" name="on" value={p.voiceAddon ? "0" : "1"} />
                        <span className="text-xs">KI-Telefon-Zusatzmodul: {p.voiceAddon ? "aktiv" : "aus"}</span>
                        <button className="text-sm font-semibold text-primary">{p.voiceAddon ? "abschalten" : "aktivieren"}</button>
                      </form>
                    ) : null}
                    {isPlanId(p.plan) && WEBSITE_ADDON_PLANS.includes(p.plan) ? (
                      <form action={setWebsiteAddonAction} className="flex items-center gap-2">
                        <input type="hidden" name="organizationId" value={p.id} />
                        <input type="hidden" name="on" value={p.websiteAddon ? "0" : "1"} />
                        <span className="text-xs">Website-Zusatzmodul: {p.websiteAddon ? "aktiv" : "aus"}</span>
                        <button className="text-sm font-semibold text-primary">{p.websiteAddon ? "abschalten" : "aktivieren"}</button>
                      </form>
                    ) : null}
                    {p.activeGrantForMe ? (
                      <form action={enterSupportAction}>
                        <input type="hidden" name="organizationId" value={p.id} />
                        <button className="text-sm font-semibold text-danger">Support-Zugriff starten</button>
                      </form>
                    ) : <span className="text-xs text-muted">keine Support-Freigabe</span>}
                    {p.owners.map((o) => <ResetButton key={o.id} userId={o.id} label={o.email} />)}
                    {p.deletionRequestedAt ? (
                      <div className="text-sm">
                        <p className="font-semibold text-danger">
                          {p.platformDeletion === "pending"
                            ? "Löschung nicht abgeschlossen. Bitte zurücknehmen und neu eintragen."
                            : p.platformDeletion === "test"
                              ? p.canDeleteTest && now.getTime() - p.deletionRequestedAt.getTime() <= TEST_DELETION_MAX_DAYS * 86_400_000
                                ? "Wird im nächsten nächtlichen Lauf gelöscht"
                                : "Vormerkung hinfällig: keine Testphase mehr oder abgelaufen. Bitte zurücknehmen."
                              : `Löschung ab ${dateDe(p.readonlyExpiry?.auto ? p.readonlyExpiry.deletionAt : deletionDueAt(p.deletionRequestedAt))}`}
                        </p>
                        {!p.platformDeletion ? (
                          <p className="text-xs text-muted">{p.readonlyExpiry?.auto ? "Automatisch nach dem Nur-Lesen-Modus." : "Von der Praxis beantragt. Nur sie kann das zurücknehmen."}</p>
                        ) : row.user.isPlatformOwner && (p.platformDeletion !== "request" || isWithinGrace(p.deletionRequestedAt)) ? (
                          <WithdrawDeletionForm organizationId={p.id} />
                        ) : null}
                      </div>
                    ) : row.user.isPlatformOwner && !p.demo ? (
                      <DeletePracticeForm organizationId={p.id} name={p.name} canDeleteTest={p.canDeleteTest} patients={p.patients} invoices={p.invoices} />
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
