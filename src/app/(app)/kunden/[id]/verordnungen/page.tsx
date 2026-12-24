import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { FileImage, FileSignature, FileText, Plus } from "lucide-react";
import { withOrg } from "@/db";
import { services } from "@/db/schema";
import { Badge, Card, CardTitle, Empty, FormSuccess, LinkButton, pageTitleBox, pageTitleCls, BackLink } from "@/components/ui";
import { TrafficLight } from "@/components/traffic-light";
import { requireAuth } from "@/lib/auth/session";
import { berlinDateIso, dateDe, fullName, money } from "@/lib/format";
import { DIAGNOSIS_GROUPS, RULES_VERSION, STATUS_LABEL, copaymentOverpaid, hasAnlage3Fields, type DiagnosisGroup, type PrescriptionStatus } from "@/lib/rules/prescription";
import { ocrStatus } from "@/server/ocr";
import { externalRegisterEnabled } from "@/server/kasse";
import { PAYMENT_METHOD_LABEL } from "@/lib/invoice-labels";
import { DISTRIBUTION_OPEN, overpaidText } from "@/server/copayments";
import { COPAYMENT_METHODS, listPatientPrescriptions, prescriptionCorrectable } from "@/server/prescriptions";
import { INSURED_STATUS, kvnrProblem } from "@/lib/rules/gkv-ids";
import type { PriceSnapshot } from "@/lib/rules/prescription";
import { HISTORY_LABEL, changedValueText, legacyReopen } from "@/lib/rules/prescription-history";
import { TREATMENT_START_UNCLEAR, askTreatmentStart, treatmentStartEditable, treatmentStartUnclear } from "@/lib/rules/treatment-start";
import { copaymentCollectedLabel, copaymentFormVisible, legacyCopayment, legacyEndedText } from "@/lib/rules/copayment";
import { ExemptionsCard } from "./exemptions-card";
import { CopaymentLegacyReset, CopaymentReceiptForm, CopaymentRefundForm, CopaymentRestForm, CopaymentStartForm } from "./copayment-form";
import { PrescriptionForm, type PrescriptionInitial } from "./prescription-form";
import { TreatmentStartForm } from "./treatment-start-form";
import { StatusControls } from "./status-controls";
import { FollowUpRequestForm } from "./follow-up-form";
import { followUpExpectedAction } from "./actions";
import { downloadAllowed } from "@/lib/auth/access";
import { GkvBillingSection } from "./gkv-billing-section";
import { PrescriptionSteps } from "@/components/prescription-steps";

export const metadata = { title: "Verordnungen" };

