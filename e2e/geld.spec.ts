/** Gutscheinverkauf bis zum Tagesabschluss, fehlende Praxisdaten und die Prüfliste der Buchhaltung – in einer eigenen Praxis. */
import { expect, test } from "@playwright/test";
import { createOwnPractice, loginAndSetupTotp } from "./support";

test("Gutschein verkaufen: Beleg, Tagesabschluss; ohne Praxisanschrift gesperrt mit Weg zu den Einstellungen", async ({ browser }) => {
  const own = await createOwnPractice();
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await ctx.newPage();
    await loginAndSetupTotp(page, own.email);

    await own.asOrg((c) => c.query("update organizations set street = null where id = $1", [own.org]));
    await page.goto("/gutscheine/neu");
    await expect(page.getByText("Belege sind noch gesperrt.")).toBeVisible();
    await page.getByLabel("Betrag (€) *").fill("50,00");
    await page.getByRole("button", { name: "Verkaufen und Beleg erstellen" }).click();
    await expect(page.getByRole("alert").getByRole("link", { name: "Praxisdaten ergänzen" })).toHaveAttribute("href", "/einstellungen/praxis");

    await own.asOrg((c) => c.query("update organizations set street = 'Teststraße 1' where id = $1", [own.org]));
    await page.goto("/gutscheine/neu");
    await expect(page.getByText("Belege sind noch gesperrt.")).toHaveCount(0);
    await page.getByLabel("Betrag (€) *").fill("50,00");
    await page.getByRole("button", { name: "Verkaufen und Beleg erstellen" }).click();
    await page.waitForURL(/\/gutscheine\/[0-9a-f-]{36}/);
    await page.getByRole("link", { name: /GV/ }).first().click();
    await page.waitForURL(/\/rechnungen\//);
    await expect(page.getByText("Gutscheinverkauf").first()).toBeVisible();

    await page.goto("/kasse");
    await expect(page.getByText(/50,00\s€/).first()).toBeVisible();

    // unklare Übertragung an lexoffice: sichtbar in der Liste, am Beleg zu klären
    const id = await own.asOrg(async (c) => (await c.query("update invoices set accounting_state = 'unknown', accounting_started_at = now() where organization_id = $1 returning id", [own.org])).rows[0].id as string);
    await page.goto("/rechnungen");
    await page.getByText("Buchhaltung prüfen: 1 Beleg").click();
    await expect(page.getByRole("heading", { name: "Übertragung unklar" })).toBeVisible();
    await page.goto(`/rechnungen/${id}`);
    await page.getByRole("button", { name: "Ja, ist vorhanden" }).click();
    await expect(page.getByText(/An lexoffice übertragen am/)).toBeVisible();
  } finally {
    await ctx.close();
    await own.end();
  }
});
