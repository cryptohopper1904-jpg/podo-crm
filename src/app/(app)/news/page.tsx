import Link from "next/link";
import { desc, eq, sql } from "drizzle-orm";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Empty, PageHeader, cx } from "@/components/ui";
import { db } from "@/db";
import { newsItems } from "@/db/schema";
import { requireAuth } from "@/lib/auth/session";
import { filterNewsForOrg } from "@/lib/features";
import { dateDe } from "@/lib/format";
import { isRelevantNews } from "@/lib/news-relevance";
import { isPodiatrySourceName, NEWS_CATEGORIES } from "@/lib/news-sources";
import { refreshNewsAction } from "./actions";

export const metadata = { title: "Fachnews für Podolog:innen" };

export default async function NewsPage(props: PageProps<"/news">) {
  const auth = await requireAuth();
  const sp = await props.searchParams;
  const category = typeof sp.kategorie === "string" && (NEWS_CATEGORIES as readonly string[]).includes(sp.kategorie) ? sp.kategorie : "";
  const all = await db
    .select()
    .from(newsItems)
    .where(category ? eq(newsItems.category, category) : undefined)
    .orderBy(desc(sql`coalesce(${newsItems.publishedAt}, ${newsItems.fetchedAt})`))
    .limit(200);
  // Sicherheitsnetz: Altbestände ohne Podologie-Bezug ausblenden, bis der nächste Abruf sie entfernt.
  const relevant = all.filter((n) => isRelevantNews(`${n.title} ${n.summary ?? ""}`, isPodiatrySourceName(n.source)));
  const rows = filterNewsForOrg(auth.organization, relevant).slice(0, 100); // GKV-/Heilmittel-Meldungen bei „nur Privat“ ausblenden
  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Fachnews für Podolog:innen"
        subtitle="Nur Meldungen mit Podologie-Bezug: Heilmittel & Abrechnung, Fußgesundheit, Techniken und Fortbildung"
        actions={auth.can("settings.manage") ? <ActionForm action={refreshNewsAction} submit="Jetzt aktualisieren" className="flex items-center gap-2">{null}</ActionForm> : undefined}
      />
      <nav aria-label="Kategorien" className="mb-4 flex flex-wrap gap-1.5">
        {["", ...NEWS_CATEGORIES].map((c) => (
          <Link
            key={c || "alle"}
            href={c ? `/news?kategorie=${encodeURIComponent(c)}` : "/news"}
            className={cx("rounded-full border px-3 py-1.5 text-sm font-semibold", c === category ? "border-primary bg-primary-soft text-primary-soft-text" : "border-border bg-surface hover:bg-surface-2")}
          >
            {c || "Alle"}
          </Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <Empty title={category ? `Keine Podologie-Meldungen in „${category}“` : "Noch keine Podologie-Meldungen"}>
          Mit „Jetzt aktualisieren“ werden Fachverband, Fachzeitschrift und gefilterte Nachrichtenquellen abgerufen. Angezeigt werden nur Meldungen mit Bezug zur Podologie.
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((n) => (
            <Card key={n.id}>
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                <Badge tone="info">{n.category}</Badge>
                {n.sponsored ? <Badge tone="warn">Anzeige</Badge> : null}
                <span>{n.source}</span>
                <span>· {dateDe(n.publishedAt ?? n.fetchedAt)}</span>
              </div>
              <a href={n.url} target="_blank" rel="noreferrer noopener" className="font-display text-lg font-semibold hover:underline">{n.title}</a>
              {n.summary ? <p className="mt-1 text-[15px] text-muted">{n.summary}</p> : null}
            </Card>
          ))}
        </div>
      )}
      <p className="mt-6 text-xs text-muted">
        Quellen: Verband Deutscher Podologen, Fachzeitschrift PODOLOGIE, Google News (Podologie-Suchen), G-BA, Deutsches Ärzteblatt, diabetes-news – allgemeine Quellen nur gefiltert nach Podologie-Bezug.
        Angezeigt werden Titel, kurzer Anriss und Quelle; Zusammenfassungen sind automatisch erstellt und können Fehler enthalten – maßgeblich ist die verlinkte Originalquelle.
      </p>
    </div>
  );
}
