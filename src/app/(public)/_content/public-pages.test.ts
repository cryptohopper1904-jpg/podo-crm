/** Titel und Beschreibung ALLER öffentlichen Seiten (aus den Seitendateien gelesen) sowie noindex auf /login und /aktion. */
import path from "node:path";
import type { Metadata } from "next";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { appRoutes, ROOT } from "@/security/app-files";
import { ARTICLES } from "./articles";
import { COMPETITORS } from "./competitors";
import { FEATURE_PAGES } from "./feature-pages";

vi.mock("server-only", () => ({}));

type Mod = { metadata?: Metadata; generateMetadata?: (p: { params: Promise<Record<string, string>> }) => Promise<Metadata> };
type Entry = { path: string; title: string; description: string };

/** Alle Werte der dynamischen Seiten – neue dynamische Seite unter (public) → hier ergänzen (sonst schlägt der Test fehl) */
const PARAMS: Record<string, { key: string; values: string[] }> = {
  "wissen/[slug]": { key: "slug", values: ARTICLES.map((a) => a.slug) },
  "funktionen/[slug]": { key: "slug", values: FEATURE_PAGES.map((f) => f.slug) },
  "vergleich/[anbieter]": { key: "anbieter", values: COMPETITORS.map((c) => c.slug) },
};

const load = (file: string) => import(/* @vite-ignore */ path.join(ROOT, file)) as Promise<Mod>;

/** Titel im Suchergebnis: mit Anhang der Marke, außer bei `absolute` */
function entry(p: string, m: Metadata): Entry {
  const t = m.title;
  const title = typeof t === "string" ? `${t} · PodoHero` : t && typeof t === "object" && "absolute" in t ? (t.absolute ?? "") : "";
  return { path: p, title, description: m.description ?? "" };
}

describe("Öffentliche Seiten: Suchergebnis", () => {
  const files = appRoutes().filter((r) => r.kind === "page" && r.file.startsWith("src/app/(public)/")).map((r) => r.file);
  const entries: Entry[] = [];

  beforeAll(async () => {
    for (const file of files) {
      const dir = file.replace("src/app/(public)/", "").replace(/\/?page\.tsx$/, "");
      if (dir === "aktion/[code]") continue; // noindex, kommt in keinem Suchergebnis vor (Test unten)
      const mod = await load(file);
      if (!dir.includes("[")) {
        expect(mod.metadata, `${file}: metadata`).toBeDefined();
        entries.push(entry(`/${dir}`, mod.metadata!));
        continue;
      }
      const spec = PARAMS[dir];
      expect(spec, `${dir}: Werte in PARAMS ergänzen`).toBeDefined();
      for (const v of spec.values) entries.push(entry(`/${dir.replace(/\[.*\]/, v)}`, await mod.generateMetadata!({ params: Promise.resolve({ [spec.key]: v }) })));
    }
  }, 60_000);

  it("Titel höchstens 65 Zeichen inkl. Marke, Beschreibung höchstens 160, beides überall vorhanden", () => {
    expect(entries.length).toBeGreaterThanOrEqual(files.length); // alle festen Seiten plus die Werte der dynamischen
    expect(entries.filter((e) => !e.title || !e.description)).toEqual([]);
    expect(entries.filter((e) => e.title.length > 65).map((e) => `${e.path}: ${e.title.length} – ${e.title}`)).toEqual([]);
    expect(entries.filter((e) => e.description.length > 160).map((e) => `${e.path}: ${e.description.length}`)).toEqual([]);
  });

  it("jeder Titel und jede Beschreibung kommt nur einmal vor", () => {
    for (const k of ["title", "description"] as const) expect(new Set(entries.map((e) => e[k])).size).toBe(entries.length);
  });

  it("/funktionen nennt „Podologie“ im Titel", () => {
    expect(entries.find((e) => e.path === "/funktionen")?.title).toMatch(/Podologie/);
  });

  it("/login und /aktion tragen noindex (robots.txt sperrt sie deshalb nicht)", async () => {
    expect((await load("src/app/(auth)/layout.tsx")).metadata?.robots).toEqual({ index: false, follow: false });
    for (const r of appRoutes().filter((x) => x.kind === "page" && x.file.startsWith("src/app/(auth)/")))
      expect((await load(r.file)).metadata?.robots, r.file).toBeUndefined(); // überschreibt das Layout nicht
    expect((await load("src/app/(public)/aktion/[code]/page.tsx")).metadata?.robots).toEqual({ index: false, follow: false });
  }, 60_000);
});
