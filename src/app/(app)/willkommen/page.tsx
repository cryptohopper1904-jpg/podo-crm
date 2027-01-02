import Link from "next/link";
import { eq } from "drizzle-orm";
import { ActionForm } from "@/components/action-form";
import { AddressAutocomplete, ZipInput } from "@/components/address-autocomplete";
import { Button, Card, Checkbox, Field, Input, LinkButton, Select } from "@/components/ui";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import { denyAccess, requireAuth } from "@/lib/auth/session";
import { STATES } from "@/lib/holidays";
import { currentStep, nextStep, ONBOARDING_STEPS, stepBySlug, type OnboardingKey, type OnboardingProgress } from "@/lib/onboarding";
import { OpeningHoursEditor } from "@/components/opening-hours-editor";
import { parseOnlineBookingSettings } from "@/lib/portal-booking";
import { DEFAULT_WEEK, storedPracticeHours } from "@/lib/opening-hours";
import { NEW_PRACTICE_VIEW_LEVEL, VIEW_LEVEL_HINTS, VIEW_LEVEL_LABELS, VIEW_LEVELS } from "@/lib/view-level";
import { currentViewLevel } from "@/server/view-level";
import { SERVICE_TEMPLATES } from "@/lib/service-templates";
import { isPrivateOnly, privateOnlyNote } from "@/lib/features";
import { QualificationFields } from "@/components/qualification-fields";
import { berlinDateIso } from "@/lib/format";
import { readQualification } from "@/lib/qualification";
import { inviteMemberAction } from "../einstellungen/actions";
import { fiscalIsTestMode } from "@/integrations/tse";
import { formatIban } from "@/lib/invoice-view";
import { cashSetupOf, setupChecks } from "@/server/onboarding";
import { applyServiceTemplateAction, completeStepAction, pauseSetupAction, saveCashStepAction, saveHoursStepAction, saveInvoiceStepAction, savePracticeStepAction, saveViewStepAction } from "./actions";

export const metadata = { title: "Willkommen" };

/** Rundgang: die Bereiche in der Reihenfolge eines Praxistags */
const TOUR = [
  { href: "/kalender", title: "1. Termin eintragen", text: "Im Kalender legst du Termine an, verschiebst sie und siehst freie Zeiten." },
  { href: "/kunden", title: "2. Akte öffnen", text: "Jede Person hat eine Akte mit Kontaktdaten, Anamnese, Einwilligungen, Fotos und allen Behandlungen." },
  { href: "/doku", title: "3. Behandlung dokumentieren", text: "Nach der Behandlung hältst du hier fest, was du gemacht hast." },
  { href: "/rechnungen", title: "4. Rechnung schreiben", text: "Aus der Behandlung wird eine Rechnung oder Quittung. Offene Beträge siehst du in der Liste." },
  { href: "/heute?rundgang=1", title: "5. Tag im Blick", text: "„Heute“ zeigt dir Termine, Aufgaben und offene Punkte. Hier startest du jeden Morgen." },
];

/** „Später“: Schritt offen lassen und zum nächsten gehen (er bleibt auf „Heute“ in der Einrichtungskarte stehen) */
function SkipButton({ step }: { step: OnboardingKey }) {
  return <LinkButton variant="ghost" href={`/willkommen?schritt=${nextStep(step).slug}`} className="mt-2">Später</LinkButton>;
}

function NextButton({ step, label = "Weiter" }: { step: string; label?: string }) {
  return (
    <form action={completeStepAction} className="mt-4">
      <input type="hidden" name="step" value={step} />
      <Button type="submit">{label}</Button>
    </form>
  );
}