export default async function PatientPrescriptionsPage(props: PageProps<"/kunden/[id]/verordnungen">) {
  const { id } = await props.params;
  const sp = await props.searchParams;
  const auth = await requireAuth("medical.read");
  const data = await listPatientPrescriptions(auth, id);
  if (!data) notFound();
  const org = auth.organization.id;
  const canWrite = auth.can("medical.write");
  // Zuzahlung quittieren = Kassenvorgang am Tresen (Recht „Rechnungen schreiben“), nicht im Support-/Nur-Lese-Modus
  const canCash = auth.can("invoices.write");
  const canSeeInvoices = auth.can("invoices.read");
  const external = canCash ? await externalRegisterEnabled(auth) : false;
  const pdfAllowed = downloadAllowed(auth, "gkv_document");
  const editId = typeof sp.bearbeiten === "string" ? sp.bearbeiten : null;
  const showForm = canWrite && (sp.neu === "1" || !!editId);
  const catalog = showForm
    ? await withOrg(org, (tx) =>
        tx.select({ position: services.gkvPosition, label: services.name }).from(services).where(and(eq(services.organizationId, org), isNotNull(services.gkvPosition), eq(services.active, true))).orderBy(asc(services.gkvPosition)),
      )
    : [];
  const ocrInfo = showForm ? await ocrStatus(auth) : null;
  const editing = editId ? data.prescriptions.find((p) => p.id === editId && ((p.status === "open" && p.dates.length === 0) || p.status === "correction_needed" || prescriptionCorrectable(p, p.dates.length))) : undefined;
  const correcting = !!editing && prescriptionCorrectable(editing, editing.dates.length);
  const initial: PrescriptionInitial = editing
    ? {
        id: editing.id,
        issuedAt: editing.issuedAt,
        doctorName: editing.doctorName ?? "",
        doctorLanr: editing.doctorLanr ?? "",
        doctorBsnr: editing.doctorBsnr ?? "",
        diagnosisGroup: editing.diagnosisGroup as DiagnosisGroup,
        icd10: editing.icd10 ?? "",
        remedy: editing.remedy ?? "",
        units: editing.units,
        frequencyPerWeek: editing.frequencyPerWeek ?? "",
        homeVisit: editing.homeVisit,
        urgent: editing.urgent,
        copaymentExempt: editing.copaymentExempt,
        startedOn: editing.treatmentStart?.on ?? "",
        therapyReportRequested: editing.therapyReportRequested,
        positions: editing.positions,
        scanMediaId: editing.scanMediaId,
        icd10Second: editing.icd10Second ?? "",
        diagnosisText: editing.diagnosisText ?? "",
        leitsymptomatik: editing.leitsymptomatik ?? "",
        leitsymptomatikText: editing.leitsymptomatikText ?? "",
        insurerIk: editing.insurerIk ?? "",
        insuranceNumber: editing.insuranceNumber ?? "",
        insuredStatus: editing.insuredStatus ?? "",
        accident: editing.accident,
        bvg: editing.bvg,
        doctorSigned: editing.doctorSigned ?? false,
      }
    : {
        issuedAt: berlinDateIso(),
        doctorName: "",
        doctorLanr: "",
        doctorBsnr: "",
        diagnosisGroup: "DF",
        icd10: "",
        remedy: "",
        units: 6,
        frequencyPerWeek: DIAGNOSIS_GROUPS.DF.defaultFrequency,
        homeVisit: data.patient.homeVisit,
        urgent: false,
        copaymentExempt: false,
        startedOn: "",
        therapyReportRequested: false,
        positions: [],
        icd10Second: "",
        diagnosisText: "",
        leitsymptomatik: "",
        leitsymptomatikText: "",
        // Personalienfeld aus der Akte vorbelegen (auf der Verordnung prüfen)
        insurerIk: data.patient.insurerIk ?? "",
        insuranceNumber: data.patient.insuranceNumber ?? "",
        insuredStatus: data.patient.insuredStatus ?? "",
        accident: false,
        bvg: false,
        doctorSigned: false,
      };
  const hints = typeof sp.hinweise === "string" ? sp.hinweise.split("\n").filter(Boolean).slice(0, 5) : [];

  return (
    <div className="max-w-7xl">
      <header className="mb-6 flex flex-wrap items-end gap-4">
        <div className={pageTitleBox}>
          <BackLink href={`/kunden/${id}`} label={`Akte ${fullName(data.patient)}`} />
          <h1 className={pageTitleCls}>Verordnungen</h1>
          <p className="text-sm text-muted">
            {data.patient.insuranceType === "gkv" ? `GKV${data.patient.insurerName ? ` · ${data.patient.insurerName}` : ""}${data.patient.insurerIk ? ` · IK ${data.patient.insurerIk}` : ""}${data.patient.insuranceNumber ? ` · Vers.-Nr. ${data.patient.insuranceNumber}` : " · Versichertennummer fehlt"}${data.patient.insuredStatus ? ` · Status ${data.patient.insuredStatus} (${INSURED_STATUS[data.patient.insuredStatus as keyof typeof INSURED_STATUS] ?? "?"})` : ""}` : "Hinweis: Patient ist nicht als GKV-versichert hinterlegt."}
          </p>
          {data.patient.insuranceType === "gkv" && kvnrProblem(data.patient.insuranceNumber) ? <p className="text-sm font-medium text-warn-soft-text">{kvnrProblem(data.patient.insuranceNumber)}</p> : null}
          {canWrite ? (
            <form action={followUpExpectedAction} className="mt-1 text-sm">
              <input type="hidden" name="patientId" value={id} />
              <input type="hidden" name="on" value={data.patient.followUpExpected ? "0" : "1"} />
              <span className="text-muted">{data.patient.followUpExpected ? "Dauerpatient:in – Folgeverordnung wird erwartet. " : ""}</span>
              <button type="submit" className="font-semibold text-primary">{data.patient.followUpExpected ? "Markierung „Dauerpatient:in“ entfernen" : "als Dauerpatient:in markieren (Folgeverordnung erwarten)"}</button>
            </form>
          ) : data.patient.followUpExpected ? <p className="text-sm text-muted">Dauerpatient:in – Folgeverordnung wird erwartet.</p> : null}
        </div>
        {canWrite && !showForm ? <LinkButton href={`/kunden/${id}/verordnungen?neu=1`}><Plus size={18} aria-hidden /> Neue Verordnung</LinkButton> : null}
      </header>

      {sp.gespeichert ? (
        <div className="mb-4 flex flex-col gap-2">
          <FormSuccess message="Verordnung gespeichert." />
          {hints.map((h) => <p key={h} className="rounded-xl bg-warn-soft px-4 py-3 text-sm font-medium text-warn-soft-text">{h}</p>)}
        </div>
      ) : null}

      {showForm ? (
        <section className="mb-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-xl font-semibold">{correcting ? "Angaben berichtigen" : editing ? "Verordnung bearbeiten" : "Neue Verordnung"}</h2>
            <Link href={`/kunden/${id}/verordnungen`} className="touch-target text-sm font-semibold text-primary">Abbrechen</Link>
          </div>
          <PrescriptionForm
            patientId={id}
            initial={initial}
            correction={correcting}
            catalog={catalog.filter((c): c is { position: string; label: string } => !!c.position)}
            ocrInfo={ocrInfo ?? undefined}
            patient={{ name: [data.patient.firstName, data.patient.lastName].filter(Boolean).join(" "), birthDate: data.patient.birthDate, insuranceNumber: data.patient.insuranceNumber, insurerName: data.patient.insurerName }}
          />
        </section>
      ) : null}

      <ExemptionsCard patientId={id} exemptions={data.patient.copaymentExemptions} canWrite={canWrite} insurerName={data.patient.insurerName} insurerIk={data.patient.insurerIk} />

      {data.prescriptions.length === 0 ? (
        <Empty title="Noch keine Verordnungen">Ärztliche Heilmittelverordnungen (Muster 13) hier erfassen – Fristen, Einheiten und Zuzahlung werden automatisch geprüft.</Empty>
      ) : (
        <div className="flex flex-col gap-4">
          {data.prescriptions.map((vo) => {
            const ev = vo.evaluation;
            const current = hasAnlage3Fields(vo.rulesVersion);
            // auch mit altem Preisstand: „abrechnungsreif“ verlangt den Beginn nach demselben Maßstab
            const startUnclear = vo.copaymentDue.startUnclear || treatmentStartUnclear(vo, vo.dates, berlinDateIso());
            const reopened = legacyReopen(vo);
            const collected = copaymentCollectedLabel(vo.copaymentCollectedCents, vo.copaymentLegacyCents);
            const endedNote = legacyEndedText(legacyCopayment(vo), vo.copaymentDue);
            // Kreuz „zuzahlungsfrei“ einer Übernahme gilt nur, solange keine Bescheinigung hinterlegt ist – sonst zählt der
            // Befreiungsstand am tatsächlichen Beginn (abgerechnete Übernahme mit unbekanntem Beginn)
            const crossExempt = vo.copaymentExempt && !current && !(vo.copaymentDue.startAtReceipt && data.patient.copaymentExemptions?.length);
            const group = DIAGNOSIS_GROUPS[vo.diagnosisGroup as DiagnosisGroup];
            return (
              <Card key={vo.id}>
                <CardTitle
                  action={
                    <span className="flex items-center gap-2">
                      <TrafficLight light={ev.light} showLabel />
                      <Badge tone={vo.status === "billing_ready" ? "info" : vo.status === "active" || vo.status === "open" ? "primary" : "neutral"}>{STATUS_LABEL[vo.status as PrescriptionStatus] ?? vo.status}</Badge>
                    </span>
                  }
                >
                  {group?.label ?? vo.diagnosisGroup} · {dateDe(vo.issuedAt)}
                </CardTitle>
                <PrescriptionSteps status={vo.status} detail={vo.status === "active" ? `${ev.unitsUsed} von ${vo.units}` : undefined} className="mb-4 max-w-xs" />
                <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div><dt className="text-muted">Einheiten</dt><dd className="font-semibold tabular-nums">{ev.unitsUsed} von {vo.units} erbracht · {ev.unitsRemaining} offen</dd></div>
                  <div><dt className="text-muted">Beginn spätestens</dt><dd className="font-semibold">{dateDe(ev.startBy)}{vo.urgent ? " (dringlich)" : ""}</dd></div>
                  <div><dt className="text-muted">Frequenz</dt><dd className="font-semibold">{vo.frequencyPerWeek ?? "–"}</dd></div>
                  <div><dt className="text-muted">ICD-10</dt><dd className="font-semibold">{vo.icd10 ?? "–"}</dd></div>
                  <div><dt className="text-muted">Arzt</dt><dd>{vo.doctorName ?? "–"}{vo.doctorLanr ? ` · LANR ${vo.doctorLanr}` : ""}{vo.doctorBsnr ? ` · BSNR ${vo.doctorBsnr}` : ""}</dd></div>
                  <div className="lg:col-span-3"><dt className="text-muted">Positionen</dt><dd>{vo.positions.map((p) => `${p.position ? `${p.position} ` : ""}${p.label} × ${p.units}`).join(", ") || "–"}</dd></div>
                  <div className="sm:col-span-2 lg:col-span-4">
                    <dt className="text-muted">Zuzahlung</dt>
                    <dd className="flex flex-wrap items-center gap-2">
                      {/* neues Regelwerk: Befreiung nur per Bescheinigung je Behandlungstag – das Kreuz auf der VO ist nur Info */}
                      {/* Betrag wie beim Quittieren berechnet (Server, Review R3-2): Preis-Snapshot bzw. Schätzung */}
                      <span className="font-semibold">
                        {crossExempt ? "befreit" : vo.copaymentDue.manual ? "nicht berechenbar (Preis fehlt)" : money(vo.copaymentDue.expectedCents)}
                      </span>
                      {!vo.copaymentDue.manual && vo.copaymentDue.estimated && (vo.copaymentDue.expectedCents ?? 0) > 0 ? <span className="text-xs text-muted">{vo.copaymentDue.beforeTreatment ? "(geschätzt – noch keine Behandlung)" : "(geschätzt)"}</span> : null}
                      {vo.copaymentExempt && current ? <Badge>„zuzahlungsfrei“ angekreuzt</Badge> : null}
                      {/* Jahreswechsel 2026/2027: Beginn noch offen → 10 € oder 15 € je Verordnung (erster Behandlungstag) */}
                      {vo.copaymentDue.flatChangeNote && vo.status !== "cancelled" ? <span className="w-full text-xs font-medium text-warn-soft-text">{vo.copaymentDue.flatChangeNote}</span> : null}
                      {legacy(vo) ? (
                        <Badge tone="neutral">
                          Altvermerk: erhalten {dateDe(vo.copaymentPaidAt!)}
                          {vo.copaymentPaidCents !== null ? ` · ${money(vo.copaymentPaidCents)}` : ""}
                          {vo.copaymentPaidMethod ? ` · ${COPAYMENT_METHODS[vo.copaymentPaidMethod as keyof typeof COPAYMENT_METHODS] ?? vo.copaymentPaidMethod}` : ""}
                        </Badge>
                      ) : null}
                      {/* quittiert (ZZ-Beleg) und Altvermerk getrennt (Paket-B-Nachzug); voller Altvermerk ohne Preis: nichts offen */}
                      {!crossExempt && vo.copaymentDue.manual ? (
                        vo.copaymentDue.openCents === 0 ? null : collected ? <Badge tone="primary">{collected} (Betrag manuell)</Badge> : <Badge tone="warn">offen – Betrag manuell eingeben</Badge>
                      ) : !crossExempt && (vo.copaymentDue.expectedCents ?? 0) > 0 ? (
                        vo.copaymentDue.openCents === 0 ? (
                          <Badge tone="primary">{collected ?? (vo.copaymentDue.distributionOpen ? "noch nicht bestätigt" : "nichts offen")}</Badge>
                        ) : collected ? (
                          <Badge tone="warn">{collected} · offen {money(vo.copaymentDue.openCents)}</Badge>
                        ) : <Badge tone="warn">offen</Badge>
                      ) : null}
                      {vo.copaymentDue.distributionOpen && !vo.copaymentDue.manual ? <span className="w-full text-xs font-medium text-warn-soft-text">{DISTRIBUTION_OPEN}</span> : null}
                      {overpaidText(vo.copaymentDue) ? <span className="w-full text-xs font-medium text-warn-soft-text">{overpaidText(vo.copaymentDue)}</span> : null}
                      {vo.exemptionHint ? <span className="w-full text-xs font-medium text-warn-soft-text">{vo.exemptionHint}</span> : null}
                      {vo.treatmentStart?.on ? <span className="w-full text-xs text-muted">Erste Behandlung im bisherigen Programm: {dateDe(vo.treatmentStart.on)}</span> : null}
                      {legacy(vo) ? <span className="text-xs text-muted">Vermerk aus der Zeit vor der Zuzahlungsquittung – {endedNote ? "" : "gilt als erhalten, "}wurde nie in der Kasse gebucht (Nacherfassung mit der Steuerberatung klären).</span> : null}
                      {endedNote ? <span className="w-full text-xs font-medium text-warn-soft-text">{endedNote}</span> : null}
                      {legacy(vo) && !endedNote && copaymentOverpaid(vo.copaymentPaidCents, vo.copaymentCents) ? <span className="text-xs font-medium text-warn-soft-text">{copaymentOverpaid(vo.copaymentPaidCents, vo.copaymentCents)}</span> : null}
                      {vo.copaymentReceipts.length ? (
                        <ul className="flex w-full flex-col gap-1 text-xs" aria-label="Zuzahlungsquittungen">
                          {vo.copaymentReceipts.map((r) => (
                            <li key={r.invoiceId} className="flex flex-wrap items-center gap-2">
                              {canSeeInvoices ? <Link href={`/rechnungen/${r.invoiceId}`} className="font-semibold text-primary">{r.number}</Link> : <span className="font-semibold">{r.number}</span>}
                              <span>{r.issuedAt ? dateDe(r.issuedAt) : ""} · {money(r.totalCents)} · {r.methods.map((m) => PAYMENT_METHOD_LABEL[m] ?? m).join(", ")}{r.external ? " · Praxiskasse" : ""}</span>
                              {r.status === "cancelled" ? <Badge tone="neutral">storniert{r.refund ? ` (${r.refund.number}${r.refund.refunded ? ", erstattet" : ", Erstattung offen"})` : ""}</Badge> : null}
                              {canCash && r.status === "paid" ? <CopaymentRefundForm invoiceId={r.invoiceId} patientId={id} external={external} /> : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {canCash && legacy(vo) ? <CopaymentLegacyReset id={vo.id} patientId={id} /> : null}
                      {/* offen laut Berechnung (Altvermerk angerechnet, Review R3-3) oder ohne Preis: Betrag frei eingeben (R3-2) */}
                      {canCash && !crossExempt && vo.status !== "cancelled" && copaymentFormVisible(vo.copaymentDue) && (!vo.copaymentDue.startUnclear || vo.copaymentDue.startAtReceipt || vo.copaymentDue.manual) ? (
                        <CopaymentReceiptForm prescriptionId={vo.id} patientId={id} openCents={vo.copaymentDue.openCents} manual={vo.copaymentDue.manual} external={external} estimated={vo.copaymentDue.beforeTreatment} askStart={vo.copaymentDue.startAtReceipt && !vo.copaymentDue.manual ? { min: vo.issuedAt, max: vo.dates[0] ?? berlinDateIso() } : undefined} />
                      ) : null}
                      {canCash && !crossExempt && vo.status !== "cancelled" && vo.copaymentDue.restIfLater ? (
                        <CopaymentRestForm prescriptionId={vo.id} patientId={id} external={external} rest={money(vo.copaymentDue.restIfLater.cents)} exemption={vo.copaymentDue.restIfLater.exemption} startedOnText={vo.copaymentDue.restIfLater.startedOn ? dateDe(vo.copaymentDue.restIfLater.startedOn) : null} askStart={{ min: vo.issuedAt, max: vo.dates[0] ?? berlinDateIso() }} />
                      ) : null}
                      {canCash && !crossExempt && vo.status !== "cancelled" && vo.copaymentDue.startAtReceipt && !vo.copaymentDue.manual && (vo.copaymentDue.startedOn || vo.copaymentDue.restIfLater || vo.copaymentCollectedCents > 0) ? (
                        <CopaymentStartForm prescriptionId={vo.id} patientId={id} startedOn={vo.copaymentDue.startedOn} min={vo.issuedAt} max={vo.dates[0] ?? berlinDateIso()} />
                      ) : null}
                    </dd>
                  </div>
                </dl>
                <div className="mt-3 flex flex-wrap gap-2 text-sm">
                  {vo.homeVisit ? <Badge tone="info">Hausbesuch</Badge> : null}
                  {vo.source === "ocr" ? <Badge tone="info">aus Foto ausgelesen, geprüft</Badge> : null}
                  {vo.imported ? <Badge tone="neutral">aus anderer Praxissoftware übernommen</Badge> : null}
                  {vo.therapyReportRequested ? <Badge tone="warn">Therapiebericht angefordert</Badge> : null}
                  {vo.signatures.missing ? (
                    <Badge tone={vo.signatureRequired ? "warn" : "neutral"}>Unterschrift fehlt ({vo.signatures.missing} von {vo.signatures.total})</Badge>
                  ) : vo.signatures.total ? <Badge tone="primary">Unterschriften vollständig</Badge> : null}
                  {vo.signatures.total ? (
                    <Link href={`/kunden/${id}/verordnungen/${vo.id}/nachweis`} className="inline-flex items-center gap-1 font-semibold text-primary"><FileSignature size={16} aria-hidden /> Leistungsnachweis</Link>
                  ) : null}
                  {vo.therapyReport ? (
                    <Link href={`/kunden/${id}/verordnungen/${vo.id}/therapiebericht`} className="inline-flex items-center gap-1 font-semibold text-primary"><FileText size={16} aria-hidden /> Therapiebericht vom {dateDe(vo.therapyReport.reportDate)}</Link>
                  ) : vo.therapyReportOrdered || vo.therapyReportRequested ? (
                    <>
                      <Badge tone="warn">Therapiebericht fehlt</Badge>
                      {canWrite ? <Link href={`/kunden/${id}/verordnungen/${vo.id}/therapiebericht`} className="font-semibold text-primary">Therapiebericht erstellen</Link> : null}
                    </>
                  ) : null}
                  {vo.scanMediaId && auth.can("medical.read") ? (
                    <a href={`/api/media/${vo.scanMediaId}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary"><FileImage size={16} aria-hidden /> Foto der Verordnung</a>
                  ) : null}
                  {vo.rulesVersion && !current && !vo.rulesVersion.startsWith("import-") ? <Badge>Regelwerk {vo.rulesVersion}</Badge> : null}
                </div>
                {vo.findings.length ? (
                  <ul className="mt-3 flex flex-col gap-1" aria-label="Prüfung der Pflichtangaben (Anlage 3)">
                    {vo.findings.map((f) => (
                      <li key={f.code} className={f.level === "warning" ? "rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-soft-text" : "rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger-soft-text"}>
                        {f.level === "start" ? "Fehler – Behandlung darf nicht beginnen: " : f.level === "billing" ? "Fehler – vor der Abrechnung korrigieren: " : "Bitte prüfen: "}
                        {f.message} <span className="text-xs opacity-80">({f.source})</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {vo.status === "expired" ? (
                  <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger-soft-text">
                    Frist überschritten{vo.expiredReason === "start_missed" ? " – Behandlungsbeginn verpasst" : vo.expiredReason === "interrupted" ? " – mehr als 12 Wochen Unterbrechung" : ""}. {vo.dates.length ? "Weitere Behandlungen sind nicht möglich; die erbrachten kannst du mit „Erbrachtes abrechnen“ abrechnen." : "Die Verordnung bleibt zur Nachvollziehbarkeit gespeichert."}
                  </p>
                ) : null}
                {vo.followUp ? (
                  <div className="mt-3 flex flex-col gap-2 rounded-lg bg-info-soft px-3 py-2 text-sm text-info-soft-text">
                    <p className="font-medium">
                      {vo.followUp.hint}
                      {vo.followUp.requestedOn ? ` · angefordert am ${dateDe(vo.followUp.requestedOn)}` : ""}
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                      {pdfAllowed ? <a href={`/api/verordnungen/${vo.id}/folgeverordnung`} target="_blank" rel="noreferrer" className="font-semibold text-primary">Vorlage „Anforderung Folgeverordnung“ (PDF)</a> : null}
                      {pdfAllowed ? <a href={`/api/verordnungen/${vo.id}/folgeverordnung?format=text`} className="font-semibold text-primary">als Text</a> : null}
                      {canWrite ? <FollowUpRequestForm prescriptionId={vo.id} patientId={id} /> : null}
                    </div>
                  </div>
                ) : null}
                {vo.treatmentStart && canWrite && treatmentStartEditable(vo) ? (
                  <details className="mt-3 text-sm">
                    <summary className="cursor-pointer font-semibold text-primary">Behandlungsbeginn ändern</summary>
                    <div className="mt-2"><TreatmentStartForm id={vo.id} patientId={id} min={vo.issuedAt} max={vo.dates[0] ?? berlinDateIso()} unclear={false} defaultValue={vo.treatmentStart.on ?? ""} /></div>
                  </details>
                ) : null}
                {askTreatmentStart(vo, { unclear: startUnclear, receipts: vo.copaymentReceipts.length }) ? (
                  <div className={`mt-3 flex flex-col gap-2 rounded-lg px-3 py-2 text-sm ${startUnclear ? "bg-warn-soft text-warn-soft-text" : "bg-info-soft text-info-soft-text"}`}>
                    <p className="font-medium">
                      {startUnclear ? TREATMENT_START_UNCLEAR : "Übernommene Verordnung: Bitte angeben, wann die erste Behandlung war – der Tag entscheidet, ob 10 € oder (ab 01.01.2027) 15 € Zuzahlung je Verordnung anfallen."}
                    </p>
                    {vo.status === "correction_needed" ? <p>Nur nötig, wenn du neu abrechnest: Mit dieser Angabe ist die Verordnung geändert, „ohne Neuabrechnung abschließen“ geht danach nicht mehr.</p> : null}
                    {canWrite ? <TreatmentStartForm id={vo.id} patientId={id} min={vo.issuedAt} max={vo.dates[0] ?? berlinDateIso()} unclear={startUnclear} defaultValue="" /> : null}
                  </div>
                ) : null}
                {vo.priceSnapshot && !vo.copaymentDue.snapshotStale ? <PriceSnapshotLine snap={vo.priceSnapshot as unknown as PriceSnapshot} /> : null}
                <GkvBillingSection vo={vo} patientId={id} canWrite={canWrite} canBilling={canCash && auth.can("medical.read")} today={berlinDateIso()} />
                {ev.messages.length ? (
                  <ul className="mt-3 flex flex-col gap-1">
                    {ev.messages.map((m) => <li key={m} className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-soft-text">{m}</li>)}
                  </ul>
                ) : null}
                {reopened ? <p className="mt-3 text-sm"><span className="text-muted">{reopened.on ? `Wiederaufgenommen am ${dateDe(reopened.on)}` : "Früher wiederaufgenommen"}:</span> {reopened.note}</p> : null}
                {vo.history.length ? (
                  <ul className="mt-3 flex flex-col gap-1 text-sm" aria-label="Vermerke">
                    {vo.history.map((h) => (
                      <li key={h.id}>
                        <span className="text-muted">{HISTORY_LABEL[h.kind]} am {dateDe(h.at)} ({h.by}){h.note ? ":" : ""}</span> {h.note}
                        {h.doctorChangedOn ? ` · ärztlich geändert am ${dateDe(h.doctorChangedOn)}` : h.typo ? " · Tippfehler in PodoHero, auf der Verordnung steht es richtig" : ""}
                        {h.values.map((v) => (
                          <span key={v.key} className="block pl-3">
                            {v.label}: {v.key === "scanMediaId" ? (
                              <>{v.old ? <a href={`/api/media/${v.old}`} target="_blank" rel="noreferrer" className="font-semibold text-primary">bisheriges Foto</a> : "bisher kein Foto"} → neues Foto</>
                            ) : <><span className="text-muted">bisher</span> {changedValueText(v.old)} <span className="text-muted">→ jetzt</span> {changedValueText(v.new)}</>}
                          </span>
                        ))}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {vo.interruptionNote ? <p className="mt-3 text-sm"><span className="text-muted">Abbruch-/Unterbrechungsvermerk:</span> {vo.interruptionNote}</p> : null}
                {vo.dates.length ? <p className="mt-3 text-xs text-muted">Behandlungstage: {vo.dates.map((d) => dateDe(d)).join(", ")}</p> : null}
                {canWrite ? (
                  <div className="mt-4 flex flex-wrap items-start gap-3 border-t border-border pt-4">
                    <StatusControls id={vo.id} patientId={id} status={vo.status as PrescriptionStatus} unitsUsed={ev.unitsUsed} units={vo.units} openCorrection={vo.corrections.some((c) => !c.resolvedAt)} />
                    {(vo.status === "open" && vo.dates.length === 0) || vo.status === "correction_needed" ? <LinkButton href={`/kunden/${id}/verordnungen?bearbeiten=${vo.id}`} variant="ghost" className="text-sm">Bearbeiten</LinkButton> : prescriptionCorrectable(vo, vo.dates.length) ? <LinkButton href={`/kunden/${id}/verordnungen?bearbeiten=${vo.id}`} variant="ghost" className="text-sm">Angaben berichtigen …</LinkButton> : null}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
      <p className="mt-6 text-xs text-muted">Fristen und Pflichtangaben werden nach dem hinterlegten Regelwerk geprüft (Version {RULES_VERSION}). Einheiten werden über die Behandlungsdoku gezählt (Feld „Verordnung“).</p>
    </div>
  );
}

/** Altvermerk „Zuzahlung erhalten“ (vor Paket B, ohne Beleg in PodoHero) – Anzeige; der Betrag gilt als erhalten */
function legacy(vo: { copaymentPaidAt: Date | null }) {
  return !!vo.copaymentPaidAt;
}

/** Preis-Snapshot (bei Abrechnungsreife): Heilmittelkosten, Zuzahlung, Tabellenstand */
function PriceSnapshotLine({ snap }: { snap: PriceSnapshot }) {
  const versions = [...new Set(snap.lines.map((l) => l.tableVersion).filter(Boolean))].join(", ");
  return (
    <p className="mt-3 text-sm">
      <span className="text-muted">Preis-Snapshot vom {dateDe(snap.computedOn)}:</span> Heilmittelkosten {money(snap.remedyCents)} · Zuzahlung {money(snap.copaymentCents)}
      {snap.flatFeeCents ? ` (davon ${money(snap.flatFeeCents)} je Verordnung)` : ""}
      {versions ? <span className="text-xs text-muted"> · Preisstand {versions}</span> : null}
      {!snap.complete ? <span className="ml-1 font-medium text-warn-soft-text">– unvollständig: {snap.notes.join(" ")}</span> : null}
      {snap.complete && snap.notes.length ? <span className="mt-1 block text-xs font-medium text-warn-soft-text">Bitte prüfen: {snap.notes.join(" ")}</span> : null}
    </p>
  );
}
