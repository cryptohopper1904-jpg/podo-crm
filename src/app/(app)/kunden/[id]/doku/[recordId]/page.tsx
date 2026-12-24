import Link from "next/link";
import { CalendarPlus, Printer } from "lucide-react";
import { FootRecordView } from "@/components/foot3d";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { withOrg } from "@/db";
import { appointments, media, patients, recordAddenda, treatmentRecords, users } from "@/db/schema";
import { Badge, Button, Card, Field, FormSuccess, Input, LinkButton, Textarea, BackLink } from "@/components/ui";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth/session";
import { feature } from "@/lib/features";
import { berlinDateIso, dateDe, dateTimeDe, fullName, money, timeDe, weekdayLong } from "@/lib/format";
import { followUpReason } from "@/lib/follow-up-date";
import { followUpProposal } from "@/server/follow-up-proposal";
import { BRACE_ACTION_LABEL, MEDIA_PURPOSE_LABEL } from "@/lib/labels";
import { INVOICE_KIND_LABEL, INVOICE_STATUS_LABEL, INVOICE_STATUS_TONE, RECEIPT_COLLECTIVE_HINT } from "@/lib/invoice-labels";
import { backdatedLabel } from "@/lib/treatment-date";
import { billingFromSource } from "@/server/appointment-billing";
import { staleReceiptsFor } from "@/server/stale-receipts";
import { copaymentOverpaidHint } from "@/server/copayments";
import { linkablePrescriptions, recordLink } from "@/server/record-prescription";
import { addAddendumAction } from "../actions";
import { ActionForm } from "@/components/action-form";
import { LinkPrescription } from "./link-prescription";

export const metadata = { title: "Behandlungseintrag" };

