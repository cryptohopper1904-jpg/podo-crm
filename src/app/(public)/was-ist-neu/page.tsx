import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Breadcrumbs } from "../_content/faq-list";
import { breadcrumbLd, JsonLd } from "../_content/json-ld";
import { pageMeta } from "../_content/site";
import { TrialButton } from "../_content/trial-cta";
import { WHATS_NEW } from "../_content/whats-new";

export const metadata = pageMeta({
  title: "Was ist neu in PodoHero",
  absolute: true,
  description: "Neue Funktionen der Podologie-Software PodoHero: Folgetermin-Vorschlag, Textbausteine, Terminzettel, Zuzahlung ab 2027 und mehr, nach Monat sortiert.",
  path: "/was-ist-neu",
});

export default function WhatsNewPage() {
  const trail = [{ name: "Was ist neu", path: "/was-ist-neu" }];
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
      <JsonLd data={breadcrumbLd(trail)} />
      <Breadcrumbs trail={trail} />
      <h1 className="mt-6 font-display text-4xl font-bold tracking-tight sm:text-5xl">Was ist neu</h1>
      <p className="mt-4 text-lg text-muted">Eine Auswahl der Neuerungen, die Praxen im Alltag merken. Kleinere Verbesserungen stehen in der Software unter „Neuigkeiten“.</p>
      {WHATS_NEW.map((m) => (
        <section key={m.month} aria-labelledby={`m-${m.month}`} className="mt-10">
          <h2 id={`m-${m.month}`} className="font-display text-2xl font-semibold"><time dateTime={m.month}>{m.label}</time></h2>
          <ul className="mt-3 divide-y divide-border border-y border-border">
            {m.items.map((it) => (
              <li key={it.title} className="py-4">
                <h3 className="font-semibold">{it.title}</h3>
                <p className="mt-1 text-[15px] text-muted">{it.text}</p>
                {it.link ? (
                  <Link href={it.link.href} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline">{it.link.label} <ArrowRight size={14} aria-hidden /></Link>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <TrialButton variant="accent" className="mt-10 h-12 px-6 text-base" />
    </div>
  );
}
