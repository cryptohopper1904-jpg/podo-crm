import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, llmsText } from "../../llms.txt/route";
import { ARTICLES, relatedArticles } from "./articles";
import { COMPETITORS } from "./competitors";
import sitemap from "../../sitemap";
import { FEATURE_PAGES, GROUP_PAGES } from "./feature-pages";
import { FEATURE_GROUPS } from "./features";
import { softwareApplicationLd, webSiteLd } from "./json-ld";
import { PUBLIC_PLANS } from "./plans";
import { AKTE_PHONE, KALENDER_PHONE, PORTAL_PHONE, SHOTS } from "./screenshots";
import { CHANGELOG } from "@/content/changelog";
import { WHATS_NEW } from "./whats-new";
import { pageMeta } from "./site";

describe("Website: Titel und Beschreibungen", () => {
  it("pageMeta: Standard hängt die Marke an, `absolute` lässt den Titel unverändert (keine doppelte Marke)", () => {
    const normal = pageMeta({ title: "Preise", description: "x", path: "/preise" });
    expect(normal.title).toBe("Preise");
    expect(normal.openGraph.title).toBe("Preise · PodoHero");
    const abs = pageMeta({ title: "Praxissoftware wechseln: Umstieg auf PodoHero", description: "x", path: "/wechseln", absolute: true });
    expect(abs.title).toEqual({ absolute: "Praxissoftware wechseln: Umstieg auf PodoHero" });
    expect(abs.openGraph.title).toBe("Praxissoftware wechseln: Umstieg auf PodoHero");
    expect(abs.alternates.canonical).toBe("/wechseln");
  });

  it("Artikel: Beschreibung höchstens 160 Zeichen, Titel im Suchergebnis höchstens 65 Zeichen inkl. Marke", () => {
    for (const a of ARTICLES) {
      expect(a.description.length, a.slug).toBeLessThanOrEqual(160);
      expect(`${a.seoTitle ?? a.title} · PodoHero`.length, a.slug).toBeLessThanOrEqual(65);
    }
  });

  it("Artikel: „Kurz gesagt“ und mindestens drei Fragen je Artikel, ohne doppelte Fragen", () => {
    for (const a of ARTICLES) {
      expect(a.summary.length, a.slug).toBeGreaterThan(80);
      expect(a.faq?.length ?? 0, a.slug).toBeGreaterThanOrEqual(3);
      const qs = (a.faq ?? []).map(([q]) => q);
      expect(new Set(qs).size).toBe(qs.length);
    }
  });

  it("„Weitere Artikel“: gepflegte Verweise existieren, und jeder Artikel wird von mindestens zwei anderen verlinkt", () => {
    const inbound = new Map<string, number>();
    for (const a of ARTICLES) {
      for (const slug of a.related ?? []) expect(ARTICLES.some((x) => x.slug === slug && x.slug !== a.slug), `${a.slug} → ${slug}`).toBe(true);
      const more = relatedArticles(a);
      expect(more).toHaveLength(Math.min(3, ARTICLES.length - 1));
      expect(more.map((m) => m.slug)).not.toContain(a.slug);
      for (const m of more) inbound.set(m.slug, (inbound.get(m.slug) ?? 0) + 1);
    }
    for (const a of ARTICLES) expect(inbound.get(a.slug) ?? 0, a.slug).toBeGreaterThanOrEqual(2);
  });

  it("relatedArticles ohne gepflegte Verweise: gleiches Thema zuerst, dann die zuletzt geänderten", () => {
    const mk = (slug: string, topic: "Abrechnung" | "Hygiene", modified: string) => ({ ...ARTICLES[0], slug, topic, modified, related: undefined });
    const all = [mk("a", "Abrechnung", "2026-01-01"), mk("b", "Hygiene", "2026-06-01"), mk("c", "Abrechnung", "2026-02-01"), mk("d", "Hygiene", "2026-03-01")];
    expect(relatedArticles(all[0], 3, all).map((x) => x.slug)).toEqual(["c", "b", "d"]);
  });
});

