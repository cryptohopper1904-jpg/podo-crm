import Link from "next/link";
import { dateDe, money } from "@/lib/format";
import { withReturn } from "@/lib/back-link";
import type { AccountingCheck } from "@/server/accounting";

const GROUPS: { reason: AccountingCheck["reason"]; title: string; text: string }[] = [
  { reason: "unknown", title: "Übertragung unklar", text: "Bitte in lexoffice nachsehen und am Beleg angeben, ob er dort vorhanden ist." },
  { reason: "storno", title: "Storno fehlt in lexoffice", text: "Der stornierte Beleg wurde übertragen, das Storno noch nicht – der Umsatz steht dort noch." },
  { reason: "voucher_sale", title: "Gutscheinverkauf fehlt in lexoffice", text: "Der Einzweckgutschein ist eingelöst und von der Rechnung schon abgezogen. Umsatz und USt stehen im Verkaufsbeleg – bitte ihn auch übertragen." },
  { reason: "voucher", title: "Gutschein nach der Übertragung eingelöst", text: "Umsatz und USt stehen schon im Gutscheinverkauf und zusätzlich in der übertragenen Rechnung. Bitte die Rechnung in lexoffice um den genannten Betrag mindern." },
  { reason: "deposit", title: "Anzahlung nicht angerechnet", text: "Sie geht erst mit der Rechnung in die Buchhaltung, auf die sie angerechnet wird. Die USt gehört aber in den Monat der Zahlung – bitte anrechnen, stornieren oder von Hand buchen." },
];

/** Was in der Buchhaltung sonst unbemerkt fehlt oder doppelt steht (nur sichtbar, wenn es etwas zu prüfen gibt) */
export function AccountingChecks({ rows, from }: { rows: AccountingCheck[]; from: string }) {
  if (!rows.length) return null;
  return (
    <details className="mb-6 rounded-2xl border border-border bg-surface p-4" data-accounting-checks>
      <summary className="cursor-pointer font-semibold">
        Buchhaltung prüfen: {rows.length} {rows.length === 1 ? "Beleg" : "Belege"}
      </summary>
      {GROUPS.map((g) => ({ ...g, rows: rows.filter((r) => r.reason === g.reason) }))
        .filter((g) => g.rows.length)
        .map((g) => (
          <section key={g.reason} className="mt-4">
            <h2 className="font-semibold">{g.title}</h2>
            <p className="text-sm text-muted">{g.text}</p>
            <ul className="mt-2 flex flex-col gap-1 text-sm">
              {g.rows.map((r) => (
                <li key={r.id} className="flex flex-wrap gap-x-3">
                  <Link href={withReturn(`/rechnungen/${r.id}`, from)} className="font-semibold tabular-nums text-primary">{r.number}</Link>
                  <span className="tabular-nums">{dateDe(r.date)}</span>
                  <span className="tabular-nums">{money(r.cents)}</span>
                  {r.vatCents ? <span className="tabular-nums">darin {money(r.vatCents)} USt</span> : null}
                  {r.ref ? <span className="text-muted">zu {r.ref}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
    </details>
  );
}
