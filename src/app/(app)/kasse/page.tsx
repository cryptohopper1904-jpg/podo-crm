import Link from "next/link";
import { FileDown, FileText } from "lucide-react";
import { Badge, Button, Card, CardTitle, Empty, Field, Input, LinkButton, Notice, PageHeader, SectionTitle, Stat, Table } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { berlinDateIso, dateDe, dateTimeDe, money, timeDe } from "@/lib/format";
import { addDaysIso } from "@/lib/invoice-math";
import { PAYMENT_METHOD_LABEL } from "@/lib/invoice-labels";
import { MOVEMENT_LABEL } from "@/lib/kasse/labels";
import { exportRangeInput, externalRegisterEntries, kasseOverview, NO_TSE_NOTE } from "@/server/kasse";
import { fiscalLiveBlockedReason } from "@/integrations/tse";
import { CloseDayForm, ExternalRegisterForm, MovementForm } from "./kasse-forms";

export const metadata = { title: "Kasse" };

const METHODS = [
  ["cash", "Bar"],
  ["card", "Karte"],
  ["transfer", "Überweisung"],
  ["voucher", "Gutschein"],
] as const;

const VERMERK_METHODS = [
  ["cash", "Bar"],
  ["card", "Karte"],
  ["voucher", "Gutschein"],
] as const;

