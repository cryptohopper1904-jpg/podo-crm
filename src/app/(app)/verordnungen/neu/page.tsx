import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { BackLink, Button, Card, Empty, LinkButton, SearchInput, contentNarrow, hintCls, pageTitleCls } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { dateDe, fullName } from "@/lib/format";
import { listPatients } from "@/server/patients";

export const metadata = { title: "Verordnung erfassen" };

/**
 * Einstieg „+ Verordnung erfassen“ aus der Übersicht: erst die Patient:in suchen, dann öffnet sich das Formular in
 * ihrer Akte (dort liegen Stammdaten, Kasse und Befreiungen, die das Formular braucht).
 */
export default async function NewPrescriptionPage(props: PageProps<"/verordnungen/neu">) {
  const auth = await requireAuth("medical.write");
  const sp = await props.searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const rows = q.length >= 2 ? await listPatients(auth, { q, limit: 20 }) : [];
  return (
    <div className={contentNarrow}>
      <BackLink href="/verordnungen" label="Verordnungen" />
      <h1 className={`mb-2 ${pageTitleCls}`}>Verordnung erfassen</h1>
      <p className="mb-6 text-sm text-muted">Für wen ist die Verordnung? Danach öffnet sich das Formular in der Akte – dort kannst du die Verordnung auch fotografieren.</p>
      <Card className="mb-6">
        <form method="get" action="/verordnungen/neu" className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-[1_1_16rem]">
            <SearchInput name="q" defaultValue={q} label="Patient:in suchen" placeholder="Name, Geburtsdatum oder Nummer" autoFocus />
          </div>
          <Button type="submit">Suchen</Button>
        </form>
        <p className={`mt-2 ${hintCls}`}>Mindestens zwei Zeichen.</p>
      </Card>
      {q.length < 2 ? null : rows.length === 0 ? (
        <Empty title="Niemand gefunden" action={auth.can("patients.write") ? <LinkButton href="/kunden/neu" variant="secondary">Neue Patient:in anlegen</LinkButton> : undefined}>
          Andere Schreibweise versuchen – oder die Person zuerst anlegen.
        </Empty>
      ) : (
        <ul aria-label="Treffer" className="overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface">
          {rows.map((p) => (
            <li key={p.id} className="border-t border-border first:border-t-0">
              <Link href={`/kunden/${p.id}/verordnungen?neu=1`} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-surface-2">
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold wrap-break-word">{fullName(p)}</span>
                  <span className="block text-sm text-muted">
                    #{p.number}
                    {p.birthDate ? ` · geb. ${dateDe(p.birthDate)}` : ""}
                    {p.insurerName ? ` · ${p.insurerName}` : ""}
                  </span>
                </span>
                <ChevronRight size={18} aria-hidden className="shrink-0 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