export default async function WelcomePage({ searchParams }: PageProps<"/willkommen">) {
  const auth = await requireAuth("settings.manage");
  if (auth.role !== "owner" || auth.support) denyAccess(auth, "users.manage");
  const { schritt } = await searchParams;
  const [org] = await db.select().from(organizations).where(eq(organizations.id, auth.organization.id));
  const progress = (org.onboarding ?? {}) as OnboardingProgress;
  const step = stepBySlug(schritt) ?? currentStep(progress);
  const privateOnly = isPrivateOnly(org);
  const level = await currentViewLevel();
  const cash = cashSetupOf(org.settings);
  const registerInfo = String((org.settings as Record<string, unknown> | null)?.externalCashRegisterInfo ?? "");
  const checks = step.key === "done" ? await setupChecks(auth, org) : [];

  return (
    <div className="max-w-4xl">
      <h1 className="font-display text-3xl font-semibold">Willkommen bei PodoHero</h1>
      <p className="mt-1 text-muted">Schritt für Schritt ist {org.name} startklar. Jeder Schritt wird einzeln gespeichert, du kannst jederzeit unterbrechen.</p>
      <ol aria-label="Schritte" className="my-6 flex flex-wrap gap-2">
        {ONBOARDING_STEPS.map((s, i) => (
          <li key={s.key}>
            <Link
              href={`/willkommen?schritt=${s.slug}`}
              aria-current={s.key === step.key ? "step" : undefined}
              className={`inline-flex min-h-11 items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-semibold ${s.key === step.key ? "bg-primary text-on-primary" : progress[s.key] ? "bg-primary-soft text-primary-soft-text" : "bg-surface-2 text-muted"}`}
            >
              <span aria-hidden>{progress[s.key] && s.key !== step.key ? "✓" : i + 1}</span> {s.label}
            </Link>
          </li>
        ))}
      </ol>

      <Card>
        {step.key === "view" ? (
          <>
            <h2 className="mb-2 font-display text-xl font-semibold">Wie viel möchtest du sehen?</h2>
            <p className="mb-4 text-sm text-muted">
              Legt fest, wie viele Bereiche im Menü und auf der Startseite erscheinen. Gilt nur für dein Konto und lässt sich jederzeit unter
              Einstellungen → Ansicht ändern. Ausgeblendete Bereiche bleiben über „Mehr“ erreichbar.
            </p>
            <ActionForm action={saveViewStepAction} submit="Speichern und weiter">
              <fieldset className="flex flex-col gap-2">
                <legend className="sr-only">Ansicht wählen</legend>
                {VIEW_LEVELS.map((l) => (
                  <label key={l} className="flex cursor-pointer items-start gap-3 rounded-xl border border-border-input p-3 hover:bg-surface-2 has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
                    <input type="radio" name="level" value={l} defaultChecked={l === level} className="mt-0.5 size-5 shrink-0 accent-[var(--primary)]" />
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold">{VIEW_LEVEL_LABELS[l]}{l === NEW_PRACTICE_VIEW_LEVEL ? " (empfohlen für den Start)" : ""}</span>
                      <span className="block text-sm text-muted">{VIEW_LEVEL_HINTS[l]}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </ActionForm>
          </>
        ) : step.key === "hours" ? (
          <>
            <h2 className="mb-2 font-display text-xl font-semibold">Öffnungszeiten</h2>
            <p className="mb-4 text-sm text-muted">
              Wann ist die Praxis geöffnet? Danach richten sich freie Termine in der Online-Buchung und bei „Freien Termin finden“. Eigene Arbeitszeiten je
              Person stellst du später unter Team ein.
            </p>
            <ActionForm action={saveHoursStepAction} submit="Speichern und weiter">
              <OpeningHoursEditor name="hours" initial={storedPracticeHours(org.settings ?? {}) ?? DEFAULT_WEEK} />
            </ActionForm>
            <SkipButton step="hours" />
          </>
        ) : step.key === "practice" ? (
          <>
            <h2 className="mb-4 font-display text-xl font-semibold">Praxisdaten</h2>
            <p className="mb-4 text-sm text-muted">Erscheinen auf Rechnungen und Quittungen.</p>
            <ActionForm action={savePracticeStepAction} submit="Speichern und weiter">
              <Field label="Name der Praxis"><Input name="name" required defaultValue={org.name} /></Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Straße" className="sm:col-span-3"><AddressAutocomplete name="street" defaultValue={org.street ?? ""} /></Field>
                <Field label="PLZ"><ZipInput name="zip" defaultValue={org.zip ?? ""} /></Field>
                <Field label="Ort" className="sm:col-span-2"><Input name="city" defaultValue={org.city ?? ""} /></Field>
                <Field label="Telefon"><Input name="phone" defaultValue={org.phone ?? ""} /></Field>
                <Field label="E-Mail"><Input name="email" type="email" defaultValue={org.email ?? ""} /></Field>
              </div>
              <Field label="Bundesland" hint="Für Feiertage im Kalender">
                <Select name="state" defaultValue={org.state}>
                  {Object.entries(STATES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </Select>
              </Field>
              <QualificationFields initial={readQualification(org.settings)} today={berlinDateIso(new Date())} />
              <Checkbox name="smallBusiness" defaultChecked={org.smallBusiness} label="Kleinunternehmerregelung (§ 19 UStG)" />
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 text-sm font-semibold">Abrechnung</legend>
                <label className="flex min-h-11 items-center gap-3 text-[15px]">
                  <input type="radio" name="billingMode" value="private_only" defaultChecked={privateOnly} className="size-5 accent-[var(--primary)]" />
                  Privat &amp; Selbstzahler (ohne Kassenzulassung)
                </label>
                <label className="flex min-h-11 items-center gap-3 text-[15px]">
                  <input type="radio" name="billingMode" value="with_gkv" defaultChecked={!privateOnly} className="size-5 accent-[var(--primary)]" />
                  mit Kassenzulassung (GKV-Verordnungen)
                </label>
                <p className="text-sm text-muted">{privateOnlyNote()}</p>
              </fieldset>
            </ActionForm>
          </>
        ) : step.key === "invoice" ? (
          <>
            <h2 className="mb-2 font-display text-xl font-semibold">Angaben für Rechnungen</h2>
            <p className="mb-4 text-sm text-muted">
              Steuernummer oder USt-IdNr. ist auf Rechnungen über 250 € Pflicht. Mit IBAN bekommen offene Rechnungen einen GiroCode zum Bezahlen per Banking-App.
            </p>
            <ActionForm action={saveInvoiceStepAction} submit="Speichern und weiter">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Steuernummer"><Input name="taxNumber" defaultValue={org.taxNumber ?? ""} /></Field>
                <Field label="USt-IdNr. (falls vorhanden)"><Input name="vatId" defaultValue={org.vatId ?? ""} /></Field>
                <Field label="IBAN"><Input name="iban" defaultValue={org.iban ? formatIban(org.iban) : ""} autoComplete="off" spellCheck={false} /></Field>
                <Field label="BIC (optional)"><Input name="bic" defaultValue={org.bic ?? ""} autoComplete="off" spellCheck={false} /></Field>
                <Field label="Bank"><Input name="bankName" defaultValue={org.bankName ?? ""} /></Field>
                <Field label="Kontoinhaber:in" hint="Leer = Name der Praxis"><Input name="accountHolder" defaultValue={org.accountHolder ?? ""} maxLength={70} /></Field>
              </div>
            </ActionForm>
            <SkipButton step="invoice" />
          </>
        ) : step.key === "cash" ? (
          <>
            <h2 className="mb-2 font-display text-xl font-semibold">Wie nimmst du Bar- und Kartenzahlungen an?</h2>
            <p className="mb-4 text-sm text-muted">
              Davon hängt ab, was auf deinen Belegen steht. Ein reines Kartengerät, zum Beispiel von SumUp, ist noch keine Kasse. Bist du unsicher, frag deine Steuerberatung und wähle „Später“.
            </p>
            <ActionForm action={saveCashStepAction} submit="Speichern und weiter">
              <fieldset className="flex flex-col gap-2">
                <legend className="sr-only">Kasse wählen</legend>
                {[
                  { id: "external", label: "Ich habe eine eigene Kasse mit TSE", text: "Jede Zahlung kommt zuerst in deine Kasse, sie druckt auch den Kassenbeleg. PodoHero vermerkt die Zahlung nur an der Rechnung." },
                  { id: "podohero", label: "Ich möchte PodoHero als Kasse nutzen", text: fiscalIsTestMode() ? "Noch im Testmodus: Die Belege tragen eine Testsignatur und sind keine gültigen Kassenbelege. Bitte noch nicht für echte Zahlungen nutzen." : "PodoHero signiert Zahlungen und erstellt Kassenbeleg und Tagesabschluss." },
                  { id: "none", label: "Nur Überweisung oder Zahlungslink", text: "Du nimmst weder Bargeld noch Karten an. Dafür brauchst du keine Kasse." },
                ].map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-border-input p-3 hover:bg-surface-2 has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
                    <input type="radio" name="cash" value={c.id} required defaultChecked={cash === c.id} className="mt-0.5 size-5 shrink-0 accent-[var(--primary)]" />
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold">{c.label}</span>
                      <span className="block text-sm text-muted">{c.text}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <Field label="Deine Kasse" hint="Nur bei eigener Kasse: Hersteller, Modell und TSE-Seriennummer"><Input name="register" maxLength={200} autoComplete="off" defaultValue={registerInfo} /></Field>
            </ActionForm>
            <SkipButton step="cash" />
          </>
        ) : step.key === "tour" ? (
          <>
            <h2 className="mb-2 font-display text-xl font-semibold">So läuft ein Tag mit PodoHero</h2>
            <p className="mb-4 text-sm text-muted">Schau dir die Bereiche kurz an. Sie öffnen sich in einem neuen Tab, die Einrichtung bleibt hier offen.</p>
            <ol className="flex flex-col gap-2">
              {TOUR.map((t) => (
                <li key={t.href} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-border p-4">
                  <div className="min-w-0 flex-[1_1_16rem]">
                    <p className="font-semibold">{t.title}</p>
                    <p className="text-sm text-muted">{t.text}</p>
                  </div>
                  <a href={t.href} target="_blank" rel="noreferrer" aria-label={`Ansehen: ${t.title}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary">Ansehen</a>
                </li>
              ))}
            </ol>
            <NextButton step="tour" />
          </>
        ) : step.key === "services" ? (
          <>
            <h2 className="mb-4 font-display text-xl font-semibold">Leistungen</h2>
            <p className="mb-4 text-sm text-muted">Wähle eine Vorlage. Bereits vorhandene Leistungen und eigene Preise bleiben unverändert; alles lässt sich später unter Einstellungen → Leistungen anpassen.</p>
            <ActionForm action={applyServiceTemplateAction} submit="Vorlage übernehmen und weiter">
              {Object.entries(SERVICE_TEMPLATES).filter(([id]) => !privateOnly || id !== "gkv").map(([id, t]) => (
                <label key={id} className="flex cursor-pointer gap-3 rounded-xl border border-border p-4 has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
                  <input type="radio" name="template" value={id} defaultChecked={id === (privateOnly ? "selfpay" : "standard")} className="mt-1 size-5 accent-[var(--primary)]" />
                  <span><span className="block font-semibold">{t.label}</span><span className="text-sm text-muted">{t.description}</span></span>
                </label>
              ))}
            </ActionForm>
          </>
        ) : step.key === "team" ? (
          <>
            <h2 className="mb-4 font-display text-xl font-semibold">Team einladen</h2>
            <p className="mb-4 text-sm text-muted">Lege Kolleg:innen mit Rolle und Startpasswort an. Inhaber:in, Podolog:innen und Azubis belegen einen Platz – Empfang und Steuerberatung sind kostenlos. Weitere Personen jederzeit unter Einstellungen → Team.</p>
            <ActionForm action={inviteMemberAction} submit="Einladen">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name"><Input name="name" required /></Field>
                <Field label="E-Mail"><Input name="email" type="email" required /></Field>
                <Field label="Rolle">
                  <Select name="role" defaultValue="therapist">
                    <option value="therapist">Podolog:in</option>
                    <option value="reception">Empfang/Verwaltung</option>
                    <option value="trainee">Azubi/Praktikant:in</option>
                    <option value="accountant">Steuerberatung</option>
                    <option value="owner">Inhaber:in</option>
                  </Select>
                </Field>
                <Field label="Startpasswort" hint="min. 12 Zeichen – gilt nur für ein neues Konto"><Input name="password" type="text" minLength={12} autoComplete="off" required /></Field>
              </div>
            </ActionForm>
            <NextButton step="team" />
          </>
        ) : step.key === "import" ? (
          <>
            <h2 className="mb-4 font-display text-xl font-semibold">Daten importieren</h2>
            <p className="text-sm text-muted">Patient:innen, Leistungen, Gutscheine und Rechnungen aus der Excel-Vorlage oder einer CSV-Datei übernehmen – mit Vorschau und Prüfbericht, bevor etwas gespeichert wird.</p>
            <LinkButton href="/einstellungen/import" variant="secondary" className="mt-4">Zum Import</LinkButton>
            <NextButton step="import" label="Erledigt – weiter" />
            <SkipButton step="import" />
          </>
        ) : step.key === "integrations" ? (
          <>
            <h2 className="mb-4 font-display text-xl font-semibold">Schnittstellen</h2>
            <p className="text-sm text-muted">lexoffice, SumUp, Doctolib, E-Mail, SMS und mehr. Alle Schnittstellen starten im Testmodus – es geht nichts nach außen, bis du sie verbindest.</p>
            <LinkButton href="/einstellungen/schnittstellen" variant="secondary" className="mt-4">Zu den Schnittstellen</LinkButton>
            <NextButton step="integrations" label="Erledigt – weiter" />
            <SkipButton step="integrations" />
          </>
        ) : (
          <>
            <h2 className="mb-2 font-display text-xl font-semibold">{checks.every((c) => c.done) ? "Fertig!" : "Fast fertig"}</h2>
            <p className="text-sm text-muted">{checks.every((c) => c.done) ? "Deine Praxis ist eingerichtet." : "Diese Punkte sind noch offen. Du kannst sie jetzt oder später erledigen."}</p>
            <ul className="mt-4 flex flex-col divide-y divide-border">
              {checks.map((c) => (
                <li key={c.label} className="flex items-start gap-3 py-2">
                  <span aria-hidden className={c.done ? "text-success" : "text-muted"}>{c.done ? "✓" : "○"}</span>
                  <div className="min-w-0">
                    <span className="font-semibold">{c.label}</span>
                    <span className="sr-only">{c.done ? " (erledigt)" : " (offen)"}</span>
                    {c.done ? null : <p className="text-sm text-muted">{c.hint} · <Link href={c.href} className="font-semibold text-primary underline underline-offset-2">Ergänzen</Link></p>}
                  </div>
                </li>
              ))}
            </ul>
            {parseOnlineBookingSettings(org.settings).enabled ? null : (
              <p className="mt-3 text-sm text-muted">
                Die Online-Buchung ist noch aus. Sollen Patient:innen selbst Termine buchen, schalte sie unter{" "}
                <Link href="/einstellungen/praxis#online-buchung" className="font-semibold text-primary underline underline-offset-2">Einstellungen → Praxis</Link> ein.
              </p>
            )}
            {checks.every((c) => c.done) ? (
              <NextButton step="done" label="Zur Startseite" />
            ) : (
              <div className="flex flex-wrap items-end gap-x-3">
                {/* offene Punkte bleiben als Karte auf „Heute“, bis die Einrichtung ausdrücklich abgeschlossen wird */}
                <form action={pauseSetupAction} className="mt-4"><Button type="submit">Zur Startseite</Button></form>
                <form action={completeStepAction} className="mt-4">
                  <input type="hidden" name="step" value="done" />
                  <Button type="submit" variant="ghost">Einrichtung trotzdem abschließen</Button>
                </form>
              </div>
            )}
          </>
        )}
      </Card>
      {progress.guided && !progress.done && step.key !== "done" ? (
        <form action={pauseSetupAction} className="mt-4">
          <Button type="submit" variant="ghost">Später weitermachen</Button>
        </form>
      ) : null}
    </div>
  );
}
