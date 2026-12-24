/**
 * Verbindungsabbruch beim Buchen: Der Server bucht, die Antwort geht verloren. Meldung statt Fehlerseite, Eingaben bleiben,
 * der zweite Versuch führt zum ersten Ergebnis – nichts ist doppelt gebucht.
 */
import { expect, test, type Page, type Route } from "@playwright/test";
import { createOwnPractice, loginAndSetupTotp, type OwnPractice } from "./support";

test.describe.configure({ mode: "serial" });
let p: OwnPractice;
let page: Page;
let patient: string;

test.beforeAll(async ({ browser }) => {
  p = await createOwnPractice();
  patient = await p.asOrg(async (c) => (await c.query("insert into patients (organization_id, number, first_name, last_name, birth_date, insurance_type, street, zip, city) values ($1,1,'Anna','Beispiel','1950-03-01','gkv','Testweg 1','12345','Teststadt') returning id", [p.org])).rows[0].id as string);
  page = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  page.on("dialog", (d) => void d.accept());
  await loginAndSetupTotp(page, p.email);
});
test.afterAll(async () => {
  await page.context().close();
  await p.end();
});

const count = (table: string, where = "true") => p.asOrg(async (c) => (await c.query(`select count(*)::int n from ${table} where organization_id = $1 and ${where}`, [p.org])).rows[0].n as number);
const unclear = () => page.getByRole("alert").filter({ hasText: "Es wird nichts doppelt gebucht" }).first();
const errorPage = () => page.getByRole("button", { name: "Erneut versuchen" });

/** Klick, bei dem der Server die Aktion ausführt, die Antwort aber nicht ankommt */
async function loseAnswer(submit: () => Promise<void>) {
  const lose = async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch({ maxRedirects: 0 });
    await route.abort("connectionreset");
  };
  await page.route("**/*", lose);
  await submit();
  await expect(unclear()).toBeVisible();
  await expect(errorPage()).toHaveCount(0);
  await page.unroute("**/*", lose);
}

test("Rechnung: zweites Absenden öffnet den schon ausgestellten Beleg", async () => {
  await page.goto(`/rechnungen/neu?patient=${patient}`);
  const text = page.getByLabel(/Beschreibung/).first();
  await expect(text).toBeEditable();
  await text.fill("E2E Funkloch");
  await page.getByLabel(/Einzelpreis|Preis/).first().fill("50,00");
  await page.getByLabel(/^Heilbehandlung mit therapeutischem Ziel/).check();
  const issue = page.getByRole("button", { name: /ausstellen$/ });
  // offline: sicher nichts gespeichert
  await page.context().setOffline(true);
  await issue.click();
  await expect(page.getByRole("alert").filter({ hasText: "es wurde nichts gespeichert" }).first()).toBeVisible();
  await page.context().setOffline(false);
  expect(await count("invoices")).toBe(0);
  await loseAnswer(() => issue.click());
  await expect(text).toHaveValue("E2E Funkloch");
  expect(await count("invoices")).toBe(1);
  // geändert: klare Meldung statt eines zweiten Belegs
  await text.fill("E2E Funkloch, geändert");
  await issue.click();
  await expect(page.getByRole("alert").filter({ hasText: "mit anderen Angaben" }).first()).toBeVisible();
  await text.fill("E2E Funkloch");
  await issue.click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}/);
  expect(await count("invoices")).toBe(1);
});

test("Sammelrechnung: Quittungen offline nicht geladen – Hinweis mit „neu laden“ statt Fehlerseite", async () => {
  await page.goto("/rechnungen/neu");
  await page.getByRole("combobox", { name: "Patient:in" }).fill("Beispiel");
  await page.getByRole("option", { name: /Beispiel/ }).first().click();
  await expect(page.getByRole("button", { name: /^ändern/ })).toBeVisible();
  await page.context().setOffline(true);
  await page.getByRole("radio", { name: /Sammelrechnung/ }).click();
  const hint = page.getByRole("alert").filter({ hasText: "konnten nicht geladen werden" });
  await expect(hint).toBeVisible();
  await page.context().setOffline(false);
  await hint.getByRole("button", { name: "Quittungen neu laden" }).click();
  await expect(hint).toHaveCount(0);
});

