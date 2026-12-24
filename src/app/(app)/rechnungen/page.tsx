import Link from "next/link";
import { Plus } from "lucide-react";
import { Badge, Button, Empty, LinkButton, PageHeader, SearchInput, SegmentedControl, Stat, Table } from "@/components/ui";
import { MoreMenu, moreMenuItemCls } from "@/components/more-menu";
import { requireAuth } from "@/lib/auth/session";
import { INVOICE_KIND_LABEL, INVOICE_STATUS_LABEL, INVOICE_STATUS_TONE } from "@/lib/invoice-labels";
import { berlinDateIso, dateDe, money } from "@/lib/format";
import { accountingChecks } from "@/server/accounting";
import { listInvoices, type InvoiceFilter } from "@/server/invoices";
import { returnPath, withReturn } from "@/lib/back-link";
import { sealSearch, searchFromParams } from "@/server/search-token";
import { AccountingChecks } from "./accounting-checks";

export const metadata = { title: "Rechnungen" };

export default async function InvoicesPage(props: PageProps<"/rechnungen">) {
  const auth = await requireAuth("invoices.read");
  const sp = await props.searchParams;
  const q = searchFromParams(auth, sp);
  // in Links steht der Suchtext nur verschlüsselt (Namen nie in Adresse/Protokollen)
  const s = q ? sealSearch(auth, q) : "";
  const filter: InvoiceFilter = sp.filter === "paid" ? "paid" : sp.filter === "all" ? "all" : "open";
  const [{ rows, totals, truncated }, checks] = await Promise.all([listInvoices(auth, { filter, q }), accountingChecks(auth)]);
  const from = returnPath("/rechnungen", { s, filter: filter === "open" ? "" : filter }); // Rücksprung aus der Rechnung
  const today = berlinDateIso();
  const filters: { key: InvoiceFilter; label: string }[] = [
    { key: "open", label: "Offen" },
    { key: "paid", label: "Bezahlt" },
    { key: "all", label: "Alle" },
  ];
  return (
    <div className="max-w-7xl">
      <PageHeader
        title="Rechnungen"
        subtitle={`${totals.count} ${totals.count === 1 ? "Beleg" : "Belege"}`}
        actions={
          <>
            {auth.can("invoices.write") ? <LinkButton href="/rechnungen/neu"><Plus size={18} aria-hidden /> Neue Rechnung</LinkButton> : null}
            <LinkButton href="/rechnungen/mahnungen" variant="secondary">Mahnungen</LinkButton>
            {/* seltene Wege (Jahresende, Vorauszahlung) im Menü – der Kopf hat eine Hauptaktion */}
            {auth.can("invoices.write") ? (
              <MoreMenu label="Weitere Aktionen" text="Weitere" className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-border bg-surface px-4 text-[15px] font-semibold hover:bg-surface-2">
                <Link href="/rechnungen/sammelrechnungen" className={moreMenuItemCls}>Sammelrechnungen zum Jahresende</Link>
                <Link href="/rechnungen/anzahlung" className={moreMenuItemCls}>Anzahlung ohne Termin</Link>
              </MoreMenu>
            ) : null}
          </>
        }
      />
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <Stat label="Rechnungsbetrag (Auswahl)" value={money(totals.totalCents)} tone="info" sub="ohne Stornos und Gutscheinverkäufe" />
        <Stat label="Zahlungseingänge" value={money(totals.paidCents)} tone="primary" sub="abzgl. Erstattungen, ohne eingelöste Gutscheine" />
        <Stat label="Offen" value={money(totals.openCents)} tone={totals.openCents > 0 ? "accent" : "neutral"} sub={totals.refundCents ? `zu erstatten: ${money(totals.refundCents)}` : undefined} />
      </div>
      <AccountingChecks rows={checks} from={from} />
      <form role="search" method="post" action="/api/suche" className="mb-4 flex flex-wrap items-center gap-2">
        <input type="hidden" name="ziel" value="rechnungen" />
        <input type="hidden" name="filter" value={filter} />
        <div className="min-w-0 flex-[1_1_14rem] sm:max-w-md">
          <SearchInput name="q" defaultValue={q} label="Rechnungen suchen" placeholder="Rechnungsnummer oder Name" />
        </div>
        <Button type="submit" variant="secondary" className="sr-only focus:not-sr-only">Suchen</Button>
        <SegmentedControl
          label="Status"
          items={filters.map((f) => ({ href: { pathname: "/rechnungen", query: { ...(s ? { s } : {}), filter: f.key } }, label: f.label, active: filter === f.key }))}
        />
      </form>
      {truncated ? <p className="mb-3 text-sm text-muted">Angezeigt sind die neuesten {rows.length} von {totals.count} Belegen – bitte nach Nummer oder Name suchen. Die Summen oben zählen alle.</p> : null}
      {rows.length === 0 ? (
        <Empty
          title={q ? "Keine Treffer" : filter === "open" ? "Keine offenen Rechnungen" : "Noch keine Rechnungen"}
          action={
            <>
              {auth.can("invoices.write") ? <LinkButton href="/rechnungen/neu"><Plus size={18} aria-hidden /> Neue Rechnung</LinkButton> : null}
              {filter !== "all" ? <LinkButton variant="secondary" href={{ pathname: "/rechnungen", query: { ...(s ? { s } : {}), filter: "all" } }}>Alle anzeigen</LinkButton> : null}
            </>
          }
        >
          {q ? "Andere Schreibweise oder Filter „Alle“ versuchen." : filter === "open" ? "Alles bezahlt – oder es wurde noch nichts berechnet." : null}
        </Empty>
      ) : (
        <Table label="Rechnungen">
          <thead>
            <tr>
              <th scope="col">Nummer</th>
              <th scope="col">Datum</th>
              <th scope="col">Empfänger</th>
              <th scope="col">Art</th>
              <th scope="col" className="text-right">Betrag</th>
              <th scope="col" className="text-right">Offen</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => {
              const open = i.status === "issued" || i.status === "partially_paid" ? i.totalCents - i.paidCents : 0;
              const overdue = open > 0 && i.dueAt && i.dueAt < today;
              return (
                <tr key={i.id} className="hover:bg-surface-2">
                  <td>
                    <Link href={withReturn(`/rechnungen/${i.id}`, from)} className="font-semibold tabular-nums hover:text-primary">{i.number}</Link>
                  </td>
                  <td className="text-sm tabular-nums">{dateDe(i.issuedAt)}</td>
                  <td>{i.name}</td>
                  <td className="text-sm">{INVOICE_KIND_LABEL[i.kind]}</td>
                  <td className="text-right tabular-nums">{money(i.totalCents)}</td>
                  <td className="text-right tabular-nums">
                    {open > 0 ? <span className="font-semibold text-danger">{money(open)}</span> : open < 0 ? <span className="text-sm">{money(-open)} zu erstatten</span> : "–"}
                  </td>
                  <td className="whitespace-nowrap">
                    <Badge tone={INVOICE_STATUS_TONE[i.status]}>{INVOICE_STATUS_LABEL[i.status]}</Badge>
                    {overdue ? <Badge tone="accent" className="ml-1">überfällig</Badge> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </div>
  );
}
