import { Card } from "@/components/ui";
import { subscriptionsWithoutTax } from "@/server/platform";
import { SubscriptionTaxForm } from "./subscription-tax-form";

/** Laufende Abos ohne Umsatzsteuer (vor der Steuereinstellung abgeschlossen) – umgestellt wird nur hier und nur bewusst. */
export async function SubscriptionTaxCard() {
  const r = await subscriptionsWithoutTax();
  if (r && !r.error && !r.practices.length && !r.unknown && !r.truncated) return null;
  if (!r) return null;
  return (
    <Card className="mt-6 border-danger/50" data-testid="abos-ohne-ust">
      <h2 className="font-display text-xl font-semibold">Abos ohne Umsatzsteuer</h2>
      {r.error ? (
        <p className="mt-1 text-sm text-muted">Stripe ist gerade nicht erreichbar. Ob Abos ohne Umsatzsteuer laufen, lässt sich deshalb nicht sagen. Bitte die Seite später neu laden.</p>
      ) : (
        <p className="mt-1 text-sm text-muted">
          Bei diesen Praxen berechnet Stripe bisher nur den Nettopreis. Nach der Umstellung kommen ab der nächsten Rechnung 19 % USt dazu, frühere
          Rechnungen bleiben unverändert. Sag der Praxis vorher Bescheid: Sie zahlt danach mehr.
        </p>
      )}
      <ul className="mt-3 flex flex-col gap-4 text-sm">
        {r.practices.map((p) => (
          <li key={p.id}>
            <a href={`#praxis-${p.id}`} className="font-semibold underline">{p.name}</a>
            <SubscriptionTaxForm organizationId={p.id} />
          </li>
        ))}
      </ul>
      {r.unknown ? <p className="mt-3 text-sm">Dazu {r.unknown === 1 ? "ein Abo" : `${r.unknown} Abos`} ohne zugehörige Praxis in PodoHero – bitte im Stripe-Dashboard prüfen.</p> : null}
      {r.truncated ? <p className="mt-3 text-sm">Es gibt mehr Abos, als hier geprüft werden. Bitte zusätzlich im Stripe-Dashboard nachsehen.</p> : null}
    </Card>
  );
}
