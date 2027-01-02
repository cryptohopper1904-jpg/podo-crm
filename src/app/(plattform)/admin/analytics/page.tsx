import Link from "next/link";
import { MiniBars } from "@/components/mini-bars";
import { Card, Stat, Table } from "@/components/ui";
import { audit } from "@/lib/audit";
import { money } from "@/lib/format";
import { STAGES, type Stage } from "@/lib/platform-analytics";
import { requirePlatformAdmin } from "@/server/platform";
import { platformAnalytics } from "@/server/platform-analytics";
import { platformUsage } from "@/server/platform-stats";
import { UsageDashboard } from "./usage-dashboard";

export const metadata = { title: "Analytics" };

const label = (m: string) => `${m.slice(5, 7)}/${m.slice(2, 4)}`;
const SERIES = [
  { key: "created", label: "Neue Praxen" },
  { key: "started", label: "Abos begonnen" },
  { key: "ended", label: "Abos beendet" },
] as const;

export default async function AnalyticsPage() {
  const row = await requirePlatformAdmin();
  const a = await platformAnalytics();
  const usage = await platformUsage();
  // wie bisher auf der Übersicht: wer hat wann die Auswertungen angesehen
  await audit({ userId: row.user.id, action: "platform.view", entity: "platform", meta: { area: "analytics", practices: usage.summary.practices } });
  const booked = a.stages.paying + a.stages.leaving + a.stages.overdue;
  const rate = a.trialsDecided ? `${Math.round((a.trialsBooked / a.trialsDecided) * 100)} %` : "–";
  const labels = a.months.map((m) => label(m.month));
  const stages = (Object.keys(STAGES) as Stage[]).filter((k) => a.stages[k] > 0);
  return (
    <div className="mx-auto max-w-7xl">
      <h1 className="font-display text-3xl font-semibold">Analytics</h1>
      <p className="mt-1 text-sm text-muted">
        {a.practices === 1 ? "1 Praxis" : `${a.practices} Praxen`}, ohne {a.excluded} interne und Demo-Praxen. Keine Patientendaten. Endgültig gelöschte Praxen fehlen auch in früheren Monaten.
      </p>

      <section aria-labelledby="abos" className="mt-6 flex flex-col gap-4">
        <h2 id="abos" className="font-display text-2xl font-semibold">Abos und Umsatz</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Umsatz je Monat (netto)" value={money(a.mrrCents)} sub="nach Listenpreis, ohne Zusatzmodule und Rabatte" />
          <Stat label="Davon gefährdet" value={money(a.mrrAtRiskCents)} sub={`${a.stages.leaving} gekündigt · ${a.stages.overdue} Zahlung offen oder pausiert`} tone={a.mrrAtRiskCents ? "warn" : "neutral"} />
          <Stat label="Laufende Abos" value={booked} sub={`${a.stages.trial} Praxen in der Testphase`} tone="info" />
          <Stat label="Haben ein Abo gebucht" value={rate} sub={`${a.trialsBooked} von ${a.trialsDecided} Praxen, ohne laufende Testphasen`} tone="neutral" />
        </div>

        <Card>
          <h3 className="mb-3 font-display text-lg font-semibold">Verlauf über {a.months.length} Monate</h3>
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-3">
            {SERIES.map((s) => <MiniBars key={s.key} label={s.label} labels={labels} values={a.months.map((m) => m[s.key])} />)}
          </div>
          <p className="mt-2 text-xs text-muted">Die Zahl oben rechts gilt für den laufenden Monat. „Begonnen“ zählt abgeschlossene Bestellungen bei Stripe, auch wenn die erste Zahlung noch aussteht.</p>
          <details className="mt-2">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-primary">Als Tabelle anzeigen</summary>
            <Table>
              <thead><tr><th scope="col">Monat</th>{SERIES.map((s) => <th key={s.key} scope="col">{s.label}</th>)}</tr></thead>
              <tbody>
                {a.months.map((m) => <tr key={m.month}><td>{label(m.month)}</td>{SERIES.map((s) => <td key={s.key} className="tabular-nums">{m[s.key]}</td>)}</tr>)}
              </tbody>
            </Table>
          </details>
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <h3 className="mb-3 font-display text-lg font-semibold">Wie weit kommen Praxen?</h3>
            <Bars rows={a.funnel} total={a.practices} />
          </Card>
          <Card>
            <h3 className="mb-3 font-display text-lg font-semibold">Stand der Praxen</h3>
            {stages.length ? <Bars rows={stages.map((k) => ({ label: STAGES[k], count: a.stages[k] }))} total={a.practices} /> : <p className="text-sm text-muted">Noch keine Praxen.</p>}
          </Card>
        </div>

        <Card>
          <h3 className="font-display text-lg font-semibold">Hier nachfassen</h3>
          {a.attention.length ? (
            <ul className="mt-2 flex flex-col divide-y divide-border">
              {a.attention.map((p) => (
                <li key={p.organizationId} className="flex flex-wrap items-center justify-between gap-x-4 py-1 text-sm">
                  <Link href={`/admin#praxis-${p.organizationId}`} className="inline-flex min-h-11 items-center font-semibold text-primary">{p.practiceName}</Link>
                  <span>{p.hints.join(" · ")}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">Gerade nichts offen.</p>
          )}
        </Card>
      </section>

      <UsageDashboard usage={usage} />
    </div>
  );
}

function Bars({ rows, total }: { rows: { label: string; count: number }[]; total: number }) {
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => {
        const pct = total ? Math.round((r.count / total) * 100) : 0;
        return (
          <li key={r.label} className="text-sm">
            <span className="flex justify-between gap-3"><span>{r.label}</span><span className="tabular-nums">{r.count} ({pct} %)</span></span>
            <span className="mt-1 block h-2 overflow-hidden rounded-full bg-surface-2" aria-hidden><span className="block h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></span>
          </li>
        );
      })}
    </ul>
  );
}
