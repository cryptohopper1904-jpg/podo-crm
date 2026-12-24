import { PrintButton } from "@/components/print-button";
import type { PrintChecklist as Checklist } from "./articles";

/** Gedruckt wird nur die Checkliste: ohne Kopf, Fuß, Artikeltext und Seitenleiste, immer schwarz auf weiß (auch bei dunkler Ansicht). */
const PRINT_CSS = `
@page { size: A4; margin: 14mm; }
@media print {
  body header, body footer, body aside, body [data-trial-bar] { display: none !important; }
  .print-page, .print-page > div, .print-page article { display: block !important; max-width: none !important; margin: 0 !important; padding: 0 !important; }
  .print-page > :not(div), .print-page article > :not(.print-sheet) { display: none !important; }
  .print-sheet { border: 0 !important; margin: 0 !important; padding: 0 !important; background: #fff !important; font-size: 10pt; line-height: 1.35; }
  .print-sheet, .print-sheet * { color: #000 !important; border-color: #555 !important; }
  .print-sheet h3, .print-sheet li { break-inside: avoid; }
  .print-sheet h3 { break-after: avoid; }
}`;

/** Checkliste zum Ausdrucken: am Bildschirm Teil des Artikels, im Druck eigene Seite(n) */
export function PrintChecklist({ checklist, path }: { checklist: Checklist; path: string }) {
  return (
    <section aria-labelledby="checkliste-drucken" className="print-sheet mt-12 rounded-[var(--radius-card)] border border-border bg-surface p-5 sm:p-6">
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="checkliste-drucken" className="font-display text-2xl font-semibold">{checklist.title}</h2>
        <PrintButton label="Checkliste drucken" />
      </div>
      <p className="mt-2 text-[15px] text-muted">{checklist.note}</p>
      <p className="mt-4 hidden justify-between gap-6 print:flex">
        <span className="flex-1 border-b pb-1">Praxis:</span>
        <span className="flex-1 border-b pb-1">Geprüft von:</span>
        <span className="w-40 border-b pb-1">Datum:</span>
      </p>
      {checklist.groups.map((g) => (
        <div key={g.heading} className="mt-5">
          <h3 className="font-semibold">{g.heading}</h3>
          <ul className="mt-2 space-y-1.5">
            {g.items.map((i) => (
              <li key={i} className="flex gap-3">
                <span aria-hidden className="mt-1 size-4 shrink-0 rounded-[3px] border border-current" />
                <span>{i}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="mt-6 hidden text-xs print:block">PodoHero · {path} · Allgemeine Vorlage, ersetzt nicht den Hygieneplan Ihrer Praxis und die Vorgaben Ihres Gesundheitsamts.</p>
    </section>
  );
}
