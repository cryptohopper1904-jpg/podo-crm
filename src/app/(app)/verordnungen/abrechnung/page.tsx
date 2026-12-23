import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge, Card, CardTitle, Empty, LinkButton, Notice, Table, BackLink } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { dateDe, dateTimeDe, fullName, money } from "@/lib/format";
import { listBillingBatches, listRunningPrescriptions } from "@/server/prescriptions";
import { payoutTotals } from "@/server/gkv-handover";
import { BatchForm, type ReadyRow } from "./batch-form";
import { Direktabrechnung, quelleAus } from "./direktabrechnung";
import { gkv302Status } from "@/server/gkv302-export";

export const metadata = { title: "GKV-Abrechnung" };

const PARTNER: Record<string, string> = { manual: "manuell", "opta-data": "opta data", optica: "Optica", azh: "azh / noventi", rzh: "RZH", other: "anderes" };

export default async function BillingPage({ searchParams }: PageProps<"/verordnungen/abrechnung">) {
  const auth = await requireAuth("invoices.write");
  // Abrechnungsdaten enthalten Diagnosen (ICD-10)
  if (!auth.can("medical.read")) redirect("/kein-zugriff");
  const quelle = quelleAus((await searchParams).p302);
  const [ready, batches, payouts] = [await listRunningPrescriptions(auth, ["billing_ready"]), await listBillingBatches(auth), await payoutTotals(auth)];
  // Direktabrechnung § 302 (Erprobung): erst sichtbar, wenn die Praxis sie unter Einstellungen → Praxisdaten vorbereitet hat
  // (Tarifkennzeichen oder Kostenträgerdatei hinterlegt) – eine Funktion, die man noch nicht nutzen kann, gehört nicht in
  // den Arbeitsbereich (UX V-04). Ein ausdrücklicher Prüflauf-Link (?p302=…) zeigt sie ebenfalls.
  const s302 = await gkv302Status(auth.organization.id);
  const show302 = !!quelle || !!s302.tarifkennzeichen || s302.kotr.length > 0;
  const rows: ReadyRow[] = ready.map(({ vo, p, evaluation: ev, exemptionHint }) => {
    const missing = [!vo.icd10 && "ICD-10", !vo.doctorLanr && "LANR", !vo.doctorBsnr && "BSNR"].filter(Boolean);
    return {
      id: vo.id,
      patient: `${fullName(p)} (#${p.number})`,
      group: vo.diagnosisGroup,
      issuedAt: dateDe(vo.issuedAt),
      units: `${ev.unitsUsed}/${vo.units}`,
      remedy: vo.remedyCostCents === null ? "–" : money(vo.remedyCostCents),
      copayment: `${money(vo.copaymentCents)}${(vo.copaymentCents ?? 0) > 0 ? (vo.copaymentPaidAt ? " ✓" : " (offen)") : ""}`,
      warning:
        [
          missing.length ? `Fehlt: ${missing.join(", ")}` : null,
          vo.remedyCostCents === null ? "Kein Preis-Snapshot (erneut auf abrechnungsreif setzen)" : null,
          // GKV Paket C: ohne bestätigtes Kennzeichen kein Abrechnungslauf (Bestand vor Paket C)
          !vo.prescriptionKind ? "Verordnungsart nicht bestätigt (Akte → Abrechnungsangaben)" : null,
          exemptionHint,
        ]
          .filter(Boolean)
          .join(" · ") || null,
    };
  });
  return (
    <div className="max-w-7xl">
      <BackLink href="/verordnungen" label="Verordnungen" />
      <h1 className="mb-2 font-display text-3xl font-semibold tracking-tight wrap-break-word">GKV-Abrechnung</h1>
      <Notice tone="info" className="mb-6">
        <ol className="ml-4 list-decimal">
          <li>Fertige Verordnungen auswählen und zu einem Abrechnungslauf zusammenfassen.</li>
          <li>Übergabepaket herunterladen und an dein Abrechnungszentrum schicken – die Papierverordnungen gehen wie gewohnt per Post.</li>
          <li>Auszahlung und Absetzungen am Lauf eintragen bzw. die Rückmeldung einlesen.</li>
        </ol>
        <details className="mt-1">
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-2">Mehr erfahren</summary>
          <p className="pb-1">
            Das Übergabepaket ist neutral (ZIP mit CSV, JSON, Begleitzettel und Leistungsnachweisen) und passt für ein beliebiges Abrechnungszentrum. Es wird beim
            Erzeugen (mit Bestätigung am Lauf) archiviert. Die eigentliche Abrechnung nach § 302 SGB V (Datenübermittlung an die Krankenkassen) erfolgt über das
            Abrechnungszentrum (Partner).
          </p>
        </details>
      </Notice>
      <p className="mb-6 text-sm">
        <Link href="/verordnungen/absetzungen" className="font-semibold text-primary">Absetzungen der Kassen</Link>
        <span className="text-muted"> – offene Absetzungen und Retaxen; korrigierte Verordnungen erscheinen nach erneutem „abrechnungsreif“ hier.</span>
      </p>
      <Card className="mb-6">
        <CardTitle>Abrechnungsreif ({rows.length})</CardTitle>
        {rows.length ? <BatchForm rows={rows} /> : (
          <Empty variant="inline" title="Keine abrechnungsreifen Verordnungen" action={<LinkButton href="/verordnungen" variant="secondary">Zu den laufenden Verordnungen</LinkButton>}>
            Nach der letzten Behandlung die Verordnung in der Patientenakte als „abrechnungsreif“ markieren – dann erscheint sie hier.
          </Empty>
        )}
      </Card>
      <Card>
        <CardTitle>Abrechnungsläufe</CardTitle>
        {batches.length === 0 ? (
          <Empty variant="inline" title="Noch keine Abrechnungsläufe" />
        ) : (
          <Table>
            <thead><tr><th scope="col">Erstellt</th><th scope="col">Partner</th><th scope="col">Verordnungen</th><th scope="col">Heilmittelkosten</th><th scope="col">Summe Zuzahlungen</th><th scope="col">Status</th><th scope="col">Ausgezahlt</th><th scope="col">Übergabe</th></tr></thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id}>
                  <td>{dateTimeDe(b.createdAt)}{b.note ? <div className="text-xs text-muted">{b.note}</div> : null}</td>
                  <td>{PARTNER[b.partner] ?? b.partner}</td>
                  <td className="tabular-nums">{b.prescriptionCount}</td>
                  <td className="tabular-nums">{b.remedyTotalCents === null ? "–" : money(b.remedyTotalCents)}</td>
                  <td className="tabular-nums">{money(b.copaymentTotalCents ?? b.totalCents)}</td>
                  <td>{b.exportedAt ? <Badge tone="primary">exportiert {dateDe(b.exportedAt)}</Badge> : <Badge tone="warn">noch nicht exportiert</Badge>}</td>
                  <td className="tabular-nums">{payouts.get(b.id) ? `${money(payouts.get(b.id)!.cents)} (${dateDe(payouts.get(b.id)!.last)})` : "–"}</td>
                  <td className="whitespace-nowrap">
                    <Link href={`/verordnungen/abrechnung/${b.id}`} className="font-semibold text-primary">Öffnen</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {show302 ? <Direktabrechnung auth={auth} quelle={quelle} batches={batches} /> : null}
    </div>
  );
}
