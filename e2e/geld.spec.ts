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
    await page.goto("/heute");
    await expect(page.getByText("Belege sind noch gesperrt.")).toBeVisible();
    await page.goto("/gutscheine/neu");
    await expect(page.getByText("Belege sind noch gesperrt.")).toBeVisible();
    await page.getByLabel("Betrag (€) *").fill("50,00");
    await page.getByRole("button", { name: "Verkaufen und Beleg erstellen" }).click();
    await expect(page.getByRole("alert").getByRole("link", { name: "Praxisdaten ergänzen" })).toHaveAttribute("href", "/einstellungen/praxis#anschrift");
    // Rechnungsformular: Der Knopf nennt den Grund, statt erst beim Absenden zu scheitern
    await page.goto("/rechnungen/neu");
    await expect(page.locator("#ausstellen-grund")).toContainText("Pflichtangaben deiner Praxis (Straße)");
    // fehlt nur die Steuernummer, öffnet der Link den eingeklappten Abschnitt
    await own.asOrg((c) => c.query("update organizations set street = 'Teststraße 1', tax_number = null, vat_id = null where id = $1", [own.org]));
    await page.goto("/heute");
    await page.getByRole("link", { name: "Steuernummer ergänzen" }).click();
    await expect(page.getByLabel("Steuernummer", { exact: true })).toBeVisible();

    await own.asOrg((c) => c.query("update organizations set street = 'Teststraße 1', tax_number = '12/345/67890' where id = $1", [own.org]));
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

    // Storno eines mit Gutschein bezahlten Belegs: Die Erstattung ist schon auf den Gutschein eingestellt
    const storno = await own.asOrg(async (c) => {
      const v = (await c.query("insert into vouchers (organization_id, code, issued_at, valid_until, amount_cents, origin) values ($1, 'GTEST-1', current_date, current_date + 365, 3000, 'gift') returning id", [own.org])).rows[0].id;
      const line = "insert into invoice_lines (organization_id, invoice_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1, $2, 'Behandlung', $3, $3, 0, 1)";
      const add = async (kind: string, cents: number, cancels: string | null) => {
        const id = (await c.query("insert into invoices (organization_id, status, kind, cancels_invoice_id) values ($1, 'draft', $2, $3) returning id", [own.org, kind, cancels])).rows[0].id as string;
        await c.query(line, [own.org, id, cents]);
        await c.query("update invoices set status = 'issued', number = $2, issued_at = current_date, total_cents = $3, net_cents = $3 where id = $1", [id, `TEST-${kind}`, cents]);
        return id;
      };
      const orig = await add("invoice", 5000, null);
      await c.query("insert into payments (organization_id, invoice_id, method, amount_cents, voucher_id) values ($1, $2, 'voucher', 3000, $3)", [own.org, orig, v]);
      await c.query("insert into payments (organization_id, invoice_id, method, amount_cents) values ($1, $2, 'transfer', 2000)", [own.org, orig]);
      await c.query("update invoices set status = 'cancelled', paid_cents = 5000 where id = $1", [orig]);
      return add("credit_note", -5000, orig);
    });
    await page.goto(`/rechnungen/${storno}`);
    await page.getByRole("button", { name: "Erstattung erfassen" }).click();
    await expect(page.getByText("Dieser Teil geht auf den Gutschein zurück, nicht bar oder per Karte.")).toBeVisible();
    await expect(page.getByLabel("Gutscheincode")).toHaveValue("GTEST-1");
    await expect(page.getByLabel("Betrag (€)").first()).toHaveValue("30,00");
    await expect(page.getByLabel("Betrag (€)").nth(1)).toHaveValue("20,00");
    await page.getByRole("button", { name: "Buchen" }).click();
    await expect(page.getByRole("button", { name: "Erstattung erfassen" })).toHaveCount(0);

    // unklare Übertragung an lexoffice: sichtbar in der Liste, am Beleg zu klären
    const id = await own.asOrg(async (c) => (await c.query("update invoices set accounting_state = 'unknown', accounting_started_at = now() where organization_id = $1 and kind = 'voucher_sale' returning id", [own.org])).rows[0].id as string);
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