describe("Website: Rechtsvorgaben in den Texten (R5/R6)", () => {
  const texts = [
    // Überschrift und Einleitung eines Bereichs stehen direkt untereinander und zählen als ein Text
    ...FEATURE_GROUPS.flatMap((g) => [`${g.title} – ${g.lead}`, ...g.items.map((i) => i.text)]),
    ...PUBLIC_PLANS.flatMap((p) => [p.therapists, p.note ?? ""]),
    ...softwareApplicationLd().featureList,
    ...Object.values(SHOTS).map((s) => s.caption),
    ...FEATURE_PAGES.flatMap((f) => [f.title, f.description, f.h1, f.intro, ...f.limits, ...f.faq.flat(), ...f.sections.flatMap((x) => [x.heading, x.text, ...x.points])]),
    ...WHATS_NEW.flatMap((m) => m.items.flatMap((i) => [i.title, i.text])),
    ...COMPETITORS.flatMap((c) => [...c.podoDifferent, ...c.rows.map((r) => r.podo)]),
  ];

  it("„Kasse“ als Funktion von PodoHero nie ohne TSE-Hinweis im selben Text", () => {
    const hits = texts.filter((t) => /\bKasse(nbuch(ung)?)?\b/.test(t) && !/Kasse vs\. privat|Krankenkasse/.test(t) && !/TSE/.test(t));
    expect(hits).toEqual([]);
  });

  it("kein „mit GKV-Abrechnung“ als Blickfang", () => {
    expect(texts.filter((t) => /mit GKV-Abrechnung|Kasse mit Z-Bon/.test(t))).toEqual([]);
    expect(FEATURE_GROUPS.find((g) => g.id === "verordnungen")?.title).toBe("GKV-Verordnungen & Abrechnungsvorbereitung");
  });
});

