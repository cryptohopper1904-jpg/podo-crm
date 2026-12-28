/** Skript-Regel (CSP): Alle Seiten laufen mit Zufallskennung ohne Verstoß, eingeschleuste Skripte werden nicht ausgeführt. */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { STATIC_PAGES } from "../src/lib/csp";
import { loginDemoWithFreshTotp } from "./support";

const PUBLIC = ["/", "/funktionen", "/preise", "/kontakt", "/wissen", "/vergleich", "/app", "/datenschutz", "/login", "/login/passwort-vergessen", "/gibt-es-nicht", "/offline"];
const APP = ["/heute", "/kalender", "/kunden", "/verordnungen", "/rechnungen", "/kasse", "/auswertung", "/hygiene", "/posteingang", "/touren", "/team", "/einstellungen", "/einstellungen/sicherheit", "/neuigkeiten"];

/** Seiten öffnen und Verstöße gegen die Regel sammeln */
async function visit(page: Page, paths: string[]) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) problems.push(`${page.url()}: ${m.text().slice(0, 300)}`);
  });
  for (const path of paths) {
    const res = await page.goto(path);
    const csp = (await res!.allHeaders())["content-security-policy"] ?? "";
    if (!STATIC_PAGES.has(path)) {
      expect(csp, path).toMatch(/script-src 'self' 'nonce-/);
      expect(csp, path).not.toMatch(/script-src[^;]*unsafe/);
      // Next.js hat die Kennung übernommen: kein ausführbares Inline-Skript ohne Kennung (außer dem Theme-Skript mit Prüfsumme)
      const bare = await page.locator("script:not([src]):not([type='application/ld+json'])").evaluateAll((els) => els.filter((e) => !(e as HTMLScriptElement).nonce).length);
      expect(bare, path).toBeLessThanOrEqual(1);
    }
    // Theme-Skript lief, React hat die Seite übernommen
    await expect(page.locator("html"), path).toHaveAttribute("data-theme", /light|dark/);
    await expect.poll(() => page.evaluate(() => Object.keys(document.body).concat(...[...document.body.querySelectorAll("*")].slice(0, 200).map((e) => Object.keys(e))).some((k) => k.startsWith("__react"))), path).toBe(true);
  }
  expect(problems).toEqual([]);
}

test("Website und Anmeldung: Kennung, kein Verstoß", async ({ page }) => {
  await visit(page, PUBLIC);
});

test("App: Kennung, kein Verstoß; Fuß-Ansicht und eingeschleustes Skript", async ({ page }) => {
  test.setTimeout(120_000);
  await loginDemoWithFreshTotp(page);
  await visit(page, APP);
  const fired = await page.evaluate(async () => {
    const w = window as unknown as { __xss?: number };
    const d = document.createElement("div");
    d.innerHTML = `<img src="/nicht-da.png" onerror="window.__xss=1">`;
    document.body.append(d);
    const s = document.createElement("script");
    s.textContent = "window.__xss=2";
    document.body.append(s);
    await new Promise((r) => setTimeout(r, 1000));
    return w.__xss ?? 0;
  });
  expect(fired).toBe(0);
});

test("Beim Build fest erzeugte Seiten stehen alle in STATIC_PAGES", () => {
  test.skip(!!process.env.E2E_BASE_URL, "nur mit eigenem Build");
  const m = JSON.parse(readFileSync(".next/prerender-manifest.json", "utf8")) as { routes: Record<string, unknown>; dynamicRoutes: Record<string, unknown> };
  const pages = Object.keys(m.routes).filter((r) => !r.startsWith("/_") && !/\.[a-z]+$/.test(r));
  expect(pages.sort()).toEqual([...STATIC_PAGES].sort());
  expect(Object.keys(m.dynamicRoutes)).toEqual([]);
});
