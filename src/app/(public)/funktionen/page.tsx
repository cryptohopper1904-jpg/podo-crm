import Link from "next/link";
import { ArrowRight, Check, Clock, FlaskConical } from "lucide-react";
import { LinkButton } from "@/components/ui";
import { Breadcrumbs } from "../_content/faq-list";
import { featurePageBySlug, GROUP_PAGES } from "../_content/feature-pages";
import { FEATURE_GROUPS, STATUS_LABEL, VISIBLE_ITEMS, type FeatureGroup, type FeatureStatus } from "../_content/features";
import { breadcrumbLd, JsonLd } from "../_content/json-ld";
import { DemoDataNote, ScreenshotFrame } from "../_content/screenshot-frame";
import { FEATURE_SHOTS } from "../_content/screenshots";
import { pageMeta } from "../_content/site";
import { TrialButton } from "../_content/trial-cta";

export const metadata = pageMeta({
  title: "Funktionen: Terminplanung, Doku, Rechnungen, GKV-Verordnungen",
  description:
    "Alle Funktionen von PodoHero mit Bildschirmfotos: Termine, Doku am iPad, GKV-Verordnungen, Rechnungen, Kassenbuch (TSE in Vorbereitung), Hygiene – mit Status.",
  path: "/funktionen",
});

function StatusIcon({ status = "live" }: { status?: FeatureStatus }) {
  if (status === "test") return <FlaskConical size={18} aria-hidden className="mt-0.5 shrink-0 text-info-soft-text" />;
  if (status === "planned") return <Clock size={18} aria-hidden className="mt-0.5 shrink-0 text-muted" />;
  return <Check size={18} aria-hidden className="mt-0.5 shrink-0 text-primary" />;
}

/** Reihenfolge wie im Praxisalltag: Termin, Behandlung, Akte, Verordnung, Rechnung */
const ORDER = ["termine", "doku", "akte", "verordnungen", "rechnungen", "kommunikation", "praxis"];
const GROUPS = [...FEATURE_GROUPS].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

/** Passende Ratgeber je Bereich */
const BACKGROUND: Record<string, readonly (readonly [string, string])[]> = {
  verordnungen: [["/wissen/verordnung-df-nf-qf-praxissoftware", "Verordnung DF, NF, QF: was Software prüfen sollte"]],
  rechnungen: [
    ["/wissen/umsatzsteuer-podologie-paragraf-4-nr-14-ustg", "Umsatzsteuer in der Podologie"],
    ["/wissen/sammelrechnung-und-quittung-podologie", "Sammelrechnung und Quittung"],
  ],
  praxis: [
    ["/wissen/hygieneplan-podologie-checkliste", "Hygieneplan: Checkliste"],
    ["/wissen/hausbesuche-und-pflegeheime-organisieren", "Hausbesuche organisieren"],
  ],
};

