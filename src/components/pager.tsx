import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";

const linkCls = "inline-flex h-11 items-center gap-1 rounded-xl border border-border bg-surface px-4 text-[15px] font-semibold hover:bg-surface-2";

/** Blättern in langen Listen: „101–200 von 5.000“ mit Zurück/Weiter; bei einer Seite nichts. */
export function Pager({ label, page, pages, perPage, total, href }: { label: string; page: number; pages: number; perPage: number; total: number; href: (page: number) => ComponentProps<typeof Link>["href"] }) {
  if (pages <= 1) return null;
  const n = (x: number) => x.toLocaleString("de-DE");
  return (
    <nav aria-label={`Seiten: ${label}`} className="no-print mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted tabular-nums">
        {n((page - 1) * perPage + 1)}–{n(Math.min(page * perPage, total))} von {n(total)} · Seite {n(page)} von {n(pages)}
      </p>
      <div className="flex gap-2">
        {page > 1 ? <Link href={href(page - 1)} className={linkCls}><ChevronLeft size={18} aria-hidden /> Zurück</Link> : null}
        {page < pages ? <Link href={href(page + 1)} className={linkCls}>Weiter <ChevronRight size={18} aria-hidden /></Link> : null}
      </div>
    </nav>
  );
}
