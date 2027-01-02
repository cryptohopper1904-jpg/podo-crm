import Link from "next/link";
import { eq } from "drizzle-orm";
import { ActionForm } from "@/components/action-form";
import { PayeeForm } from "@/components/payee-form";
import { AddressAutocomplete, ZipInput } from "@/components/address-autocomplete";
import { Badge, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import { requireAuth } from "@/lib/auth/session";
import { STATES } from "@/lib/holidays";
import { missingTaxId } from "@/lib/invoice-required";
import { imprintSettings, missingImprintFields } from "@/lib/imprint";
import { PRIVATE_ONLY_LABEL, isPrivateOnly, privateOnlyNote } from "@/lib/features";
import { readDunningSettings } from "@/lib/dunning";
import { formatIban } from "@/lib/invoice-view";
import { NO_HOURS_NOTE, openingSummary } from "@/lib/opening-hours";
import { parseOnlineBookingSettings } from "@/lib/portal-booking";
import { practiceWebsite, readDocumentSettings } from "@/lib/practice-documents";
import { QualificationFields } from "@/components/qualification-fields";
import { berlinDateIso } from "@/lib/format";
import { readQualification } from "@/lib/qualification";
import { LOGO_KINDS, LOGO_LABEL, logoInfo } from "@/server/practice-logos";
import { removeLogoAction, saveBankTaxAction, saveBillingModeAction, saveGkvMasterDataAction, saveOnlineBookingAction, savePracticeAction, saveQualificationAction } from "../actions";
import { LEGS_PODOLOGIE, ikProblem } from "@/lib/rules/gkv-ids";
import { DocumentsForm } from "./documents-form";
import { DunningForm } from "./dunning-form";
import { ImprintForm } from "./imprint-form";
import { ImprintWarning } from "./imprint-warning";
import { OnlineRequestRetentionNote } from "@/components/online-request-retention-note";
import { LogoUpload } from "./logo-upload";
import { Gkv302Card } from "./gkv302-card";
import { HashDetails } from "@/components/hash-details";
import { AiRepliesForm } from "./ai-replies-form";
import { aiReplySettings } from "@/lib/ai-replies";
import { avvAcceptedAtLeast, RETENTION_MIN_AVV } from "@/lib/legal";

const LOGO_HINT = {
  compact: "Nur das Zeichen (z. B. der Fuß). Erscheint dezent auf Anamnese- und Doku-Bögen sowie auf Quittungen.",
  full: "Das vollständige Logo mit Schriftzug. Erscheint im Rechnungskopf und in E-Mails an Patient:innen (z. B. Terminerinnerungen).",
} as const;

export const metadata = { title: "Praxis" };

export default async function PracticeSettings() {
  const auth = await requireAuth("settings.manage");
  const [o] = await db.select().from(organizations).where(eq(organizations.id, auth.organization.id));
  const s = o.settings as { materialCostCents?: number };
  const logos = await logoInfo(o.id);
  const doc = readDocumentSettings(o.settings);
  const qualification = readQualification(o.settings);
  const canQualify = auth.role === "owner" && !auth.support;
  const logoCount = LOGO_KINDS.filter((k) => logos[k]).length;
  const imprint = imprintSettings(o.settings);
  const imprintMissing = missingImprintFields(o, o.settings).length > 0;
  const aiReplies = aiReplySettings(o.settings);
  const bookingOn = parseOnlineBookingSettings(o.settings).enabled;
  const publicUrl = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
  return (
    <div className="flex flex-col gap-6">
    {/* Lange Seite: Name und Anschrift offen, alles Weitere eingeklappt mit Stand in der Kopfzeile. Sprungmarken und Fehler klappen auf. */}
    <ImprintWarning org={o} settings={o.settings} />
    <Card id="anschrift" className="scroll-mt-24">
      <h2 className="mb-4 font-display text-lg font-semibold">Name, Anschrift und Kontakt</h2>
      <ActionForm action={savePracticeAction} stickyActions>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Praxisname"><Input name="name" defaultValue={o.name} required readOnly={!!auth.support} /></Field>
          <Field label="Rechtlicher Name (Rechnung)"><Input name="legalName" defaultValue={o.legalName ?? ""} readOnly={!!auth.support} /></Field>
          <Field label="Bundesland">
            <Select name="state" defaultValue={o.state}>{Object.entries(STATES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
          </Field>
          <Field label="Straße"><AddressAutocomplete name="street" defaultValue={o.street ?? ""} /></Field>
          <Field label="PLZ"><ZipInput name="zip" defaultValue={o.zip ?? ""} /></Field>
          <Field label="Ort"><Input name="city" defaultValue={o.city ?? ""} /></Field>
          <Field label="Telefon"><Input name="phone" defaultValue={o.phone ?? ""} /></Field>
          <Field label="E-Mail"><Input name="email" type="email" defaultValue={o.email ?? ""} /></Field>
          <Field label="Materialkosten" hint="je Behandlung"><Input suffix="€" name="materialCost" defaultValue={((s.materialCostCents ?? 350) / 100).toFixed(2).replace(".", ",")} /></Field>
        </div>
        <p className="text-sm text-muted">
          Öffnungszeiten ({openingSummary(o.settings) ?? NO_HOURS_NOTE}) je Wochentag unter{" "}
          <Link className="font-semibold text-primary underline" href="/einstellungen/oeffnungszeiten">Einstellungen → Öffnungszeiten</Link>.
        </p>
        {/* Support: gesperrt; ein gesperrtes Feld wird nicht mitgesendet, der bestehende Wert daher verdeckt */}
        {auth.support && o.smallBusiness ? <input type="hidden" name="smallBusiness" value="on" /> : null}
        <Checkbox name="smallBusiness" defaultChecked={o.smallBusiness} disabled={!!auth.support} label="Kleinunternehmer nach § 19 UStG (keine Umsatzsteuer auf Rechnungen)" />
      </ActionForm>
    </Card>
    <HashDetails id="qualifikation" title="Qualifikation und Heilpraktikererlaubnis" status={qualification ? <Badge tone="primary">{qualification.kind === "podologist" ? "ohne Erlaubnis" : "mit Erlaubnis"}</Badge> : <Badge>nicht angegeben</Badge>}>
      <div>
        <p className="mb-4 text-sm text-muted">Legt fest, welche Hinweise PodoHero zur ärztlichen Verordnung zeigt. {canQualify ? "" : "Ändern kann das nur die Inhaber:in."}</p>
        <ActionForm action={saveQualificationAction} hideSubmit={!canQualify}>
          <QualificationFields initial={qualification} today={berlinDateIso(new Date())} disabled={!canQualify} />
        </ActionForm>
      </div>
    </HashDetails>
    <HashDetails id="impressum" title="Impressum (Pflichtangaben)" status={imprintMissing ? <Badge tone="warn">Angaben fehlen</Badge> : imprint.licence && !imprint.authority ? <Badge tone="warn">Aufsichtsbehörde fehlt</Badge> : <Badge tone="primary">vollständig</Badge>}>
      <div>
        <p className="mb-4 text-sm text-muted">
          Für das Impressum der Praxis-Website und der Online-Buchung (§ 5 DDG). Name, Anschrift, E-Mail und Telefon kommen aus den Praxisdaten oben.
          Ohne diese Angaben und die mit * markierten Felder ist die Online-Buchung gesperrt.
        </p>
        <ImprintForm initial={imprint} />
      </div>
    </HashDetails>
    <HashDetails id="logos" title="Logos" hint={logoCount ? `${logoCount} von ${LOGO_KINDS.length} hinterlegt` : "noch keines hinterlegt"}>
      <div>
        <p className="mb-4 text-sm text-muted">Ohne Logo erscheinen Belege und E-Mails wie bisher mit dem Praxisnamen.</p>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {LOGO_KINDS.map((kind) => {
            const l = logos[kind];
            return (
              // Subgrid: Beschreibung · Vorschau · Upload teilen sich die Zeilen beider Spalten → Upload-Felder auf einer Linie
              <div key={kind} className="flex flex-col gap-3 rounded-xl border border-border p-4 lg:row-span-3 lg:grid lg:grid-rows-subgrid">
                <p className="text-sm text-muted">{LOGO_HINT[kind]}</p>
                {l ? (
                  <div className="flex items-center gap-4">
                    {/* eslint-disable-next-line @next/next/no-img-element -- geschützte API-Route */}
                    <img src={`/api/praxis/logo/${kind}?v=${l.sha256.slice(0, 12)}`} alt={LOGO_LABEL[kind]} className="h-20 max-w-48 rounded-lg bg-white object-contain p-1" />
                    <div className="text-[13px] text-muted">
                      <p>{l.mime === "image/png" ? "PNG" : "JPEG"} · {l.width} × {l.height} px · {Math.ceil(l.sizeBytes / 1024)} KB</p>
                      <form action={removeLogoAction} className="mt-2">
                        <input type="hidden" name="kind" value={kind} />
                        <button type="submit" className="min-h-11 text-sm font-semibold text-danger">Logo entfernen</button>
                      </form>
                    </div>
                  </div>
                ) : (
                  <div className="hidden lg:block" />
                )}
                <LogoUpload kind={kind} label={l ? `${LOGO_LABEL[kind]} ersetzen` : LOGO_LABEL[kind]} />
              </div>
            );
          })}
        </div>
      </div>
    </HashDetails>
    <HashDetails id="bankverbindung" title="Bankverbindung & Steuer (Rechnungen)" status={
      <span className="flex flex-wrap justify-end gap-1">
        {missingTaxId(o) ? <Badge tone="warn">Steuernummer fehlt</Badge> : null}
        {!o.iban ? <Badge tone="warn">IBAN fehlt</Badge> : missingTaxId(o) ? null : <Badge tone="primary">IBAN hinterlegt</Badge>}
      </span>
    }>
      <div>
        <p className="mb-4 text-sm text-muted">Erscheint in der Fußzeile jeder Rechnung. Mit gültiger IBAN druckt PodoHero auf offene Rechnungen einen GiroCode zum Bezahlen per Banking-App.</p>
        <PayeeForm action={saveBankTaxAction} support={!!auth.support}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Kontoinhaber:in" hint="Leer = rechtlicher Name bzw. Praxisname"><Input name="accountHolder" defaultValue={o.accountHolder ?? ""} maxLength={70} /></Field>
            <Field label="IBAN"><Input name="iban" defaultValue={o.iban ? formatIban(o.iban) : ""} autoComplete="off" spellCheck={false} /></Field>
            <Field label="BIC (optional)"><Input name="bic" defaultValue={o.bic ?? ""} autoComplete="off" spellCheck={false} /></Field>
            <Field label="Bank"><Input name="bankName" defaultValue={o.bankName ?? ""} /></Field>
            <Field label="Steuernummer"><Input name="taxNumber" defaultValue={o.taxNumber ?? ""} /></Field>
            <Field label="USt-IdNr. (falls vorhanden)"><Input name="vatId" defaultValue={o.vatId ?? ""} /></Field>
          </div>
        </PayeeForm>
      </div>
    </HashDetails>
    <HashDetails id="belege" title="Belege: Fußzeile & Terminbuchung" hint="Texte und Buchungslink auf Rechnungen und Quittungen">
      <div>
        <p className="mb-4 text-sm text-muted">Angaben für Rechnungen und Quittungen.</p>
        <DocumentsForm
          key={doc.qualification ?? ""}
          doc={doc}
          websiteUrl={practiceWebsite(o.settings)}
          ownBookingUrl={publicUrl ? `${publicUrl}/buchen/${o.slug}` : null}
          ownBookingActive={bookingOn}
        />
      </div>
    </HashDetails>
    <HashDetails id="mahnwesen" title="Mahnwesen" hint="Fristen und Texte für überfällige Rechnungen">
      <div>
        <p className="mb-4 text-sm text-muted">
          Stufen für überfällige Privatrechnungen: Zahlungserinnerung, 1. Mahnung, 2. Mahnung (letzte Mahnung). Erstellen und Versand unter Rechnungen → Mahnungen.
        </p>
        <DunningForm settings={readDunningSettings(o.settings as Record<string, unknown>)} support={!!auth.support} />
      </div>
    </HashDetails>
    <Card id="online-buchung" className="scroll-mt-24">
      <h2 className="mb-2 font-display text-lg font-semibold">Online-Buchung</h2>
      <p className="mb-3 text-sm text-muted">Eigene Buchungsseite für Selbstzahler-Leistungen (Alternative/Ergänzung zu Doctolib). Eingeschaltet können Patient:innen auf der Buchungsseite und im Patientenportal selbst Termine buchen und Portal-Termine verschieben.</p>
      <ActionForm action={saveOnlineBookingAction}>
        <Checkbox name="enabled" defaultChecked={bookingOn} label="Online-Buchung einschalten" />
      </ActionForm>
      <p className="mt-4 text-sm text-muted">{bookingOn ? "Link auf der Website, bei Google und in WhatsApp teilen:" : "Dieser Link funktioniert erst, wenn die Online-Buchung eingeschaltet ist:"}</p>
      <a href={`/buchen/${o.slug}`} target="_blank" rel="noreferrer" className="mt-2 inline-block break-all font-semibold text-primary">{(process.env.PUBLIC_URL ?? "")}/buchen/{o.slug}</a>
      <OnlineRequestRetentionNote active={avvAcceptedAtLeast(o.settings, RETENTION_MIN_AVV)} className="mt-3" />
    </Card>
    <HashDetails id="ki-antworten" title="KI-Antwortvorschläge (Posteingang)" status={<Badge>{aiReplies.enabled ? "eingeschaltet" : "aus"}</Badge>}>
      <div>
        <p className="mb-4 text-sm text-muted">
          Standard: aus. Eingeschaltet erzeugt ein KI-Dienst auf Knopfdruck Antwortentwürfe für E-Mail, SMS und WhatsApp im Posteingang sowie für
          Antworten auf Google-Bewertungen. KIM-Nachrichten (Arztbriefe) gehen nie an den KI-Dienst. Der Sprachbericht hat eine eigene Freigabe unter
          Schnittstellen. Den Dienst selbst richtest du unter{" "}
          <Link className="font-semibold text-primary underline" href="/einstellungen/schnittstellen">Einstellungen → Schnittstellen</Link> ein.
        </p>
        {/* Einschalten nur Inhaber:in (Recht M-88-7), Ausschalten jede Person mit settings.manage */}
        <AiRepliesForm initial={aiReplies} disabled={!!auth.support} canEnable={auth.role === "owner" && !auth.support} />
      </div>
    </HashDetails>
    <Card>
      <h2 className="mb-2 font-display text-lg font-semibold">Abrechnung</h2>
      <ActionForm action={saveBillingModeAction}>
        <div>
          <Checkbox name="privateOnly" defaultChecked={isPrivateOnly(o)} label={PRIVATE_ONLY_LABEL} aria-describedby="private-only-note" />
          <p id="private-only-note" className="ml-8 text-sm text-muted">{privateOnlyNote()}</p>
        </div>
      </ActionForm>
    </Card>
    {/* Kassen-Themen stehen unten und eingeklappt: Name, Anschrift und Kontakt braucht jede Praxis zuerst (UX E-08).
        Sprungmarken (#kassenzulassung, #direktabrechnung) klappen den Abschnitt auf (hash-details.tsx). */}
    {isPrivateOnly(o) ? null : (
      <HashDetails title="Kassenzulassung und Direktabrechnung (GKV)" hint="IK, Leistungserbringergruppe, Tarifkennzeichen, Kostenträgerdateien">
      <Card id="kassenzulassung" className="scroll-mt-24">
        <h2 className="mb-1 font-display text-lg font-semibold">Kassenzulassung (GKV)</h2>
        <p className="mb-4 text-sm text-muted">
          Für die Abrechnung mit den Krankenkassen: Institutionskennzeichen (IK) der Praxis, Leistungserbringergruppe laut Vergütungsliste und Stand der Zulassung.
        </p>
        {o.ik && ikProblem(o.ik) ? <p className="mb-3 rounded-xl bg-warn-soft px-4 py-3 text-sm font-medium text-warn-soft-text">{ikProblem(o.ik, "Gespeichertes IK")}</p> : null}
        <PayeeForm action={saveGkvMasterDataAction} support={!!auth.support}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="IK der Praxis" hint="9 Ziffern, Prüfziffer wird geprüft"><Input name="ik" defaultValue={o.ik ?? ""} inputMode="numeric" maxLength={11} autoComplete="off" /></Field>
            <Field label="Leistungserbringergruppe">
              <Select name="legsCode" defaultValue={o.legsCode ?? ""}>
                <option value="">– bitte wählen –</option>
                {Object.entries(LEGS_PODOLOGIE).map(([k, v]) => <option key={k} value={k}>{k} · {v.label}</option>)}
              </Select>
            </Field>
            <Field label="Zulassung seit"><Input type="date" name="gkvAdmissionDate" defaultValue={o.gkvAdmissionDate ?? ""} /></Field>
            <Field label="Vertragsstand" hint="z. B. Vertrag § 125 Podologie i. d. F. 16.06.2025"><Input name="gkvContractNote" defaultValue={o.gkvContractNote ?? ""} maxLength={300} /></Field>
          </div>
        </PayeeForm>
      </Card>
      <Gkv302Card org={o.id} readOnly={auth.readOnly} support={!!auth.support} />
      </HashDetails>
    )}
    </div>
  );
}
