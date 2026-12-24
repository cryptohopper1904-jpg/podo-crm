/** Artikel gegen die Regeln im Code abgleichen (Preise, Mengen, Zuzahlung) und Verweise prüfen. Fachliche Quelle: docs/GKV.md. */
import { describe, expect, it } from "vitest";
import { copaymentFlatCents, DIAGNOSIS_GROUPS } from "@/lib/rules/prescription";
import { priceFor } from "@/lib/rules/podologie-verguetung";
import { articleBySlug, ARTICLES, type Article } from "./articles";
import { FEATURE_PAGES } from "./feature-pages";

const get = (slug: string) => articleBySlug(slug)!;
const texts = (a: Article) => [a.title, a.description, a.summary, a.intro, ...(a.faq ?? []).flat(), ...a.sections.flatMap((s) => [s.heading, ...(s.paragraphs ?? []), ...(s.list ?? []), ...(s.after ?? [])]), ...(a.print ? [a.print.note, ...a.print.groups.flatMap((g) => g.items)] : [])];
const euro = (cents: number) => (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 });

describe("Wissensartikel: Fachangaben stimmen mit den Regeln im Code überein", () => {
  it("Nagelspange: Preise und Höchstmengen", () => {
    const a = get("nagelkorrekturspange-verordnen-und-abrechnen");
    const all = texts(a).join("\n");
    for (const p of ["78100", "78110", "78610", "78620", "78510", "78520", "78530"]) {
      const line = a.sections.flatMap((s) => s.list ?? []).find((l) => l.startsWith(p));
      expect(line, p).toContain(`${euro(priceFor(p, a.modified)!.cents)} €`);
    }
    // Anlage 1c zum Podologie-Vertrag, Teil 1 I.1 und Teil 2 I.3 (Leistungsbeschreibung vom 01.07.2025)
    expect(all).toMatch(/78110 Erstbefundung klein: [^\n]*Regelfall/);
    expect(all).toMatch(/78100 Erstbefundung groß: [^\n]*nur bei Bedarf[^\n]*einmal je Person im Kalenderjahr/);
    expect(all).toMatch(/78510 [^\n]*UI2, sonst nur im begründeten und dokumentierten Ausnahmefall/);
    expect(all).toContain("rechnen Sie eine Kontrolle ab statt einer Nachregulierung");
    expect(all).toContain(`höchstens ${DIAGNOSIS_GROUPS.UI1.maxUnitsPerPrescription} bei UI1, höchstens ${DIAGNOSIS_GROUPS.UI2.maxUnitsPerPrescription} bei UI2`);
  });

  it("Zuzahlung: Beträge, Stichtag und Rechenbeispiel", () => {
    const all = texts(get("zuzahlung-heilmittel-2027-podologie")).join("\n");
    expect(copaymentFlatCents("2026-12-29")).toBe(1000);
    expect(copaymentFlatCents("2027-01-04")).toBe(1500);
    const price = priceFor("78020", "2027-01-04")!;
    expect(all).toContain(`${euro(price.cents)} `);
    expect(all).toContain(`${euro(price.copayCents!)} `);
    const share = 6 * priceFor("78020", "2027-01-04")!.copayCents!;
    expect(all).toContain(`${euro(share)} Euro, dazu 15 Euro`);
    expect(all).toContain(`zusammen ${euro(share + 1500)} Euro`);
    expect(all).toContain(`wären es ${euro(share + 1000)} Euro`);
  });

  it("TI: Frist 1. Oktober 2027, kein Eindruck eines zertifizierten TI-Produkts", () => {
    const all = texts(get("ti-anbindung-podologie")).join("\n");
    expect(all).toContain("bis zum 1. Oktober 2027");
    expect(all).toContain("PodoHero ist kein zugelassenes TI-Produkt");
    expect(all).toMatch(/noch nicht mit einer echten TI-Umgebung getestet/);
  });

  it("Blankoverordnung: Vertrag nach § 125a genannt, keine falsche Aussage zur Unterbrechung", () => {
    const all = texts(get("verordnung-df-nf-qf-praxissoftware")).join("\n");
    expect(all).toContain("§ 125a");
    expect(all).toContain("12 Kalenderwochen");
    expect(all).not.toMatch(/Unterbrechungen machen/);
  });
});

describe("Wissensartikel: Verweise und Rechtsvorgaben", () => {
  it("interne Links führen auf vorhandene Seiten, externe nur über https", () => {
    const pages = new Set(["/funktionen", "/preise", "/sicherheit", "/wissen", "/kontakt", ...FEATURE_PAGES.map((f) => `/funktionen/${f.slug}`), ...ARTICLES.map((a) => `/wissen/${a.slug}`)]);
    for (const a of ARTICLES) {
      const hrefs = [...a.sections.flatMap((s) => (s.links ?? []).map((l) => l.href)), ...(a.feature ? [a.feature.href] : [])];
      for (const h of hrefs) {
        if (h.startsWith("https://")) continue;
        // Bereiche mit eigener Detailseite werden direkt verlinkt, nicht über einen Anker auf /funktionen
        expect(h, a.slug).not.toMatch(/#(verordnungen|praxis|hygiene)$/);
        expect(pages.has(h.replace(/#.*/, "")), `${a.slug} → ${h}`).toBe(true);
      }
      for (const s of a.sources) expect(s.url, a.slug).toMatch(/^https:\/\//);
      expect(new Set(a.sources.map((s) => s.url)).size, a.slug).toBe(a.sources.length); // React-Schlüssel
    }
  });

  it("„Kasse“ als Funktion von PodoHero nie ohne TSE-Hinweis, kein „mit GKV-Abrechnung“", () => {
    const own = ARTICLES.flatMap((a) => a.sections.filter((s) => /PodoHero/.test(s.heading)).flatMap((s) => [...(s.paragraphs ?? []), ...(s.after ?? [])]));
    expect(own.length).toBeGreaterThan(5);
    expect(own.filter((t) => /\bKassen(buch|führung)|\bKasse\b/.test(t) && !/TSE/.test(t))).toEqual([]);
    expect(ARTICLES.flatMap(texts).filter((t) => /mit GKV-Abrechnung/.test(t))).toEqual([]);
  });

  it("Hygieneplan: druckbare Checkliste und Rahmenhygienepläne", () => {
    const a = get("hygieneplan-podologie-checkliste");
    const items = a.print!.groups.flatMap((g) => g.items);
    expect(items.length).toBeGreaterThan(15);
    expect(new Set(items).size).toBe(items.length);
    expect(a.sections.flatMap((s) => s.links ?? []).filter((l) => /Rahmenhygieneplan/.test(l.label))).toHaveLength(3);
  });
});
