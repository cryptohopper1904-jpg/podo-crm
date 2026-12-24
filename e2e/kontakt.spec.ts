/**
 * Kontaktformular der Website (/kontakt) gegen den Produktions-Build, ohne Anmeldung:
 *  - „Testzugang anfragen“ führt von der Startseite auf /kontakt (nicht mehr ins Impressum, kein mailto),
 *  - Fehler stehen am Feld (aria-invalid + aria-describedby), eingegebene Werte bleiben erhalten,
 *  - gültige Anfrage: Erfolgsmeldung auf der Seite; im Vertriebstool liegt ein Lead mit Quelle „Kontaktformular
 *    Website“ und Verlaufseintrag – ohne Werbe-Einwilligung, solange das Kästchen nicht gesetzt ist,
 *  - die Seite lädt keine Fremddienste; Datenschutzhinweis und Abschnitt in der Datenschutzerklärung sind vorhanden.
 */
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const EMAIL = "e2e-anfrage@kontakt-e2e.example";

function pool() {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL (bzw. E2E_DATABASE_URL) fehlt.");
  return new Pool({ connectionString: url, max: 1 });
}

test.beforeAll(async () => {
  const db = pool();
  try {
    await db.query("delete from sales_leads where lower(email) = $1", [EMAIL]);
  } finally {
    await db.end();
  }
});

test("Startseite: „Testzugang anfragen“ führt auf das Kontaktformular", async ({ page }) => {
  await page.goto("/");
  const cta = page.getByRole("main").getByRole("link", { name: "Testzugang anfragen" }).first();
  await expect(cta).toHaveAttribute("href", "/kontakt");
  await cta.click();
  await page.waitForURL(/\/kontakt$/);
  await expect(page.getByRole("heading", { level: 1, name: "Testzugang anfragen" })).toBeVisible();
  await expect(page).toHaveTitle("Testzugang oder Demo anfragen · PodoHero");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/kontakt$/);
});

