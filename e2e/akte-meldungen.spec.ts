/** Akte der Inhaber:in: Erfolgsmeldung bleibt nach dem Speichern stehen, das Feld ist leer; wichtiger Hinweis ist sichtbar. */
import { expect, test } from "@playwright/test";
import { createOwnPractice, loginAndSetupTotp, type OwnPractice } from "./support";

let p: OwnPractice;
let patient: string;
let record: string;

test.beforeAll(async () => {
  p = await createOwnPractice();
  [patient, record] = await p.asOrg(async (c) => {
    const pat = await c.query("insert into patients (organization_id, number, first_name, last_name, extra) values ($1, 1, 'Erika', 'Beispiel', $2) returning id", [p.org, JSON.stringify({ crucialInfo: "Hinweis-Probe" })]);
    const rec = await c.query("insert into treatment_records (organization_id, patient_id, author_id, treated_at, hash) values ($1, $2, $3, now(), 'h') returning id", [p.org, pat.rows[0].id, p.user]);
    return [pat.rows[0].id as string, rec.rows[0].id as string];
  });
});
test.afterAll(() => p.end());

test("Nachtrag und Warteliste: Meldung bleibt, Feld ist leer", async ({ page }) => {
  await loginAndSetupTotp(page, p.email);
  await page.goto(`/kunden/${patient}/doku/${record}`);
  const text = page.locator("#addendum");
  await text.fill("Ergänzung Probe");
  await page.getByRole("button", { name: "Nachtrag speichern" }).click();
  await expect(page.getByText("Nachtrag gespeichert.")).toBeVisible();
  await expect(page.getByText("Ergänzung Probe").first()).toBeVisible();
  await expect(text).toHaveValue("");
  await expect(page.getByText("Nachtrag gespeichert.")).toBeVisible();

  await page.goto(`/kunden/${patient}`);
  await expect(page.getByText("Hinweis-Probe")).toBeVisible();
  await page.getByText("Auf die Warteliste setzen").click();
  const note = page.getByLabel("Notiz", { exact: true });
  await note.fill("vormittags Probe");
  await page.getByRole("button", { name: "Eintragen", exact: true }).click();
  await expect(page.getByText("Eingetragen.")).toBeVisible();
  await expect(page.getByText("vormittags Probe").first()).toBeVisible();
  await expect(note).toHaveValue("");
  await expect(page.getByText("Eingetragen.")).toBeVisible();
});