describe("Funktionsseiten", () => {
  it("Titel höchstens 65 Zeichen inkl. Marke, Beschreibung höchstens 160, mindestens drei eigene Fragen", () => {
    const questions = FEATURE_PAGES.flatMap((f) => f.faq.map(([q]) => q));
    expect(new Set(questions).size).toBe(questions.length);
    for (const f of FEATURE_PAGES) {
      expect(`${f.title} · PodoHero`.length, f.slug).toBeLessThanOrEqual(65);
      expect(f.description.length, f.slug).toBeLessThanOrEqual(160);
      expect(f.faq.length, f.slug).toBeGreaterThanOrEqual(3);
      expect(f.limits.length, f.slug).toBeGreaterThan(0);
    }
  });

  it("Verweise auf Artikel, andere Funktionsseiten und Bereiche existieren", () => {
    const slugs = FEATURE_PAGES.map((f) => f.slug);
    for (const f of FEATURE_PAGES) {
      expect(ARTICLES.some((a) => a.slug === f.article.slug), f.article.slug).toBe(true);
      for (const r of f.related) expect(slugs.includes(r) && r !== f.slug, `${f.slug} → ${r}`).toBe(true);
    }
    for (const [group, pages] of Object.entries(GROUP_PAGES)) {
      expect(FEATURE_GROUPS.some((g) => g.id === group), group).toBe(true);
      for (const p of pages) expect(slugs, group).toContain(p);
    }
    expect([...new Set(Object.values(GROUP_PAGES).flat())].sort()).toEqual([...slugs].sort());
  });

  it("GKV-Seite: Grenzen zu Prüfung, Abrechnungszentrum und § 302 stehen auf der Seite, „abrechnen“ nie als Überschrift", () => {
    const f = FEATURE_PAGES.find((x) => x.slug === "verordnungen")!;
    const text = JSON.stringify(f);
    expect(text).toContain("In Vorbereitung: Direktabrechnung nach § 302 SGB V.");
    expect(text).toContain("für Absetzungen übernehmen wir keine Gewähr");
    expect(text).toContain("eine feste Partneranbindung besteht noch nicht. Die Übermittlung nach § 302 SGB V übernimmt das Zentrum.");
    for (const p of FEATURE_PAGES) expect([p.h1, p.title, ...p.sections.map((x) => x.heading)].filter((h) => /abrechnen/i.test(h))).toEqual([]);
  });

  it("stehen in der Sitemap, ebenso „Was ist neu“", () => {
    const urls = sitemap().map((e) => new URL(e.url).pathname);
    for (const f of FEATURE_PAGES) expect(urls).toContain(`/funktionen/${f.slug}`);
    expect(urls).toContain("/was-ist-neu");
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe("Bildschirmfotos und „Was ist neu“", () => {
  // Maße aus dem Kopf einer verlustbehafteten WebP-Datei (VP8-Rahmen: je 14 Bit Breite und Höhe ab Byte 26)
  const webp = (src: string) => {
    const b = readFileSync(`public${src}`);
    expect(b.toString("latin1", 12, 16), src).toBe("VP8 ");
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff, bytes: b.length };
  };

  it("jede Bilddatei gibt es hell und dunkel mit den angegebenen Maßen, jedes Bild hat Alternativtext und Unterschrift", () => {
    for (const s of [...Object.values(SHOTS), KALENDER_PHONE, AKTE_PHONE, PORTAL_PHONE]) {
      for (const src of [s.src, s.darkSrc]) {
        const f = webp(src);
        expect([f.width, f.height], src).toEqual([s.width, s.height]);
        expect(f.bytes, src).toBeLessThan(125_000);
      }
      expect(s.alt.length, s.src).toBeGreaterThan(20);
      expect(s.caption.length, s.src).toBeGreaterThan(5);
    }
  });

  it("jede Neuerung stammt aus einem Changelog-Eintrag, der nicht nur für den Betreiber gedacht ist", () => {
    for (const i of WHATS_NEW.flatMap((m) => m.items)) {
      const entry = CHANGELOG.find((e) => e.id === i.source);
      expect(entry, i.source).toBeDefined();
      expect(entry?.audience, i.source).not.toBe("platform");
    }
  });
});

describe("llms.txt und WebSite-Schema", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("404, solange die Website nicht indexiert werden soll", async () => {
    vi.stubEnv("PUBLIC_SITE_INDEX", "");
    vi.stubEnv("PUBLIC_URL", "https://www.podo.example");
    const res = GET();
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("PodoHero");
  });

  it("mit PUBLIC_SITE_INDEX: Text mit absoluten Links auf Artikel und Vergleiche, ehrliche Hinweise zu GKV und TSE", async () => {
    vi.stubEnv("PUBLIC_SITE_INDEX", "true");
    vi.stubEnv("PUBLIC_URL", "https://www.podo.example");
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const text = await res.text();
    expect(text).toBe(llmsText());
    expect(text.startsWith("# PodoHero\n")).toBe(true);
    for (const a of ARTICLES) expect(text).toContain(`(https://www.podo.example/wissen/${a.slug})`);
    for (const f of FEATURE_PAGES) expect(text).toContain(`(https://www.podo.example/funktionen/${f.slug})`);
    for (const c of COMPETITORS) expect(text).toContain(`(https://www.podo.example/vergleich/${c.slug})`);
    expect(text).toContain("Die Kasse hat noch keine TSE");
    expect(text).toContain("Direktabrechnung nach § 302 SGB V ist in Vorbereitung");
    expect(text).toContain("(https://www.podo.example/kontakt)");
  });

  it("WebSite-Schema verweist auf die Organisation", () => {
    vi.stubEnv("PUBLIC_URL", "https://www.podo.example");
    expect(webSiteLd()).toMatchObject({ "@type": "WebSite", name: "PodoHero", url: "https://www.podo.example/", inLanguage: "de-DE", publisher: { "@id": "https://www.podo.example/#organization" } });
  });
});