function Items({ items }: { items: FeatureGroup["items"] }) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((it) => (
        <li key={it.text} className="flex gap-2.5 text-[15px]">
          <StatusIcon status={it.status} />
          <span>
            {it.text}
            {it.status && it.status !== "live" ? <span className="sr-only"> ({STATUS_LABEL[it.status]})</span> : null}
            {it.status === "planned" ? <span className="ml-2 text-xs font-semibold text-muted" aria-hidden>in Vorbereitung</span> : null}
            {it.status === "test" ? <span className="ml-2 text-xs font-semibold text-info-soft-text" aria-hidden>Testmodus</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Sofort sichtbar: die ersten Punkte und alles, was noch in Vorbereitung ist (Einschränkungen nie nur im Aufklapper) */
function split(items: FeatureGroup["items"]) {
  const visible = items.filter((it, i) => i < VISIBLE_ITEMS || it.status === "planned");
  return { visible, more: items.filter((it) => !visible.includes(it)) };
}

export default function FeaturesPage() {
  const trail = [{ name: "Funktionen", path: "/funktionen" }];
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <JsonLd data={breadcrumbLd(trail)} />
      <Breadcrumbs trail={trail} />
      <header className="mt-6 max-w-3xl">
        <h1 className="font-display text-4xl font-bold tracking-tight sm:text-5xl">Funktionen</h1>
        <p className="mt-4 text-lg text-muted">
          Was PodoHero heute kann, mit Bildschirmfotos. Was im Testmodus läuft oder noch in Vorbereitung ist, steht dabei.
        </p>
      </header>

      <nav aria-label="Bereiche" className="mt-8 flex flex-wrap gap-2">
        {GROUPS.map((g) => (
          <a key={g.id} href={`#${g.id}`} className="inline-flex min-h-11 items-center rounded-full border border-border bg-surface px-4 text-sm font-semibold hover:border-primary">
            {g.title}
          </a>
        ))}
      </nav>
      <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted" aria-label="Legende">
        <li className="flex gap-1.5"><StatusIcon /> {STATUS_LABEL.live}</li>
        <li className="flex gap-1.5"><StatusIcon status="test" /> {STATUS_LABEL.test}</li>
        <li className="flex gap-1.5"><StatusIcon status="planned" /> {STATUS_LABEL.planned}</li>
      </ul>

      <div className="mt-4 divide-y divide-border">
        {GROUPS.map((g, gi) => {
          const [first, ...rest] = FEATURE_SHOTS[g.id] ?? [];
          const { visible, more } = split(g.items);
          const pages = (GROUP_PAGES[g.id] ?? []).map(featurePageBySlug).filter((p) => !!p);
          return (
            <section key={g.id} id={g.id} aria-labelledby={`${g.id}-t`} className="scroll-mt-20 py-12">
              <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-2 lg:gap-12">
                <div className={gi % 2 ? "lg:order-2" : ""}>
                  <h2 id={`${g.id}-t`} className="font-display text-2xl font-semibold sm:text-3xl">{g.title}</h2>
                  <p className="mt-2 text-muted">{g.lead}</p>
                  <div className="mt-5"><Items items={visible} /></div>
                  {more.length ? (
                    <details className="group mt-3">
                      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center font-semibold text-primary hover:underline [&::-webkit-details-marker]:hidden">
                        <span aria-hidden className="mr-2 inline-block transition-transform group-open:rotate-90">›</span>
                        {more.length === 1 ? "1 weiterer Punkt" : `${more.length} weitere Punkte`}<span className="sr-only"> zu {g.title}</span>
                      </summary>
                      <div className="mt-2"><Items items={more} /></div>
                    </details>
                  ) : null}
                  {pages.map((p) => (
                    <p key={p.slug} className="mt-1">
                      <Link href={`/funktionen/${p.slug}`} className="inline-flex min-h-11 items-center gap-1 font-semibold text-primary hover:underline">{p.nav} im Detail <ArrowRight size={16} aria-hidden /></Link>
                    </p>
                  ))}
                  {BACKGROUND[g.id] ? (
                    <p className="mt-2 text-sm text-muted">
                      Hintergrund:{" "}
                      {BACKGROUND[g.id].map(([href, label], i) => (
                        <span key={href}>{i ? " · " : ""}<Link href={href} className="font-medium text-primary underline-offset-2 hover:underline">{label}</Link></span>
                      ))}
                    </p>
                  ) : null}
                </div>
                {first ? (
                  <div className={gi % 2 ? "lg:order-1" : ""}>
                    <ScreenshotFrame shot={first} sizes="(min-width: 1024px) 540px, 100vw" />
                    {rest.length ? (
                      <div className="mt-6 grid grid-cols-2 items-start gap-4">
                        {rest.map((shot) => {
                          // einzelnes oder sehr breites Bild über beide Spalten, sonst unlesbar klein
                          const full = rest.length === 1 || shot.width / shot.height > 3;
                          return <ScreenshotFrame key={shot.src} shot={shot} className={full ? "col-span-2" : undefined} sizes={full ? "(min-width: 1024px) 540px, 100vw" : "(min-width: 1024px) 260px, 50vw"} />;
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
      <DemoDataNote className="mt-4" />

      <section className="mt-12 rounded-[var(--radius-card)] border border-border bg-surface-2 p-6">
        <h2 className="font-display text-xl font-semibold">Was „Testmodus“ bedeutet</h2>
        <p className="mt-2 text-[15px] text-muted">
          Schnittstellen zu Diensten wie Kartenzahlung, Buchhaltung, SMS, WhatsApp oder KI sind fertig eingebaut, senden aber keine Daten, solange
          kein Vertrag mit dem Anbieter hinterlegt ist. Wir nutzen Ihre Daten nicht zum KI-Training. KI-Funktionen sind standardmäßig aus; Sie wählen den Anbieter selbst und bestätigen AVV und Geheimhaltung. KI-Ergebnisse sind Dokumentationshilfen, keine Diagnose.
        </p>
      </section>

      <div className="mt-12 flex flex-wrap gap-3">
        <TrialButton variant="accent" className="h-12 px-6 text-base" label="Kostenlos testen" />
        <LinkButton href="/preise" variant="secondary" className="h-12 px-6 text-base">Preise ansehen</LinkButton>
      </div>
    </div>
  );
}
