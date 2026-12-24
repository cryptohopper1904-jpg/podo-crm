/** Empfang: sieht keine Risiken, löscht sie beim Speichern nicht; unmögliches Datum → Meldung am Feld, Eingaben bleiben. */
import { expect, test } from "@playwright/test";
import { createOwnPractice, DEMO_PASSWORD, type OwnPractice } from "./support";

let p: OwnPractice;
let patient: string;

test.beforeAll(async () => {
  p = await createOwnPractice();
  patient = await p.asOrg(async (c) => {
    await c.query("update memberships set role = 'reception' where organization_id = $1", [p.org]);
    return (
      await c.query("insert into patients (organization_id, number, first_name, last_name, risk_flags) values ($1, 1, 'Erika', 'Beispiel', $2) returning id", [
        p.org,
        JSON.stringify({ diabetes: true, allergies: "Latex-Probe" }),
      ])
    ).rows[0].id as string;
  });
});
test.afterAll(() => p.end());

const read = () => p.asOrg(async (c) => (await c.query("select first_name, birth_date::text as birth_date, risk_flags from patients where id = $1", [patient])).rows[0]);

test("Empfang bearbeitet eine Person: Risiken unsichtbar und unverändert, falsches Datum als Meldung", async ({ page }) => {
  // Empfang ohne 2FA-Pflicht
  await page.goto("/login");
  await page.getByLabel("E-Mail", { exact: true }).fill(p.email);
  await page.getByLabel("Passwort", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.waitForURL(/\/heute/);
  await page.goto(`/kunden/${patient}`);
  await expect(page.getByRole("heading", { name: /Beispiel/ }).first()).toBeVisible();
  // auch nicht in den mitgeschickten Seitendaten
  expect(await page.content()).not.toMatch(/Latex-Probe/);

  await page.goto(`/kunden/${patient}/bearbeiten`);
  await expect(page.getByRole("heading", { name: "Person", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Risiken", exact: true })).toHaveCount(0);
  expect(await page.content()).not.toMatch(/Latex-Probe/);

  await page.locator('input[name="firstName"]').fill("Erna");
  await page.locator('input[name="birthDate"]').fill("31.02.1950");
  const save = page.locator('form:has(input[name="birthDate"]) button[type="submit"]').last();
  await save.click();
  await expect(page.getByText("Dieses Datum gibt es nicht").first()).toBeVisible();
  await expect(page.locator('input[name="firstName"]')).toHaveValue("Erna");
  await expect(page.locator('input[name="birthDate"]')).toHaveValue("31.02.1950");
  expect((await read()).first_name).toBe("Erika");

  await page.locator('input[name="birthDate"]').fill("01.02.1950");
  await save.click();
  await expect.poll(async () => (await read()).first_name).toBe("Erna");
  expect(await read()).toMatchObject({ birth_date: "1950-02-01", risk_flags: { diabetes: true, allergies: "Latex-Probe" } });
});