export default async function RecordPage(props: PageProps<"/kunden/[id]/doku/[recordId]">) {
  const { id, recordId } = await props.params;
  const sp = await props.searchParams;
  const auth = await requireAuth("medical.read");
  const org = auth.organization.id;
  const data = await withOrg(org, async (tx) => {
    const [r] = await tx
      .select({ r: treatmentRecords, author: users.name })
      .from(treatmentRecords)
      .innerJoin(users, eq(users.id, treatmentRecords.authorId))
      .where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.id, recordId), eq(treatmentRecords.patientId, id)));
    if (!r) return null;
    const [p] = await tx.select().from(patients).where(eq(patients.id, id));
    const add = await tx.select({ a: recordAddenda, author: users.name }).from(recordAddenda).innerJoin(users, eq(users.id, recordAddenda.authorId)).where(and(eq(recordAddenda.organizationId, org), eq(recordAddenda.recordId, recordId))).orderBy(asc(recordAddenda.createdAt));
    const photos = await tx.select().from(media).where(and(eq(media.organizationId, org), eq(media.recordId, recordId)));
    // direkt nach dem Speichern: Termin, der nicht verknüpft wurde (nur aus dieser Akte), und überzahlte Zuzahlung
    const [unlinked] = sp.gespeichert && typeof sp.ohneTermin === "string" && /^[0-9a-f-]{36}$/.test(sp.ohneTermin) && sp.ohneTermin !== r.r.appointmentId
      ? await tx.select({ startsAt: appointments.startsAt }).from(appointments).where(and(eq(appointments.organizationId, org), eq(appointments.id, sp.ohneTermin), eq(appointments.patientId, id)))
      : [];
    const overpaid = sp.gespeichert && r.r.prescriptionId && feature(auth.organization, "copayment") ? await copaymentOverpaidHint(tx, org, r.r.prescriptionId) : null;
    // gültiger Beleg zum Termin mit anderem Leistungsdatum als dem dokumentierten Behandlungstag
    const stale = auth.can("invoices.read") ? await staleReceiptsFor(tx, org, recordId) : [];
    // nachträgliche Zuordnung zu einer Verordnung: vorhandene anzeigen, sonst anbieten
    const link = r.r.prescriptionId ? null : await recordLink(tx, org, recordId);
    const linkable = !r.r.prescriptionId && !link && feature(auth.organization, "verordnungen") && auth.can("medical.write") ? await linkablePrescriptions(tx, org, id, berlinDateIso(r.r.treatedAt)) : [];
    return { ...r, p, add, photos, unlinked, overpaid, stale, link, linkable };
  });
  if (!data) notFound();
  await audit({ organizationId: org, userId: auth.user.id, action: "record.read", entity: "treatment_record", entityId: recordId });
  const r = data.r;
  const st = r.structured as { braceAction?: string; braceChange?: string | null };
  const rows: [string, string | null][] = [
    ["Nagelspange", st.braceAction && st.braceAction !== "none" ? `${BRACE_ACTION_LABEL[st.braceAction] ?? st.braceAction}${st.braceChange ? ` – Wechsel: ${st.braceChange}` : ""}` : null],
    ["Durchgeführte Behandlung", r.servicesText],
    ["Verordnung", r.prescriptionId && feature(auth.organization, "verordnungen") ? "Einheit auf GKV-Verordnung gebucht" : data.link ? `Nachträglich zugeordnet: Verordnung vom ${dateDe(data.link.issuedAt)} – am ${dateDe(data.link.createdAt)} durch ${data.link.by ?? "–"}. Grund: ${data.link.note}${data.link.frequencyDeviation?.note ? ` · Frequenzabweichung: ${data.link.frequencyDeviation.note}` : ""}` : null],
    ["Befund", r.findings],
    ["Reaktion / Besonderheiten", r.reaction],
    ["Material", r.material],
    ["Sterilgut-Charge", r.sterileBatchCode],
    ["Empfehlung", r.recommendation],
    ["Begründung fehlendes Pflichtfoto", r.missingPhotoReason],
  ];
  const needsCountersign = r.countersignRequired && !data.add.some((a) => a.a.kind === "countersign");
  const billing = auth.can("invoices.write") ? await billingFromSource(auth, { recordId }) : null;
  // offene Anzahlung zur Behandlung (bezahlt, noch nicht angerechnet): keine Quittung, bei der Rechnung anrechnen (wie Terminseite)
  const openDeposit = billing?.patient ? (billing.documents.find((d) => d.kind === "deposit" && d.status === "paid" && !d.collectiveInvoiceId) ?? null) : null;
  // Direkt nach dem Speichern: Vorschlag „Nächsten Termin vergeben“ (Datum aus Akte/Verordnung, sonst 6 Wochen)
  const followUp = sp.gespeichert && auth.can("appointments.write") ? await followUpProposal(auth, id, recordId) : null;
  const today = berlinDateIso();
  const followUpDate = followUp?.suggestion.date ?? today;
  const followUpWhy = followUp ? followUpReason(followUp.suggestion, followUp.frequency, today) : "";
  return (
    <div className="mx-auto max-w-4xl">
      <BackLink href={`/kunden/${id}`} label={`Akte ${fullName(data.p)}`} />
      <h1 className="font-display text-3xl font-semibold wrap-break-word">Behandlung vom {dateTimeDe(r.treatedAt)}</h1>
      <p className="mt-1 flex flex-wrap gap-2 text-sm text-muted">
        dokumentiert von {data.author}
        {backdatedLabel(r.structured) ? <Badge tone="warn">{backdatedLabel(r.structured)}</Badge> : null}
        {r.aiAssisted ? <Badge tone="info">KI-unterstützt, geprüft</Badge> : null}
        {needsCountersign ? <Badge tone="warn">Gegenzeichnung offen</Badge> : null}
        <Badge>unveränderbar · {r.hash.slice(0, 10)}…</Badge>
      </p>
      {sp.gespeichert ? <div className="mt-4"><FormSuccess message="Gespeichert. Der Eintrag ist jetzt unveränderbar, Ergänzungen gehen als Nachtrag." /></div> : null}
      {data.unlinked ? <p role="status" className="mt-3 rounded-xl bg-warn-soft p-3 text-sm font-medium text-warn-soft-text">Die Doku wurde nicht mit dem Termin vom {dateDe(data.unlinked.startsAt)} verknüpft – der Status des Termins bleibt unverändert.</p> : null}
      {data.stale.map((s) => (
        <p key={s.id} role="status" className="mt-3 rounded-xl bg-warn-soft p-3 text-sm font-medium text-warn-soft-text">
          {INVOICE_KIND_LABEL[s.kind] ?? "Beleg"} <Link href={`/rechnungen/${s.id}`} className="underline">{s.number}</Link> zu diesem Termin nennt als Leistungsdatum {dateDe(s.serviceDate)}{s.serviceDateTo ? ` bis ${dateDe(s.serviceDateTo)}` : ""}, behandelt wurde laut Doku am {dateDe(r.treatedAt)}. Bitte prüfen – stimmt die Doku, den Beleg stornieren und neu ausstellen.
        </p>
      ))}
      {data.overpaid ? <p role="status" className="mt-3 rounded-xl bg-warn-soft p-3 text-sm font-medium text-warn-soft-text">Zuzahlung: {data.overpaid} <Link href={`/kunden/${id}/verordnungen`} className="underline">Zu den Verordnungen</Link></p> : null}
      {followUp ? (
        <Card className="mt-6 border-primary/40" aria-labelledby="folgetermin">
          <h2 id="folgetermin" className="mb-1 font-display text-lg font-semibold">Nächsten Termin vergeben</h2>
          {followUp.next ? (
            <>
              <p className="text-[15px]">
                Der nächste Termin steht schon:{" "}
                <Link href={`/kalender/termin/${followUp.next.id}`} className="font-semibold text-primary hover:underline">
                  {weekdayLong(followUp.next.startsAt)}, {timeDe(followUp.next.startsAt)} Uhr
                </Link>
                .
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <LinkButton variant="secondary" href={`/kunden/${id}/terminzettel`}><Printer size={18} aria-hidden /> Terminzettel drucken</LinkButton>
                <LinkButton variant="ghost" href={`/kalender/neu?patient=${id}&datum=${followUpDate}`}>Weiteren Termin vergeben</LinkButton>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-muted">Vorschlag: {followUpWhy}. Du kannst das Datum ändern.</p>
              {/* GET-Formular auf die vorhandene Terminanlage: Patient:in, Leistungen, Uhrzeit und Behandler:in sind vorbelegt */}
              <form action="/kalender/neu" method="get" className="mt-3 flex flex-wrap items-end gap-3">
                <input type="hidden" name="patient" value={id} />
                {followUp.serviceIds.map((s) => <input key={s} type="hidden" name="leistung" value={s} />)}
                {followUp.time ? <input type="hidden" name="zeit" value={followUp.time} /> : null}
                {followUp.therapistId ? <input type="hidden" name="behandler" value={followUp.therapistId} /> : null}
                <div className="grid w-full grid-cols-1 sm:w-56">
                  <Field label="Datum"><Input type="date" name="datum" defaultValue={followUpDate} min={today} required /></Field>
                </div>
                <Button type="submit" className="w-full sm:w-auto"><CalendarPlus size={18} aria-hidden /> Termin vergeben</Button>
              </form>
              <p className="mt-2 text-[13px] leading-5 text-muted">Im nächsten Schritt siehst du freie Zeiten und kannst Uhrzeit, Leistung und Behandler:in anpassen. Erst dort wird der Termin eingetragen.</p>
            </>
          )}
        </Card>
      ) : null}
      <Card className="mt-6">
        <dl className="grid gap-4 sm:grid-cols-2">
          {rows.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className={k === "Befund" || k === "Durchgeführte Behandlung" ? "sm:col-span-2" : ""}>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{k}</dt>
              <dd className="mt-1 whitespace-pre-wrap">{v}</dd>
            </div>
          ))}
          {r.footPoints.length ? (
            <div className="sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Befund am Fuß</dt>
              <dd className="mt-1">
                <FootRecordView points={r.footPoints} />
              </dd>
            </div>
          ) : null}
        </dl>
      </Card>
      {data.linkable.length ? <LinkPrescription recordId={recordId} patientId={id} options={data.linkable} /> : null}
      {data.photos.length ? (
        <Card className="mt-6">
          <h2 className="mb-3 font-display text-lg font-semibold">Fotos</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {data.photos.map((m) => (
              <figure key={m.id} className="overflow-hidden rounded-xl bg-surface-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/media/${m.id}`} alt={MEDIA_PURPOSE_LABEL[m.purpose] ?? "Foto"} className="aspect-square w-full object-cover" />
                <figcaption className="px-2 py-1 text-xs">{MEDIA_PURPOSE_LABEL[m.purpose] ?? m.purpose} · {m.footSide === "left" ? "li" : "re"} D{m.toe} · {m.view}</figcaption>
              </figure>
            ))}
          </div>
        </Card>
      ) : null}
      {billing?.patient ? (
        <Card className="mt-6">
          <h2 className="mb-3 font-display text-lg font-semibold">Abrechnung</h2>
          {billing.prescription ? (
            <p className="mb-3 rounded-xl bg-info-soft p-3 text-sm text-info-soft-text">Behandlung auf Verordnung – Abrechnung über die Krankenkasse. Eine Rechnung an die Patient:in nur für Zusatzleistungen.</p>
          ) : null}
          {billing.documents.length ? (
            <ul className="mb-3 flex flex-col gap-1 text-sm">
              {billing.documents.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-2">
                  <Link href={`/rechnungen/${d.id}`} className="font-semibold text-primary hover:underline">{INVOICE_KIND_LABEL[d.kind]} {d.number}</Link>
                  <span className="text-muted">vom {dateDe(d.issuedAt)} · {money(d.totalCents)}</span>
                  <Badge tone={INVOICE_STATUS_TONE[d.status]}>{INVOICE_STATUS_LABEL[d.status]}</Badge>
                </li>
              ))}
            </ul>
          ) : null}
          {billing.billedBy.length ? (
            <p className="text-sm text-muted">Die Behandlung ist bereits abgerechnet.</p>
          ) : openDeposit ? (
            <div className="flex flex-wrap gap-2">
              <p className="w-full text-sm text-muted">
                Bezahlt mit Anzahlung {openDeposit.number} – wird auf die Rechnung bzw. Sammelrechnung angerechnet (keine zweite Quittung).
              </p>
              <LinkButton href={`/rechnungen/neu?behandlung=${recordId}`}>Rechnung erstellen (Anzahlung anrechnen)</LinkButton>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <LinkButton href={`/rechnungen/neu?behandlung=${recordId}`}>Rechnung erstellen</LinkButton>
              <LinkButton href={`/rechnungen/neu?behandlung=${recordId}&art=quittung`} variant="secondary">Quittung</LinkButton>
              <p className="w-full text-[13px] leading-5 text-muted">{RECEIPT_COLLECTIVE_HINT}</p>
            </div>
          )}
        </Card>
      ) : null}
      <Card className="mt-6">
        <h2 className="mb-3 font-display text-lg font-semibold">Nachträge</h2>
        {data.add.length === 0 ? <p className="text-sm text-muted">Keine Nachträge.</p> : (
          <ol className="mb-4 flex flex-col gap-3">
            {data.add.map(({ a, author }) => (
              <li key={a.id} className="rounded-xl bg-surface-2 p-3 text-sm">
                <p className="text-[13px] leading-5 text-muted">{dateTimeDe(a.createdAt)} · {author} · {a.kind === "countersign" ? "Gegenzeichnung" : "Nachtrag"}</p>
                <p className="mt-1 whitespace-pre-wrap">{a.text}</p>
              </li>
            ))}
          </ol>
        )}
        {auth.can("medical.write") ? (
          <ActionForm
            action={addAddendumAction}
            submit="Nachtrag speichern"
            variant="secondary"
            className="flex flex-col gap-3"
            extra={needsCountersign && (auth.role === "owner" || auth.role === "therapist") && r.authorId !== auth.user.id ? <Button type="submit" name="kind" value="countersign">Gegenzeichnen</Button> : null}
          >
            <input type="hidden" name="recordId" value={recordId} />
            <input type="hidden" name="patientId" value={id} />
            <label className="sr-only" htmlFor="addendum">Nachtrag</label>
            {/* key am Feld statt am Formular: nach dem Speichern leer, die Erfolgsmeldung bleibt stehen */}
            <Textarea key={data.add.length} id="addendum" name="text" required minLength={3} placeholder="Ergänzung oder Korrektur (der ursprüngliche Eintrag bleibt sichtbar)" />
          </ActionForm>
        ) : null}
      </Card>
    </div>
  );
}
