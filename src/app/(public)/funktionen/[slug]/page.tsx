import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";
import { LinkButton } from "@/components/ui";
import { Breadcrumbs, FaqList } from "../../_content/faq-list";
import { FEATURE_PAGES, featurePageBySlug } from "../../_content/feature-pages";
import { breadcrumbLd, faqLd, JsonLd } from "../../_content/json-ld";
import { DemoDataNote, ScreenshotFrame } from "../../_content/screenshot-frame";
import { pageMeta } from "../../_content/site";
import { TrialButton } from "../../_content/trial-cta";

export const dynamicParams = false;

export function generateStaticParams() {
  return FEATURE_PAGES.map((f) => ({ slug: f.slug }));
}

export async function generateMetadata({ params }: PageProps<"/funktionen/[slug]">): Promise<Metadata> {
  const f = featurePageBySlug((await params).slug);
  if (!f) return {};
  return pageMeta({ title: f.title, description: f.description, path: `/funktionen/${f.slug}` });
}

export default async function FeaturePage({ params }: PageProps<"/funktionen/[slug]">) {
  const f = featurePageBySlug((await params).slug);
  if (!f) notFound();
  const trail = [
    { name: "Funktionen", path: "/funktionen" },
    { name: f.nav, path: `/funktionen/${f.slug}` },
  ];
  const related = f.related.map(featurePageBySlug).filter((p) => !!p);
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <JsonLd data={[breadcrumbLd(trail), faqLd(f.faq)]} />
      <Breadcrumbs trail={trail} />

      <div className="mt-6 grid grid-cols-1 items-start gap-8 lg:grid-cols-[1fr_1.15fr] lg:gap-12">
        <header>
          <h1 className="font-display text-3xl font-bold tracking-tight sm:text-[2.75rem] sm:leading-[1.1]">{f.h1}</h1>
          <p className="mt-4 text-lg text-muted">{f.intro}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <TrialButton variant="accent" className="h-12 px-6 text-base" />
            <LinkButton href="/preise" variant="secondary" className="h-12 px-6 text-base">Preise ansehen</LinkButton>
          </div>
        </header>
        <ScreenshotFrame shot={f.hero} sizes="(min-width: 1024px) 600px, 100vw" eager />
      </div>

      <div className="mt-12 divide-y divide-border border-t border-border">
        {f.sections.map((s) => (
          <section key={s.heading} className={s.shot ? "grid grid-cols-1 items-start gap-8 py-10 lg:grid-cols-2 lg:gap-12" : "py-10"}>
            <div className={s.shot ? "" : "grid grid-cols-1 gap-x-12 lg:grid-cols-2"}>
              <div>
                <h2 className="font-display text-2xl font-semibold">{s.heading}</h2>
                <p className="mt-3 leading-relaxed">{s.text}</p>
              </div>
              <ul className={`mt-5 flex flex-col gap-3 ${s.shot ? "" : "lg:mt-1"}`}>
                {s.points.map((t) => (
                  <li key={t} className="flex gap-2.5 text-[15px]"><Check size={18} aria-hidden className="mt-0.5 shrink-0 text-primary" /> <span>{t}</span></li>
                ))}
              </ul>
            </div>
            {s.shot ? <ScreenshotFrame shot={s.shot} sizes="(min-width: 1024px) 540px, 100vw" /> : null}
          </section>
        ))}
      </div>
      <DemoDataNote />

      <section aria-labelledby="gut-zu-wissen" className="mt-12 rounded-[var(--radius-card)] bg-surface-2 p-6">
        <h2 id="gut-zu-wissen" className="font-display text-xl font-semibold">Gut zu wissen</h2>
        <ul className="mt-3 flex list-disc flex-col gap-2 pl-5 text-[15px]">
          {f.limits.map((t) => <li key={t}>{t}</li>)}
        </ul>
      </section>

      <div className="mt-12">
        <FaqList items={f.faq} />
      </div>

      <nav aria-label="Weiterlesen" className="mt-12 border-t border-border pt-6">
        <h2 className="font-display text-xl font-semibold">Weiterlesen</h2>
        <ul className="mt-2 flex flex-col">
          {[
            ...related.map((p) => [`/funktionen/${p.slug}`, p.nav] as const),
            [`/wissen/${f.article.slug}`, f.article.label] as const,
            ["/funktionen", "Alle Funktionen mit Status"] as const,
          ].map(([href, label]) => (
            <li key={href}>
              <Link href={href} className="inline-flex min-h-11 items-center gap-1 font-semibold text-primary hover:underline">{label} <ArrowRight size={16} aria-hidden className="shrink-0" /></Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
