/**
 * Einladung eines neuen Kontos: Startpasswort der Praxis → erst eigenes Passwort, dann Praxiszugriff; Ablehnen löscht das
 * nur dafür angelegte Konto; Fehlversuche eines Anschlusses.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { loginDemoWithFreshTotp } from "./support";

const run = Date.now().toString(36);
const START = "Startpasswort-Praxis-2026";
const OWN = "Mein-Eigenes-Passwort-2026";

test.describe.configure({ mode: "serial" });

let owner: Page;
test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext()).newPage();
  await loginDemoWithFreshTotp(owner);
});
test.afterAll(async () => {
  await owner.context().close();
});

async function invite(email: string) {
  await owner.goto("/einstellungen/team");
  await owner.getByLabel("Name", { exact: true }).fill(`Einladung ${run}`);
  await owner.getByLabel("E-Mail", { exact: true }).fill(email);
  await owner.locator("form", { has: owner.getByLabel("Startpasswort") }).getByLabel("Rolle").selectOption("reception");
  await owner.getByLabel("Startpasswort").fill(START);
  await owner.locator("form", { has: owner.getByLabel("Startpasswort") }).locator('button[type="submit"]').click();
  await expect(owner.getByText(/Einladung angelegt/)).toBeVisible();
}
async function login(browser: Browser, email: string, password: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Anmelden" }).click();
  return page;
}

test("Startpasswort: kein Praxiszugriff bis zum eigenen Passwort, danach aktiv", async ({ browser }) => {
  const email = `neu-${run}@example.org`;
  await invite(email);
  const page = await login(browser, email, START);
  await page.waitForURL(/\/login\/passwort-festlegen/);
  // direkte Wege in die Praxis enden wieder hier
  for (const p of ["/heute", "/kunden", "/login/2fa-einrichten"]) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/login\/passwort-festlegen/);
  }
  await page.goto("/login/einladungen");
  await expect(page.getByRole("button", { name: "Annehmen" })).toHaveCount(0);
  await page.getByRole("link", { name: "Eigenes Passwort festlegen" }).click();
  await page.waitForURL(/\/login\/passwort-festlegen/);
  // Startpasswort noch einmal: abgelehnt
  await page.getByLabel("Neues Passwort", { exact: true }).fill(START);
  await page.getByLabel("Neues Passwort wiederholen").fill(START);
  await page.getByRole("button", { name: "Passwort festlegen" }).click();
  await expect(page.getByText(/das Startpasswort kennt die Praxis/)).toBeVisible();
  await page.getByLabel("Neues Passwort", { exact: true }).fill(OWN);
  await page.getByLabel("Neues Passwort wiederholen").fill(OWN);
  await page.getByRole("button", { name: "Passwort festlegen" }).click();
  await page.waitForURL(/\/heute/);
  await page.context().close();
  // altes Startpasswort gilt nicht mehr, das eigene schon
  const old = await login(browser, email, START);
  await expect(old.getByText(/nicht korrekt|gesperrt/)).toBeVisible();
  await old.context().close();
  const again = await login(browser, email, OWN);
  await again.waitForURL(/\/heute/);
  await again.context().close();
});

test("Ablehnen mit dem Startpasswort löscht das nur dafür angelegte Konto", async ({ browser }) => {
  const email = `ablehnen-${run}@example.org`;
  await invite(email);
  const page = await login(browser, email, START);
  await page.waitForURL(/\/login\/passwort-festlegen/);
  await page.getByRole("link", { name: "Einladung ansehen oder ablehnen" }).click();
  await page.getByRole("button", { name: "Ablehnen" }).click();
  await expect(page.getByText(/Das dafür angelegte Konto wurde gelöscht/)).toBeVisible();
  await page.context().close();
  const again = await login(browser, email, START);
  await expect(again.getByText(/nicht korrekt|gesperrt/)).toBeVisible();
  await again.context().close();
});