test("Teilzahlung: Zahlungsbeleg nach dem zweiten Versuch, danach ist eine weitere Teilzahlung möglich", async () => {
  const pay = async () => {
    await page.getByRole("button", { name: "Zahlung erfassen" }).click();
    await page.getByLabel("Betrag (€)").first().fill("20,00");
  };
  const book = page.getByRole("button", { name: "Buchen" });
  await page.goto(`/rechnungen/${await p.asOrg(async (c) => (await c.query("select id from invoices where organization_id = $1", [p.org])).rows[0].id)}`);
  await pay();
  await loseAnswer(() => book.click());
  await expect(page.getByLabel("Betrag (€)").first()).toHaveValue("20,00");
  await book.click();
  await page.waitForURL(/\?beleg=/);
  expect(await count("payments")).toBe(1);
  await page.goto(page.url().split("?")[0]);
  await pay();
  await book.click();
  await page.waitForURL(/\?beleg=/);
  expect(await count("payments")).toBe(2);
});

test("Karte am Terminal: nach verlorener Antwort Rückfrage statt zweiter Belastung", async () => {
  await page.goto(page.url().split("?")[0]);
  const card = page.getByRole("button", { name: "Kartenzahlung am Terminal" });
  const started = () => count("audit_log", "action = 'invoice.terminal_start'");
  const lose = async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch({ maxRedirects: 0 });
    await route.abort("connectionreset");
  };
  await page.route("**/*", lose);
  await card.click();
  await expect(page.getByRole("alert").filter({ hasText: "ob der Betrag dort steht" })).toBeVisible();
  await expect(errorPage()).toHaveCount(0);
  await page.unroute("**/*", lose);
  expect(await started()).toBe(1);
  await card.click();
  const ask = page.getByRole("alert").filter({ hasText: "schon eine Kartenzahlung gestartet" });
  await expect(ask).toBeVisible();
  expect(await started()).toBe(1);
  await ask.getByRole("button", { name: "Nicht bezahlt – neu starten" }).click();
  await expect(page.getByText("Terminal-Zahlung vorgemerkt")).toBeVisible();
  await expect(ask).toHaveCount(0);
  expect(await started()).toBe(2);
});

test("Storno: zweiter Versuch öffnet den Stornobeleg", async () => {
  await page.goto(page.url().split("?")[0]);
  await page.getByRole("button", { name: "Stornieren" }).click();
  await page.getByLabel(/Grund/).fill("E2E Abbruch");
  const go = page.getByRole("button", { name: "Storno ausstellen" });
  const before = page.url();
  await loseAnswer(() => go.click());
  await expect(page.getByLabel(/Grund/)).toHaveValue("E2E Abbruch");
  await go.click();
  await expect.poll(() => page.url()).not.toBe(before);
  expect(await count("invoices", "kind = 'credit_note'")).toBe(1);
});

test("Anzahlung und Gutschein: je ein Beleg", async () => {
  await page.goto(`/rechnungen/anzahlung?patient=${patient}`);
  await page.getByLabel("Text auf der Quittung").fill("Nagelspange");
  await page.getByLabel("Erhaltener Betrag (€)").fill("30,00");
  const deposit = page.locator("main form button[type=submit]").last();
  await loseAnswer(() => deposit.click());
  await deposit.click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}/);
  expect(await count("invoices", "kind = 'deposit'")).toBe(1);

  await page.goto("/gutscheine/neu");
  await page.getByLabel("Betrag (€) *").fill("25,00");
  const sell = page.getByRole("button", { name: "Verkaufen und Beleg erstellen" });
  await loseAnswer(() => sell.click());
  await sell.click();
  await page.waitForURL(/\/gutscheine\/[0-9a-f-]{36}/);
  expect(await count("vouchers")).toBe(1);
});

