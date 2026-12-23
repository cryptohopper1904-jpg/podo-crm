/** Öffentliche Website: Sprungziele direkt unter der klebenden Kopfzeile, fester Testknopf am Handy. */
import { expect, test, type Page } from "@playwright/test";

const bar = (page: Page) => page.locator("[data-trial-bar]");
const hero = (page: Page) => page.locator("section", { has: page.locator("#hero-title") }).getByRole("link", { name: /testen|Test/i });

test("Sprungziele liegen unter der Kopfzeile, ohne doppelten Abstand", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [path, id] of [["/", "tag"], ["/funktionen", ""], ["/preise", "vorlaeufig"]] as const) {
      await page.goto(path);
      const target = id || (await page.locator('main a[href^="#"]').nth(1).getAttribute("href"))!.slice(1);
      await page.locator(`main a[href="#${target}"]`).first().click();
      const gap = () => page.evaluate((t) => document.getElementById(t)!.getBoundingClientRect().top - document.querySelector("header")!.getBoundingClientRect().bottom, target);
      const atEnd = () => page.evaluate(() => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2);
      await expect.poll(gap, `${path}#${target} ${width}px`).toBeGreaterThanOrEqual(0);
      if (!(await atEnd())) await expect.poll(gap, `${path}#${target} ${width}px`).toBeLessThanOrEqual(40);
    }
  }
});

test("Startseite am Handy: feste Leiste erst, wenn der Testknopf im Kopfbereich aus dem Bild ist", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(hero(page)).toBeInViewport();
  await expect(bar(page)).toBeHidden();
  await page.evaluate(() => window.scrollTo(0, 1500));
  await expect(bar(page)).toBeVisible();
  await expect(bar(page)).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(bar(page)).toBeHidden();
  // Seite ohne Testknopf im Kopfbereich, auch nach Wechsel in der App: Leiste sofort da
  await page.goto("/funktionen");
  await expect(bar(page)).toBeInViewport({ ratio: 1 });
});

test("Sehr niedrige Höhe: Leiste steht am Seitenende statt fest im Bild", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 360 });
  for (const path of ["/", "/funktionen"]) {
    await page.goto(path);
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect(bar(page), path).toBeVisible();
    await expect(bar(page), path).not.toBeInViewport();
    expect(await bar(page).evaluate((el) => getComputedStyle(el).position), path).toBe("static");
  }
});

test("Ohne JavaScript: Testknopf im Kopfbereich und feste Leiste sind da", async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(hero(page)).toBeVisible();
  await expect(bar(page)).toBeInViewport({ ratio: 1 });
  await expect(bar(page).getByRole("link")).toHaveAttribute("href", /.+/);
  await ctx.close();
});