test("Fehlermeldung am Feld, danach Erfolg und Lead im Vertriebstool", async ({ page }) => {
  const foreign: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol.startsWith("http")) foreign.push(r.url());
  });
  await page.goto("/kontakt");
  const started = Date.now();

  // Kästchen für Neuigkeiten ist nicht vorangekreuzt; die Falle für Automaten ist für Menschen nicht erreichbar
  const news = page.getByRole("checkbox", { name: /darf mir Neuigkeiten zur Praxissoftware PodoHero per E-Mail senden/ });
  await expect(news).not.toBeChecked();
  await expect(page.getByRole("textbox", { name: "Bitte dieses Feld leer lassen" })).toHaveCount(0);
  await expect(page.locator('input[name="website"]')).toHaveAttribute("tabindex", "-1");

  await page.getByLabel("Name der Praxis *").fill("E2E Podologie Muster");
  await page.getByLabel("Ihr Name *").fill("Erika Muster");
  await page.getByLabel("E-Mail *").fill("keine-adresse");
  await page.getByRole("radio", { name: "Rückruf" }).check();
  await page.getByRole("button", { name: "Anfrage senden" }).click();

  // Sammelmeldung oben, Meldung am Feld – per aria-describedby verknüpft; Werte bleiben stehen
  await expect(page.getByRole("alert").filter({ hasText: "Bitte prüfen Sie die markierten Felder." })).toBeVisible();
  const email = page.getByLabel("E-Mail *");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  const describedBy = (await email.getAttribute("aria-describedby")) ?? "";
  expect(describedBy).not.toBe("");
  await expect(page.locator(`[id="${describedBy.split(" ")[0]}"]`)).toHaveText("Bitte eine gültige E-Mail-Adresse angeben.");
  await expect(page.getByLabel("Name der Praxis *")).toHaveValue("E2E Podologie Muster");
  await expect(page.getByLabel("Name der Praxis *")).not.toHaveAttribute("aria-invalid", "true");

  // Rückruf ohne Telefonnummer: Meldung am Telefonfeld
  await email.fill(EMAIL);
  await page.getByRole("button", { name: "Anfrage senden" }).click();
  const phone = page.getByLabel("Telefon (freiwillig)");
  await expect(phone).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Für einen Rückruf brauchen wir Ihre Telefonnummer.")).toBeVisible();
  await expect(email).not.toHaveAttribute("aria-invalid", "true");

  await phone.fill("030 1234567");
  await page.getByLabel("Behandler:innen in der Praxis").selectOption("2-3");
  await page.getByLabel("Bisherige Software").selectOption("pododesk");
  await page.getByLabel("Kassenzulassung").selectOption("ja");
  await page.getByLabel("Nachricht (freiwillig)").fill("Bitte am Vormittag anrufen.");
  // Mindest-Ausfüllzeit (3 s seit dem Laden der Seite) abwarten
  await page.waitForTimeout(Math.max(0, 3500 - (Date.now() - started)));
  await page.getByRole("button", { name: "Anfrage senden" }).click();

  const status = page.getByRole("status").filter({ hasText: "Danke – Ihre Anfrage ist angekommen." });
  await expect(status).toBeVisible();
  await expect(status).toContainText("Wir melden uns bei Ihnen: bei einer Rückrufbitte telefonisch, sonst per E-Mail.");
  await expect(page.getByRole("button", { name: "Anfrage senden" })).toHaveCount(0);
  expect(foreign).toEqual([]);

  const db = pool();
  try {
    const leads = await db.query("select id, name, contact_person, source, status, consent_at, consent_phone_at, phone from sales_leads where lower(email) = $1", [EMAIL]);
    expect(leads.rows).toHaveLength(1);
    expect(leads.rows[0]).toMatchObject({ name: "E2E Podologie Muster", contact_person: "Erika Muster", source: "Kontaktformular Website", status: "interessiert", consent_at: null, consent_phone_at: null, phone: null });
    const ev = await db.query("select kind, text, meta from sales_lead_events where lead_id = $1", [leads.rows[0].id]);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0]).toMatchObject({ kind: "inquiry", text: "Bitte am Vormittag anrufen." });
    expect(ev.rows[0].meta).toMatchObject({ wunsch: "rueckruf", telefon: "030 1234567", behandler: "2 bis 3", software: "pododesk", kasse: "ja", werbung: null });
  } finally {
    await db.end();
  }
});

test("Datenschutzhinweis am Formular und Abschnitt in der Datenschutzerklärung", async ({ page }) => {
  await page.goto("/kontakt");
  await expect(page.getByRole("heading", { level: 2, name: "Datenschutzhinweis" })).toBeVisible();
  await expect(page.getByText("Art. 6 Abs. 1 lit. b DSGVO", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Wir speichern Ihre Anfrage höchstens 12 Monate", { exact: false })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Datenschutzerklärung" }).click();
  await page.waitForURL(/\/datenschutz$/);
  await expect(page.getByRole("heading", { level: 3, name: "Kontaktformular (Testzugang, Vorführung, Rückruf)" })).toBeVisible();
});

test("ohne Sitzung erreichbar, ähnlich benannte Pfade nicht; llms.txt nur bei eingeschalteter Indexierung", async ({ request }) => {
  expect((await request.get("/kontakt", { maxRedirects: 0 })).status()).toBe(200);
  const similar = await request.get("/kontakte", { maxRedirects: 0 });
  expect(similar.status()).toBe(404); // unbekannte Adresse: 404 statt Anmeldung (src/proxy.ts), nie der Inhalt von /kontakt
  expect(await similar.text()).not.toContain("Testzugang für PodoHero anfragen");
  // E2E läuft ohne PUBLIC_SITE_INDEX: die Datei gibt es dann nicht (und es wird nicht auf /login umgeleitet)
  const llms = await request.get("/llms.txt", { maxRedirects: 0 });
  expect(llms.status()).toBe(process.env.PUBLIC_SITE_INDEX === "true" ? 200 : 404);
});