test("Kassenbuch: einmal gebucht, Formular danach leer, nächster gleicher Eintrag zählt", async () => {
  await page.goto("/kasse");
  const amount = page.getByLabel("Betrag (€)"), reason = page.getByLabel("Grund / Beleg *");
  const book = page.getByRole("button", { name: "Im Kassenbuch erfassen" });
  const fill = async () => {
    await amount.fill("5,00");
    await reason.fill("Briefmarken");
  };
  await fill();
  await loseAnswer(() => book.click());
  await expect(reason).toHaveValue("Briefmarken");
  await book.click();
  await expect(page.getByText("Im Kassenbuch erfasst.")).toBeVisible();
  await expect(amount).toHaveValue("");
  expect(await count("cash_movements")).toBe(1);
  await fill();
  await book.click();
  await expect.poll(() => count("cash_movements")).toBe(2);
});

test("Zuzahlung erhalten und erstatten: je einmal, Eingaben bleiben stehen", async () => {
  await p.asOrg((c) =>
    c.query(
      `insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units, status, start_by, positions, frequency_per_week, rules_version, icd10, insurer_ik, insurance_number, insured_status, doctor_lanr, doctor_bsnr, doctor_signed, leitsymptomatik, doctor_name, prescription_kind, prescription_kind_confirmed_at)
       values ($1,$2,current_date - 3,'DF',2,'open',current_date + 25,$3,'1x alle 4-6 Wochen','2026','E11.74','109911114','A000500015','1','123456601','123456789',true,'c','Dr. Beispiel','03',now())`,
      [p.org, patient, JSON.stringify([{ position: "78020", label: "Podologische Behandlung (groß)", units: 2 }])],
    ),
  );
  await page.goto(`/kunden/${patient}/verordnungen`);
  const amount = page.getByLabel("erhaltener Betrag in Euro").first();
  await amount.fill("5,00");
  await page.getByLabel("Zahlungsart", { exact: true }).first().selectOption("card");
  const receipt = page.getByRole("button", { name: "Zuzahlung quittieren" }).first();
  await loseAnswer(() => receipt.click());
  await expect(amount).toHaveValue("5,00");
  await expect(page.getByLabel("Zahlungsart", { exact: true }).first()).toHaveValue("card");
  await receipt.click();
  await expect(page.getByText(/Zuzahlungsquittung ZZ\S+ erstellt/)).toBeVisible();
  await expect(amount).toHaveValue("");
  expect(await count("invoices", "kind = 'copayment'")).toBe(1);

  await page.getByText("stornieren/erstatten").first().click();
  await page.getByLabel("Grund der Erstattung").first().fill("Überzahlung");
  const refund = page.getByRole("button", { name: "Quittung stornieren und erstatten" }).first();
  await loseAnswer(() => refund.click());
  await expect(page.getByLabel("Grund der Erstattung").first()).toHaveValue("Überzahlung");
  await refund.click();
  await expect.poll(() => refund.count()).toBe(0);
  expect(await count("payments", "amount_cents = -500")).toBe(1);
});

test("Tagesabschluss: zweiter Versuch öffnet denselben Z-Bon", async () => {
  await page.goto("/kasse");
  await page.getByRole("button", { name: "Weiter: Prüfen" }).click();
  await page.getByLabel(/Begründung der Differenz/).fill("E2E Test");
  await page.getByRole("button", { name: "Weiter: Abschließen" }).click();
  const confirm = page.locator('input[name="confirm"]').first();
  await confirm.check();
  const close = page.getByRole("button", { name: /Tagesabschluss erstellen/ });
  await loseAnswer(() => close.click());
  await expect(confirm).toBeChecked();
  await close.click();
  await page.waitForURL(/\/kasse\/abschluss\/[0-9a-f-]{36}/);
  expect(await count("cash_closings")).toBe(1);
});
