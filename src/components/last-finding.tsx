import Link from "next/link";
import type { FootPoint, RiskFlags } from "@/db/schema";
import { dateDe } from "@/lib/format";
import { footPointLabel } from "@/lib/foot-points";
import type { LastFinding } from "@/server/last-finding";
import { Card } from "./ui";

/** „Links: Fersenrand (Rhagaden) – tiefe Rhagade“ */
export function footPointText(p: FootPoint): string {
  return `${p.side === "left" ? "Links" : "Rechts"}: ${p.label ?? footPointLabel(p.point) ?? p.point}${p.note ? ` – ${p.note}` : ""}`;
}

/**
 * Letzter Befund auf einen Blick (Akte und neue Doku). Zeigt den Eintrag nur an – übernommen wird nichts, jeder Befund
 * wird neu erhoben. `newTab`: Link in neuem Fenster, damit die angefangene Doku stehen bleibt.
 */
export function LastFindingCard({ patientId, last, risks, newTab = false, className }: { patientId: string; last: LastFinding | null; risks: RiskFlags; newTab?: boolean; className?: string }) {
  const rows = last ? ([["Reaktion / Besonderheiten", last.reaction], ["Empfehlung", last.recommendation]] as const).filter(([, v]) => v) : [];
  return (
    <Card className={className} aria-labelledby="letzter-befund">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="letzter-befund" className="font-display text-xl font-semibold">Letzter Befund</h2>
        {last ? (
          <Link href={`/kunden/${patientId}/doku/${last.id}`} target={newTab ? "_blank" : undefined} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">
            Ganzer Eintrag{newTab ? <span className="sr-only"> (öffnet in neuem Fenster)</span> : null}
          </Link>
        ) : null}
      </div>
      {risks.other ? <p className="mb-3 rounded-xl bg-accent-soft px-3 py-2 text-sm font-medium text-accent-soft-text">Weitere Risiken: {risks.other}</p> : null}
      {last ? (
        <div className="flex flex-col gap-3 text-[15px]">
          <p className="text-sm text-muted">
            {dateDe(last.treatedAt)} · {last.author}
            {last.servicesText ? ` · ${last.servicesText}` : ""}
          </p>
          <p className="whitespace-pre-wrap wrap-break-word">{last.findings || "Im letzten Eintrag steht kein Befundtext."}</p>
          {last.footPoints.length ? (
            <ul className="flex list-disc flex-col gap-0.5 pl-5" aria-label="Markierte Stellen am Fuß">
              {last.footPoints.map((p, i) => <li key={i}>{footPointText(p)}</li>)}
            </ul>
          ) : null}
          {rows.length ? (
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {rows.map(([k, v]) => (
                <div key={k}>
                  <dt className="text-[13px] font-semibold text-muted">{k}</dt>
                  <dd className="whitespace-pre-wrap wrap-break-word">{v}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {last.addenda ? <p className="text-sm font-medium">{last.addenda === 1 ? "Dazu gibt es einen Nachtrag" : `Dazu gibt es ${last.addenda} Nachträge`} – siehe ganzer Eintrag.</p> : null}
        </div>
      ) : (
        <p className="text-sm text-muted">Noch keine Behandlung dokumentiert.</p>
      )}
    </Card>
  );
}
