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

test("Unbekannte Adresse: 404 mit Weg zur Startseite, geschützte Seite: Anmeldung", async ({ page, request }) => {
  const res = await page.goto("/gibt-es-nicht");
  expect(res?.status()).toBe(404);
  await expect(page).toHaveURL(/\/gibt-es-nicht$/);
  await expect(page.getByRole("link", { name: "Zur Startseite" })).toBeVisible();
  for (const p of ["/kunden", "/plattform/vertrieb", "/rechnungen/00000000-0000-4000-8000-000000000000"]) {
    const r = await request.get(p, { maxRedirects: 0 });
    expect(r.status(), p).toBe(307);
    expect(r.headers().location, p).toContain("/login");
  }
});

test("Hygiene-Checkliste: im Druck nur die Checkliste, auch bei dunkler Ansicht schwarz auf weiß", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/wissen/hygieneplan-podologie-checkliste");
  await expect(page.getByRole("button", { name: "Checkliste drucken" })).toBeVisible();
  await page.emulateMedia({ media: "print", colorScheme: "dark" });
  const sheet = page.locator(".print-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.getByRole("button", { name: "Checkliste drucken" })).toBeHidden();
  for (const sel of ["header", "footer", "aside", "h1", "#kurz-gesagt", "#quellen", "[data-trial-bar]"]) await expect(page.locator(sel).first(), sel).toBeHidden();
  expect(await sheet.locator("li").first().evaluate((el) => getComputedStyle(el).color)).toBe("rgb(0, 0, 0)");
});

test("„Zurück“ auf der Website lädt nicht neu; nach einem Besuch der App schon", async ({ page }) => {
  await page.goto("/funktionen");
  const loads = () => page.evaluate(() => Number(sessionStorage.getItem("n") ?? 0));
  await page.addInitScript(() => sessionStorage.setItem("n", String(Number(sessionStorage.getItem("n") ?? 0) + 1)));
  await page.reload();
  const before = await loads();
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await page.waitForTimeout(500);
  expect(await loads()).toBe(before);
  await page.evaluate(() => {
    history.pushState(null, "", "/heute");
    history.replaceState(null, "", "/funktionen");
  });
  await Promise.all([page.waitForEvent("load"), page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })))]);
  expect(await loads()).toBe(before + 1);
});

test("Bildschirmfotos: geladen wird nur die Fassung zum Theme, hell oder dunkel", async ({ browser }) => {
  for (const [colorScheme, width] of [["light", 1280], ["dark", 1280], ["light", 390], ["dark", 390]] as const) {
    const context = await browser.newContext({ colorScheme, viewport: { width, height: 800 } });
    const page = await context.newPage();
    const loaded = new Set<string>();
    page.on("request", (r) => {
      const name = /screenshots%2F([\w-]+)\.webp/.exec(r.url())?.[1];
      if (name) loaded.add(name);
    });
    for (const path of ["/", "/app", "/wechseln"]) {
      loaded.clear();
      await page.goto(path, { waitUntil: "networkidle" });
      expect(loaded.size, `${path} ${colorScheme}`).toBeGreaterThan(0);
      expect([...loaded].filter((n) => n.endsWith("-dunkel") !== (colorScheme === "dark")), `${path} ${colorScheme}`).toEqual([]);
      // Startbild: nur die Ausschnitte zur Breite (Handy oder Desktop), vorab geladen
      if (path === "/") expect([...loaded].some((n) => n.startsWith("kalender-smartphone")), `${colorScheme} ${width}`).toBe(width < 640);
    }
    await context.close();
  }
});
