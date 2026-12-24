import Link from "next/link";
import { ChevronRight, FileInput, Plus, Receipt } from "lucide-react";
import { Badge, Empty, LinkButton, PageHeader, SegmentedControl, Stat, Table } from "@/components/ui";
import { PRESCRIPTION_STEPS, PrescriptionSteps, prescriptionStep } from "@/components/prescription-steps";
import { TrafficLight } from "@/components/traffic-light";
import { requireAuth } from "@/lib/auth/session";
import { dateDe, fullName } from "@/lib/format";
import { RULES_VERSION, STATUS_LABEL, type PrescriptionStatus } from "@/lib/rules/prescription";
import { listRunningPrescriptions } from "@/server/prescriptions";

export const metadata = { title: "Verordnungen" };

const FILTERS = [
  { key: "", label: "Alle laufenden" },
  { key: "frist", label: "Frist kritisch" },
  { key: "rest", label: "Letzte Einheiten" },
  { key: "abrechnung", label: "Abrechnungsreif" },
  { key: "abgelaufen", label: "Frist überschritten" },
] as const;

/** Die Schritte einer Verordnung mit dem Ort, an dem sie passieren */
function StepList({ className = "" }: { className?: string }) {
  return (
    <ol className={`grid grid-cols-1 gap-x-2 gap-y-3 sm:grid-cols-2 lg:grid-cols-5 ${className}`}>
      {PRESCRIPTION_STEPS.map((st, i) => (
        <li key={st.key} className="flex min-w-0 gap-2.5">
          <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-sm font-bold text-primary-soft-text tabular-nums">{i + 1}</span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1 font-semibold">
              <span className="sr-only">Schritt {i + 1}: </span>
              {st.label}
              {i < PRESCRIPTION_STEPS.length - 1 ? <ChevronRight size={16} aria-hidden className="ml-auto hidden shrink-0 text-border-strong lg:block" /> : null}
            </span>
            <span className="block text-[13px] leading-5 text-muted">{st.where}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export default async function PrescriptionsOverviewPage(props: PageProps<"/verordnungen">) {
  const auth = await requireAuth("patients.read");
  const sp = await props.searchParams;
  const filter = typeof sp.filter === "string" ? sp.filter : "";
  const medical = auth.can("medical.read");
  // „Frist überschritten“ (automatisch gekennzeichnet, nicht gelöscht) nur im eigenen Filter
  const all = await listRunningPrescriptions(auth, filter === "abgelaufen" ? ["expired"] : undefined);
  const critical = all.filter((r) => r.evaluation.startState === "missed" || r.evaluation.startState === "soon");
  const lastUnits = all.filter((r) => (r.vo.status === "active" || r.vo.status === "open") && r.evaluation.unitsRemaining <= 1);
  const ready = all.filter((r) => r.vo.status === "billing_ready");
  const rows = filter === "abgelaufen" ? all : filter === "frist" ? critical : filter === "rest" ? lastUnits : filter === "abrechnung" ? ready : all;
  const order = { red: 0, yellow: 1, blue: 2, green: 3, gray: 4 } as const;
  rows.sort((a, b) => order[a.evaluation.light] - order[b.evaluation.light] || a.evaluation.startBy.localeCompare(b.evaluation.startBy));

  type Row = (typeof rows)[number];
  const nameLink = (p: Row["p"], cls = "") => <Link href={medical ? `/kunden/${p.id}/verordnungen` : `/kunden/${p.id}`} className={`font-semibold hover:text-primary ${cls}`}>{fullName(p)}</Link>;
  const stand = (vo: Row["vo"], ev: Row["evaluation"]) => (
    <>
      {prescriptionStep(vo.status) ? (
        <PrescriptionSteps status={vo.status} detail={vo.status === "active" ? `${ev.unitsUsed} von ${vo.units}` : undefined} />
      ) : (
        <Badge tone="neutral">{STATUS_LABEL[vo.status as PrescriptionStatus] ?? vo.status}</Badge>
      )}
      {vo.status === "billing_ready" && auth.can("invoices.write") && medical ? (
        <Link href="/verordnungen/abrechnung" className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-primary">Zur Abrechnung</Link>
      ) : null}
    </>
  );
  const hinweis = (ev: Row["evaluation"], findings: Row["findings"]) => {
    const text = medical ? ev.messages[0] : ev.startState === "missed" || ev.startState === "soon" ? "Beginn-Frist beachten" : undefined;
    const missing = findings.some((f) => f.level !== "warning");
    return text || missing ? (
      <>
        {text}
        {missing ? <div className="font-medium text-danger">Pflichtangaben fehlen (Anlage 3)</div> : null}
      </>
    ) : null;
  };

  return (
    <div className="max-w-7xl">
      <PageHeader
        title="Verordnungen"
        subtitle="GKV-Heilmittelverordnungen Podologie"
        actions={
          <>
            {auth.can("medical.write") ? <LinkButton href="/verordnungen/import" variant="secondary"><FileInput size={18} aria-hidden /> eVerordnung importieren</LinkButton> : null}
            {auth.can("invoices.write") && auth.can("medical.read") ? <LinkButton href="/verordnungen/abrechnung" variant="secondary"><Receipt size={18} aria-hidden /> Abrechnung ({ready.length})</LinkButton> : null}
            {auth.can("medical.write") ? <LinkButton href="/verordnungen/neu"><Plus size={18} aria-hidden /> Verordnung erfassen</LinkButton> : null}
          </>
        }
      />
      {/* Der ganze Weg auf einen Blick: wo welcher Schritt passiert (UX V-02) */}
      {/* am Handy eingeklappt, damit die Liste oben bleibt; ab 768 px offen */}
      <details className="mb-6 rounded-[var(--radius-card)] border border-border bg-surface px-4 md:hidden">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-muted">So läuft eine Verordnung</summary>
        <StepList className="pb-4" />
      </details>
      <section aria-labelledby="vo-weg" className="mb-6 rounded-[var(--radius-card)] border border-border bg-surface p-5 max-md:hidden">
        <h2 id="vo-weg" className="mb-3 text-sm font-semibold text-muted">So läuft eine Verordnung</h2>
        <StepList />
      </section>
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <Stat label="Behandlung muss bald beginnen" value={critical.length} sub="Frist verpasst oder in höchstens 5 Tagen" tone={critical.length ? "accent" : "neutral"} href="/verordnungen?filter=frist" />
        <Stat label="Letzte Behandlung" value={lastUnits.length} sub="Folgeverordnung anfragen" tone={lastUnits.length ? "warn" : "neutral"} href="/verordnungen?filter=rest" />
        <Stat label="Abrechnungsreif" value={ready.length} sub="bereit für den nächsten Abrechnungslauf" tone={ready.length ? "info" : "neutral"} href="/verordnungen?filter=abrechnung" />
      </div>
      <SegmentedControl
        label="Filter"
        className="mb-4"
        items={FILTERS.map((f) => ({ href: f.key ? `/verordnungen?filter=${f.key}` : "/verordnungen", label: f.label, active: filter === f.key }))}
      />
      {rows.length === 0 ? (
        <Empty
          title="Keine Verordnungen in dieser Ansicht"
          action={
            <>
              {auth.can("medical.write") ? <LinkButton href="/verordnungen/neu"><Plus size={18} aria-hidden /> Verordnung erfassen</LinkButton> : null}
              {filter ? <LinkButton href="/verordnungen" variant="secondary">Alle laufenden anzeigen</LinkButton> : null}
            </>
          }
        >
          Verordnungen gehören zu einer Patient:in – such sie aus, das Formular öffnet sich in ihrer Akte.
        </Empty>
      ) : (
        <>
          {/* Handy und Tablet: Karten – Ampel, Frist und Hinweis ohne seitliches Wischen; Tabelle ab 1280 px */}
          <ul aria-label="Verordnungen" data-vo-liste className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:hidden">
            {rows.map(({ vo, p, evaluation: ev, findings }) => (
              <li key={vo.id} className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface p-4">
                <TrafficLight light={ev.light} showLabel />
                <div className="min-w-0 wrap-break-word">
                  {nameLink(p, "inline-flex min-h-11 items-center text-lg")}
                  <p className="text-sm text-muted">#{p.number}{p.insurerName ? ` · ${p.insurerName}` : ""}</p>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                  <div><dt className="text-muted">Beginn bis</dt><dd className="font-semibold tabular-nums">{ev.startState === "started" ? "begonnen" : <>{dateDe(ev.startBy)}<span className="block font-normal">{startIn(ev.daysToStartDeadline)}</span></>}</dd></div>
                  <div><dt className="text-muted">Einheiten</dt><dd className="font-semibold tabular-nums">{ev.unitsUsed} von {vo.units}<span className="block font-normal">{ev.unitsRemaining} offen</span></dd></div>
                  <div className="col-span-2"><dt className="text-muted">Verordnung</dt><dd>{vo.diagnosisGroup || "GKV-VO"} vom {dateDe(vo.issuedAt)}</dd></div>
                </dl>
                {stand(vo, ev)}
                {hinweis(ev, findings) ? <div className="border-t border-border pt-2 text-sm">{hinweis(ev, findings)}</div> : null}
              </li>
            ))}
          </ul>
          <div className="max-xl:hidden">
        <Table label="Verordnungen" minWidth={760}>
          <thead>
            <tr><th scope="col">Ampel</th><th scope="col">Patient:in</th><th scope="col">Verordnung</th><th scope="col">Beginn bis</th><th scope="col">Einheiten</th><th scope="col">Stand</th><th scope="col">Hinweis</th></tr>
          </thead>
          <tbody>
            {rows.map(({ vo, p, evaluation: ev, findings }) => (
              <tr key={vo.id}>
                <td><TrafficLight light={ev.light} showLabel /></td>
                <td>{nameLink(p)}<div className="text-xs text-muted">#{p.number}{p.insurerName ? ` · ${p.insurerName}` : ""}</div></td>
                <td>{vo.diagnosisGroup || "GKV-VO"}<div className="text-xs text-muted">{dateDe(vo.issuedAt)}</div></td>
                <td className="tabular-nums">{ev.startState === "started" ? <span className="text-muted">begonnen</span> : <>{dateDe(ev.startBy)}<div className="text-xs text-muted">{startIn(ev.daysToStartDeadline)}</div></>}</td>
                <td className="tabular-nums">{ev.unitsUsed}/{vo.units}<div className="text-xs text-muted">{ev.unitsRemaining} offen</div></td>
                <td>
                  {stand(vo, ev)}
                </td>
                <td className="max-w-72 text-sm text-muted">
                  {hinweis(ev, findings) ?? "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
          </div>
        </>
      )}
      <p className="mt-6 text-xs text-muted">Fristen und Pflichtangaben werden nach dem hinterlegten Regelwerk geprüft (Version {RULES_VERSION}).</p>
    </div>
  );
}

/** Zeit bis zum spätesten Behandlungsbeginn in Worten */
function startIn(days: number) {
  const n = Math.abs(days);
  return days === 0 ? "heute" : days > 0 ? `noch ${n} ${n === 1 ? "Tag" : "Tage"}` : `${n} ${n === 1 ? "Tag" : "Tage"} drüber`;
}