export default async function KassePage(props: PageProps<"/kasse">) {
  const auth = await requireAuth("cash.read");
  const data = await kasseOverview(auth);
  const ext = data.externalRegister;
  const { open, calc } = data;
  const canWrite = auth.can("cash.write");
  const by = calc.totals.byMethod;
  const other = by.payment_link ?? 0;
  const expectedWithoutOpening = calc.cashPaymentsCents + calc.movementsCents;
  return (
    <div className="max-w-7xl">
      <PageHeader
        title="Kasse"
        subtitle={
          data.lastClosing
            ? `Letzter Abschluss: Z-Bon Nr. ${data.lastClosing.number} vom ${dateDe(data.lastClosing.businessDate)}`
            : "Noch kein Tagesabschluss"
        }
        actions={
          <>
            {/* Hauptaktion der Seite: springt zum geführten Abschluss weiter unten */}
            {canWrite && !ext && !data.closedToday ? <LinkButton href="#abschluss">Tagesabschluss</LinkButton> : null}
            {auth.can("cash.export") && !ext ? (
              <LinkButton href="/kasse/export" variant="secondary">
                <FileDown size={18} aria-hidden /> DSFinV-K-Export
              </LinkButton>
            ) : null}
          </>
        }
      />

      {ext ? (
        <Notice tone="info" className="mb-6">
          <strong>Eigene Praxiskasse aktiv{data.externalRegisterInfo ? ` (${data.externalRegisterInfo})` : ""}.</strong> Bar-, Karten- und
          Gutscheinzahlungen werden in PodoHero nur an der Rechnung vermerkt – ohne TSE-Signatur, ohne Kassenbeleg und ohne
          Tagesabschluss. Erfasse jede Zahlung <strong>zuerst in der Praxiskasse</strong> und vermerke sie danach in PodoHero
          (mit der Bon-Nr. der Praxiskasse). Beleg, TSE, Kassenbuch und Tagesabschluss kommen aus deiner Praxiskasse.
        </Notice>
      ) : null}

      {fiscalLiveBlockedReason() && !ext ? (
        <Notice tone="accent" role="alert" className="mb-6">
          <strong>Echtbetrieb der TSE gesperrt.</strong> {fiscalLiveBlockedReason()}
        </Notice>
      ) : null}
      {data.tseMode === "none" && !ext ? (
        <Notice tone="warn" role="note" className="mb-6">
          {/* Wortlaut rechtlich abgestimmt – nicht ändern, nicht einklappen */}
          <strong>Keine TSE angebunden.</strong> Abschlüsse werden als „{NO_TSE_NOTE}“ gekennzeichnet. Wer Bargeld mit einem
          elektronischen Aufzeichnungssystem erfasst, braucht eine zertifizierte TSE und muss die Kasse beim Finanzamt melden – bitte mit der
          Steuerberatung abstimmen (siehe Hilfe „Kasse“).
        </Notice>
      ) : null}

      {ext ? (
        <ExternalRegisterSection auth={auth} searchParams={await props.searchParams} active />
      ) : (
        <>
      <SectionTitle className="mt-0">Offene Einnahmen (noch nicht abgeschlossen)</SectionTitle>
      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {METHODS.map(([m, label]) => (
          <Stat key={m} label={label} value={money(by[m] ?? 0)} tone={m === "cash" ? "primary" : "neutral"} sub={m === "transfer" ? "nicht kassenrelevant" : undefined} />
        ))}
      </div>
      {other ? <p className="mb-6 text-sm text-muted">Zusätzlich per Zahlungslink: {money(other)} (nicht kassenrelevant).</p> : null}

      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Kassenbestand (Bargeld)</CardTitle>
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 text-[15px] tabular-nums [&_dd]:whitespace-nowrap">
            <dt>Anfangsbestand</dt>
            <dd className="text-right" title={data.needsOpening ? "wird beim ersten Abschluss erfasst" : undefined}>{data.needsOpening ? "noch offen" : money(data.openingCents)}</dd>
            <dt>+ Bareinnahmen</dt>
            <dd className="text-right">{money(calc.cashPaymentsCents)}</dd>
            <dt><span className="whitespace-nowrap">± Einlagen</span>/<wbr />Entnahmen</dt>
            <dd className="text-right">{money(calc.movementsCents)}</dd>
            <dt className="font-semibold">= Soll-Bestand</dt>
            <dd className="text-right font-semibold">{money(data.openingCents + expectedWithoutOpening)}</dd>
          </dl>
          {calc.totals.byVat.length ? (
            <div className="mt-4 text-sm text-muted">
              Umsätze an der Kasse je Steuersatz:{" "}
              {calc.totals.byVat.map((v) => `${v.rate} %: ${money(v.grossCents)} (USt ${money(v.vatCents)})`).join(" · ")}
            </div>
          ) : null}
        </Card>
        <Card>
          <CardTitle>Einlagen / Entnahmen</CardTitle>
          {open.movements.length ? (
            <ul className="mb-4 divide-y divide-border text-[15px]">
              {open.movements.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 py-2">
                  <span>
                    <span className="font-medium">{MOVEMENT_LABEL[m.kind]}</span> <span className="text-muted">· {m.reason} · {timeDe(m.occurredAt)}</span>
                  </span>
                  <span className="tabular-nums">{money(m.amountCents)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-4 text-sm text-muted">Noch keine Einlagen/Entnahmen seit dem letzten Abschluss.</p>
          )}
          {canWrite ? <MovementForm /> : null}
        </Card>
      </div>

      <SectionTitle>Zahlungen seit dem letzten Abschluss</SectionTitle>
      {open.payments.length ? (
        <div className="mb-6">
          {/* Handy: Liste (Zeit · Betrag, darunter Beleg · Zahlart) statt einer abgeschnittenen Tabelle */}
          <ul aria-label="Zahlungen seit dem letzten Abschluss" className="overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface sm:hidden">
            {open.payments.map((p) => (
              <li key={p.id} className="border-t border-border px-4 py-3 first:border-t-0">
                <p className="flex items-baseline justify-between gap-3">
                  <span className="text-sm text-muted tabular-nums">{dateTimeDe(p.paidAt)}</span>
                  <span className="font-semibold whitespace-nowrap tabular-nums">{money(p.amountCents)}</span>
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px]">
                  <span>{p.invoiceNumber ?? "ohne Beleg"}</span>
                  <span className="text-muted">· {PAYMENT_METHOD_LABEL[p.method] ?? p.method}</span>
                  {p.externalRef?.startsWith("tse:test:") ? <Badge tone="warn">TSE-Test</Badge> : p.externalRef?.startsWith("tse:") ? <Badge tone="primary">TSE signiert</Badge> : null}
                </p>
              </li>
            ))}
          </ul>
          <div className="hidden sm:block">
            <Table label="Zahlungen seit dem letzten Abschluss" minWidth={520}>
              <thead>
                <tr>
                  <th scope="col">Zeit</th>
                  <th scope="col">Rechnung</th>
                  <th scope="col">Zahlart</th>
                  <th scope="col" className="hidden md:table-cell">TSE</th>
                  <th scope="col" className="text-right">Betrag</th>
                </tr>
              </thead>
              <tbody>
                {open.payments.map((p) => (
                  <tr key={p.id}>
                    <td>{dateTimeDe(p.paidAt)}</td>
                    <td>{p.invoiceNumber ?? "–"}</td>
                    <td>{PAYMENT_METHOD_LABEL[p.method] ?? p.method}</td>
                    <td className="hidden md:table-cell">{p.externalRef?.startsWith("tse:test:") ? <Badge tone="warn">Test</Badge> : p.externalRef?.startsWith("tse:") ? <Badge tone="primary">signiert</Badge> : "–"}</td>
                    <td className="text-right tabular-nums">{money(p.amountCents)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      ) : (
        <div className="mb-6">
          <Empty title="Keine offenen Zahlungen" action={auth.can("invoices.write") ? <LinkButton href="/rechnungen/neu" variant="secondary">Neue Rechnung</LinkButton> : undefined}>
            Zahlungen entstehen in den Rechnungen (Bar, Karte, Gutschein, Überweisung).
          </Empty>
        </div>
      )}

        </>
      )}

      {!ext && data.firstExternalDate ? (
        <details className="mb-8 rounded-xl border border-border bg-surface px-4 py-3">
          <summary className="cursor-pointer font-display text-lg font-semibold">Frühere Kassenvermerke (eigene Praxiskasse)</summary>
          <div className="mt-4">
            <ExternalRegisterSection auth={auth} searchParams={await props.searchParams} active={false} defaultFrom={data.firstExternalDate} />
          </div>
        </details>
      ) : null}

      {canWrite && !ext ? (
        <section className="mb-8" aria-labelledby="abschluss">
          <SectionTitle id="abschluss">Tagesabschluss</SectionTitle>
          {data.closedToday ? (
            <Notice tone="primary" className="mb-4">
              Heute ist bereits abgeschlossen. Spätere Zahlungen gehen in den nächsten Abschluss.
            </Notice>
          ) : (
            <>
            {data.openDays.some((d) => d < data.today) ? (
              <Notice tone="warn" className="mb-4">
                <strong>{data.openDays.length === 1 ? "Ein Tag ist noch nicht abgeschlossen" : `${data.openDays.length} Tage sind noch nicht abgeschlossen`}:</strong>{" "}
                {data.openDays.slice(0, 7).map((d) => dateDe(d)).join(", ")}{data.openDays.length > 7 ? " …" : ""}. Beginne mit dem ältesten – er ist schon ausgewählt.
                {data.openDays[0].slice(0, 4) < data.today.slice(0, 4) ? ` Schließe zuerst alle Tage aus ${data.openDays[0].slice(0, 4)} ab, damit kein Umsatz ins neue Jahr rutscht.` : ""}
              </Notice>
            ) : null}
            <CloseDayForm
              key={data.suggested.day}
              today={data.today}
              openDays={data.openDays}
              initialDay={data.suggested.day}
              minDate={data.lastClosing ? addDaysIso(data.lastClosing.businessDate, 1) : null}
              expectedWithoutOpeningCents={data.suggested.cents}
              entries={data.suggested.entries}
              openingCents={data.openingCents}
              needsOpening={data.needsOpening}
            />
            </>
          )}
        </section>
      ) : null}

      <SectionTitle>{ext ? "Frühere PodoHero-Abschlüsse" : "Abschlüsse"}</SectionTitle>
      {ext && data.recent.length && auth.can("cash.export") ? (
        <p className="mb-3 text-sm text-muted">
          Aufbewahrungspflichtig wie bisher – Export früherer PodoHero-Abschlüsse: <Link href="/kasse/export" className="font-semibold text-primary hover:underline">DSFinV-K-Export</Link>
        </p>
      ) : null}
      {data.recent.length ? (
        <Table>
          <thead>
            <tr>
              <th scope="col">Z-Nr.</th>
              <th scope="col">Buchungstag</th>
              <th scope="col" className="text-right">Bar</th>
              <th scope="col" className="text-right">Karte</th>
              <th scope="col" className="text-right">Gezählt</th>
              <th scope="col" className="text-right">Differenz</th>
              <th scope="col">TSE</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {data.recent.map((z) => (
              <tr key={z.id}>
                <td className="font-semibold">
                  <Link href={`/kasse/abschluss/${z.id}`} className="hover:underline">{z.number}</Link>
                </td>
                <td>{dateDe(z.businessDate)}</td>
                <td className="text-right tabular-nums">{money(z.totals.byMethod.cash ?? 0)}</td>
                <td className="text-right tabular-nums">{money(z.totals.byMethod.card ?? 0)}</td>
                <td className="text-right tabular-nums">{money(z.countedCashCents)}</td>
                <td className="text-right tabular-nums">{z.differenceCents ? <Badge tone="accent">{money(z.differenceCents)}</Badge> : money(0)}</td>
                <td>{z.tse.mode === "fiskaly" ? <Badge tone="primary">TSE</Badge> : <Badge tone="warn">ohne TSE</Badge>}</td>
                <td>
                  <a href={`/api/kasse/z-bon/${z.id}`} className="touch-target inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline" target="_blank" rel="noopener">
                    <FileText size={16} aria-hidden /> PDF
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty title="Noch keine Abschlüsse" action={canWrite && !ext && !data.closedToday ? <LinkButton href="#abschluss" variant="secondary">Zum Tagesabschluss</LinkButton> : undefined} />
      )}

      {/* Einmalige Grundsatzfrage (eigene Kasse mit TSE) – am Seitenende eingeklappt, nicht über dem Tagesgeschäft */}
      {auth.can("settings.manage") && !auth.support ? (
        <details className="mt-8 rounded-[var(--radius-card)] border border-border bg-surface px-5" aria-label="Kassensystem">
          <summary className="flex min-h-14 cursor-pointer items-center font-semibold">{ext ? "Wieder mit der PodoHero-Kasse arbeiten?" : "Nutzt du bereits eine eigene Kasse mit TSE?"}</summary>
          <div className="pb-5 text-sm">
            {ext ? (
              <p>Nach dem Zurückschalten signiert und belegt wieder PodoHero. Umschalten geht nur ohne offene PodoHero-Kassenvorgänge.</p>
            ) : (
              <p>
                Dann kann PodoHero Zahlungen nur vermerken; Beleg, TSE und Tagesabschluss bleiben in deiner Praxiskasse. Umschalten geht nur, wenn alle
                PodoHero-Kassenvorgänge abgeschlossen sind (Tagesabschluss).
              </p>
            )}
            <ExternalRegisterForm active={ext} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

/**
 * Eigene Praxiskasse: keine zweite Kasse in PodoHero – stattdessen die Kassenvermerke (in PodoHero vermerkte Zahlungen
 * der Praxiskasse) mit Tagessumme je Zahlart als Abgleichhilfe zum Z-Bon der Praxiskasse, plus CSV.
 */
async function ExternalRegisterSection({
  auth,
  searchParams,
  active,
  defaultFrom,
}: {
  auth: Awaited<ReturnType<typeof requireAuth>>;
  searchParams: Record<string, string | string[] | undefined>;
  /** eigene Praxiskasse aktiv (sonst: frühere Vermerke nach dem Zurückschalten, ohne SumUp-Hinweis) */
  active: boolean;
  /** Vorgabe „Von“ (frühere Vermerke: erster Vermerk, höchstens drei Jahre zurück) */
  defaultFrom?: string;
}) {
  const today = berlinDateIso();
  const earliest = addDaysIso(today, -3 * 365);
  const fallbackFrom = defaultFrom ? (defaultFrom < earliest ? earliest : defaultFrom) : today;
  const from = typeof searchParams.from === "string" ? searchParams.from : fallbackFrom;
  const to = typeof searchParams.to === "string" ? searchParams.to : today;
  const range = exportRangeInput.safeParse({ from, to });
  const list = range.success ? await externalRegisterEntries(auth, range.data.from, range.data.to) : null;
  const csvHref = range.success ? `/api/kasse/kassenvermerke?from=${range.data.from}&to=${range.data.to}` : null;
  return (
    <section className={active ? "mb-8" : ""} aria-labelledby={active ? "kassenvermerke" : undefined} aria-label={active ? undefined : "Frühere Kassenvermerke"}>
      {active ? (
        <Notice tone="warn" role="note" className="mb-6">
          <strong>SumUp:</strong> Kartenzahlungen am SumUp-Terminal über die PodoHero-Anbindung bucht PodoHero nur als Vermerk. Du musst sie <strong>zusätzlich in der Praxiskasse</strong> als Kartenzahlung erfassen – für jeden Eingang erscheint eine
          Meldung im Posteingang.
        </Notice>
      ) : null}
      {active ? <h2 id="kassenvermerke" className="mb-3 font-display text-xl font-semibold">Kassenvermerke</h2> : null}
      <p className="mb-4 text-sm text-muted">
        In PodoHero vermerkte Bar-, Karten- und Gutscheinzahlungen, die in der Praxiskasse erfasst sind. Die Tagessummen je Zahlart helfen
        beim Abgleich mit dem Z-Bon der Praxiskasse.
      </p>
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <Field label="Von">
          <Input type="date" name="from" defaultValue={from} max={today} required />
        </Field>
        <Field label="Bis">
          <Input type="date" name="to" defaultValue={to} max={today} required />
        </Field>
        <Button type="submit" variant="secondary">Anzeigen</Button>
        {csvHref && auth.can("cash.export") && list?.entries.length ? (
          <a href={csvHref} className="inline-flex h-11 items-center gap-2 rounded-xl border border-border px-4 font-semibold hover:bg-surface-2">
            <FileDown size={18} aria-hidden /> CSV herunterladen
          </a>
        ) : null}
      </form>
      {!range.success ? (
        <p className="text-sm text-danger" role="alert">{range.error.issues[0]?.message ?? "Zeitraum ungültig."}</p>
      ) : list && list.entries.length ? (
        <>
          <div className="mb-4">
            <Table>
              <thead>
                <tr>
                  <th scope="col">Tag</th>
                  {VERMERK_METHODS.map(([, label]) => (
                    <th scope="col" key={label} className="text-right">{label}</th>
                  ))}
                  <th scope="col" className="text-right">Summe</th>
                </tr>
              </thead>
              <tbody>
                {list.days.map((d) => (
                  <tr key={d.date}>
                    <td className="font-semibold">{dateDe(d.date)}</td>
                    {VERMERK_METHODS.map(([m]) => (
                      <td key={m} className="text-right tabular-nums">{money(d.byMethod[m] ?? 0)}</td>
                    ))}
                    <td className="text-right font-semibold tabular-nums">{money(d.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
          <Table>
            <thead>
              <tr>
                <th scope="col">Datum</th>
                <th scope="col">Rechnung</th>
                <th scope="col">Zahlart</th>
                <th scope="col" className="text-right">Betrag</th>
                <th scope="col">Bon-Nr. Praxiskasse</th>
              </tr>
            </thead>
            <tbody>
              {list.entries.map((e) => (
                <tr key={e.id}>
                  <td>{dateTimeDe(e.paidAt)}</td>
                  <td>
                    <Link href={`/rechnungen/${e.invoiceId}`} className="hover:underline">{e.invoiceNumber ?? "–"}</Link>
                  </td>
                  <td>
                    {PAYMENT_METHOD_LABEL[e.method] ?? e.method}
                    {e.viaSumup ? <> <Badge tone="warn">SumUp</Badge></> : null}
                  </td>
                  <td className="text-right tabular-nums">{money(e.amountCents)}</td>
                  <td>{e.bonNr ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          {list.truncated ? <p className="mt-2 text-sm text-muted">Nur die ersten 5000 Einträge – bitte den Zeitraum verkleinern.</p> : null}
        </>
      ) : (
        <Empty title="Keine Kassenvermerke im Zeitraum">Vermerke entstehen beim Erfassen von Bar-, Karten- und Gutscheinzahlungen an der Rechnung.</Empty>
      )}
    </section>
  );
}
