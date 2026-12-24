/**
 * Durchgang durch die wichtigsten Abläufe mit der Demo-Praxis (scripts/seed-demo.ts):
 * Login → Patient anlegen → Doku mit 2D-Fußpunkt → Rechnung ausstellen → Zahlung erfassen (Zahlungsbeleg) → öffentliche Buchung →
 * Patientenportal per Link (buchen + verschieben) → Posteingang → Kasse (Kassenbuch, Export-Seite) → Abo kündigen/zurücknehmen → Abmelden.
 * Dazu: geschützte Routen leiten ohne Sitzung zum Login um, und im Browser gibt es keine Konsolenfehler.
 */
import { devices, expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { totpCode } from "../src/lib/auth/totp";
import { demoSlug, DEMO_EMAIL, DEMO_PASSWORD, insertAppointment, insertLowStockProduct, resetDemoTotp, setDemoBilling, withDemoOrg } from "./support";

const run = Date.now().toString(36);
const firstName = "Erna";
const lastName = `E2E-${run}`;

test.describe.configure({ mode: "serial" });

let page: Page;
const consoleErrors: string[] = [];
let patientUrl = "";

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  page = await context.newPage();
  page.on("console", (m: ConsoleMessage) => {
    if (m.type() === "error") consoleErrors.push(`${page.url()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => consoleErrors.push(`${page.url()}: ${e.message}`));
});

test.afterAll(async () => {
  await page.context().close();
});

test("geschützte Routen leiten ohne Sitzung zum Login", async () => {
  for (const p of ["/heute", "/kunden", "/rechnungen", "/kalender", "/posteingang"]) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/login$/);
  }
});

test("Login mit Demo-Zugang: Pflicht-2FA für Inhaber:innen wird eingerichtet", async () => {
  await resetDemoTotp();
  await page.goto("/login");
  await page.getByLabel("E-Mail", { exact: true }).fill(DEMO_EMAIL);
  await page.getByLabel("Passwort", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  // Ohne 2FA kein Praxis-Zugriff (Gesamt-Review H1): jede Praxis-Seite leitet zur Einrichtung
  await expect(page).toHaveURL(/\/login\/2fa-einrichten/);
  await page.goto("/kunden");
  await expect(page).toHaveURL(/\/login\/2fa-einrichten/);
  expect((await page.request.get("/api/export/doctolib")).status()).toBe(403);
  await page.getByRole("button", { name: "Jetzt einrichten" }).click();
  const secret = (await page.locator("code").innerText()).replace(/\s/g, "");
  await page.getByLabel("Code", { exact: true }).fill(totpCode(secret));
  await page.getByRole("button", { name: "Bestätigen" }).click();
  await expect(page).toHaveURL(/\/heute/);
});

test("Patient anlegen", async () => {
  await page.goto("/kunden/neu");
  await page.getByLabel("Vorname", { exact: true }).fill(firstName);
  await page.getByLabel("Nachname *", { exact: true }).fill(lastName);
  await page.getByLabel("Mobil", { exact: true }).fill(`0151 ${String(Date.now()).slice(-8)}`);
  await page.getByLabel("E-Mail", { exact: true }).fill(`erna.${run}@example.org`);
  await page.getByRole("button", { name: "Speichern" }).click();
  // Dubletten-Hinweis (z. B. bei wiederholtem Lauf gegen dieselbe Datenbank) bewusst übergehen
  const dup = page.getByLabel("Trotzdem neu anlegen");
  await expect(page.getByRole("heading", { name: new RegExp(lastName) }).or(dup)).toBeVisible();
  if (await dup.isVisible()) {
    await dup.check();
    await page.getByRole("button", { name: "Speichern" }).click();
  }
  await expect(page).toHaveURL(/\/kunden\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: new RegExp(lastName) })).toBeVisible();
  patientUrl = new URL(page.url()).pathname;
});

test("Behandlung dokumentieren mit 2D-Fußpunkt", async () => {
  await page.goto(`${patientUrl}/doku/neu`);
  await page.getByRole("button", { name: /^PK · / }).click();
  await page.getByLabel("Befund", { exact: true }).fill("Hyperkeratose plantar, Nagel D1 verdickt (E2E)");
  const rightFoot = page.locator("figure").filter({ has: page.getByRole("group", { name: "Fuß rechts" }) });
  const n1 = rightFoot.getByRole("button", { name: "N1 – Nagel D1", exact: true });
  await n1.click();
  await expect(n1).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel(/Ich habe die Angaben geprüft/).check();
  await page.getByRole("button", { name: /Prüfen und abschließen/ }).click();
  await expect(page).toHaveURL(/\/doku\/[0-9a-f-]{36}\?gespeichert=1/);
  await expect(page.getByText(/Nagel D1/).first()).toBeVisible();
});

test("Pflichtfelder: Meldung am Feld statt Browser-Blase (Doku-Bestätigung, Nachname)", async () => {
  await page.goto(`${patientUrl}/doku/neu`);
  await page.getByLabel("Befund", { exact: true }).fill("Ohne Bestätigung (E2E)");
  await page.getByRole("button", { name: /Prüfen und abschließen/ }).click();
  const confirm = page.getByLabel(/Ich habe die Angaben geprüft/);
  await expect(confirm).toHaveAttribute("aria-invalid", "true");
  await expect(confirm).toBeFocused();
  await expect(page.getByText("Bitte bestätige, dass du die Angaben geprüft hast.")).toBeVisible();
  await expect(page).toHaveURL(/\/doku\/neu$/);

  await page.goto("/kunden/neu");
  await page.getByLabel("Vorname", { exact: true }).fill("Ohne");
  await page.getByRole("button", { name: "Speichern" }).click();
  const last = page.locator('input[name="lastName"]');
  await expect(last).toHaveAttribute("aria-invalid", "true");
  await expect(last).toBeFocused();
  await expect(page.getByText("Bitte einen Nachnamen eintragen.")).toBeVisible();
  await expect(page).toHaveURL(/\/kunden\/neu$/);
});

test("Echte 404: unbekannte oder kaputte Akte, /anamnese ohne Token ohne App-Manifest", async () => {
  // Status per Request (kein Konsolenfehler im Seiten-Tab)
  for (const url of ["/kunden/00000000-0000-4000-8000-000000000000", "/kunden/gibt-es-nicht", "/kunden/00000000-0000-4000-8000-000000000000/doku/neu"]) {
    expect((await page.request.get(url)).status(), url).toBe(404);
  }
  expect((await page.request.get(patientUrl)).status()).toBe(200);
  expect((await page.request.get(`${patientUrl}/doku/neu`)).status()).toBe(200);
  const res = await page.request.get("/anamnese");
  expect(res.status()).toBe(404);
  const html = await res.text();
  expect(html).not.toMatch(/rel="manifest"/);
  expect(html).toContain("Seite nicht gefunden");
});

test("Akte auf dem iPhone SE: Hauptaktionen oben, Rest im Menü „Weitere Aktionen“", async ({ browser }) => {
  const { defaultBrowserType, ...se } = devices["iPhone SE (3rd gen)"];
  void defaultBrowserType;
  const context = await browser.newContext({ ...se, storageState: await page.context().storageState(), locale: "de-DE", timezoneId: "Europe/Berlin" });
  const p = await context.newPage();
  await p.goto(patientUrl);
  if (await p.locator("dialog[open]").count()) await p.keyboard.press("Escape");
  await expect(p.getByRole("link", { name: "Behandlung dokumentieren" })).toBeVisible();
  // Seltene Aktionen erst nach dem Aufklappen
  await expect(p.getByRole("link", { name: "Sammelrechnung" })).toBeHidden();
  await p.getByText("Weitere Aktionen").click();
  for (const name of ["Anamnese", "Rechnung", "Sammelrechnung", "Anzahlung (Vorauszahlung)", "Bearbeiten"]) {
    await expect(p.getByRole("link", { name, exact: true })).toBeVisible();
  }
  expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await context.close();
});

test("Rechnung erstellen und ausstellen", async () => {
  await page.goto(`/rechnungen/neu?patient=${patientUrl.split("/").pop()}`);
  const pos = page.getByLabel("Pos. 1: Leistung auswählen");
  const value = await pos.locator("option", { hasText: /^PK · / }).first().getAttribute("value");
  // Schnelleingabe per Kürzel wählt dieselbe Leistung wie die Auswahlliste
  await page.getByLabel("Pos. 1: Leistung – Kürzel").fill("pk");
  await expect(pos).toHaveValue(value!);
  const confirm = page.locator('input[name="therapeuticConfirmed"]');
  if (await confirm.isVisible()) await confirm.check();
  await page.getByRole("button", { name: "Rechnung ausstellen" }).click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/R\d{4}-\d{4}/).first()).toBeVisible();
});

test("Zahlung erfassen (bar): Beleg über den Zahlungseingang, Rechnungs-PDF aus dem Beleg-Archiv", async () => {
  const invoiceUrl = page.url().split("?")[0];
  await page.getByRole("button", { name: "Zahlung erfassen" }).click();
  await page.getByLabel("Zahlung 1: Methode").selectOption("cash");
  await page.getByRole("button", { name: "Buchen" }).click();
  // Zahlungsbeleg wird direkt zum Aushändigen angeboten
  await expect(page).toHaveURL(/\?beleg=[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Zahlung erfasst – Zahlungsbeleg aushändigen" })).toBeVisible();
  const printHref = await page.getByRole("link", { name: /^Zahlungsbeleg ZB\d{4}-\d{4} drucken$/ }).getAttribute("href");
  expect((await page.request.get(printHref!)).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Zahlungseingang nach Ausstellung" })).toBeVisible();
  await expect(page.getByText(/Beleg ZB\d{4}-\d{4}/)).toBeVisible();
  const receiptHref = await page.getByRole("link", { name: "Anzeigen / Drucken" }).getAttribute("href");
  const receipt = await page.request.get(receiptHref!);
  expect(receipt.status()).toBe(200);
  expect(receipt.headers()["content-type"]).toBe("application/pdf");
  // Rechnung: archiviertes Original (zweimal abgerufen byte-gleich)
  const id = invoiceUrl.split("/").pop();
  const a = await page.request.get(`/api/invoices/${id}/pdf`);
  const b = await page.request.get(`/api/invoices/${id}/pdf`);
  expect(a.status()).toBe(200);
  expect(Buffer.compare(await a.body(), await b.body())).toBe(0);
  await expect(page.getByText(/Beleg-Archiv: Original vom/)).toBeVisible();
});

test("Beleg ohne Archiv-PDF: kein Druck der Bildschirmansicht, Drucken über das PDF holt das Archiv nach", async () => {
  const issuedId = page.url().split("?")[0].split("/").pop()!;
  // Beleg mit Momentaufnahme, dessen Archiv-PDF fehlt (wie nach gescheiterter Ablage beim Ausstellen)
  const id = await withDemoOrg(async (q, org) => {
    const src = (await q("select patient_id, issued_snapshot from invoices where id = $1", [issuedId])).rows[0];
    const inv = (await q("insert into invoices (organization_id, patient_id, kind, status) values ($1, $2, 'invoice', 'draft') returning id", [org, src.patient_id])).rows[0].id as string;
    await q("insert into invoice_lines (organization_id, invoice_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1, $2, 'E2E Leistung', 4000, 4000, 0, 1)", [org, inv]);
    await q("update invoices set status = 'issued', number = $2, issued_at = current_date, due_at = current_date, total_cents = 4000, net_cents = 4000, issued_snapshot = $3 where id = $1", [
      inv,
      `E2E-${run}`,
      src.issued_snapshot,
    ]);
    return inv;
  });
  await page.goto(`/rechnungen/${id}`);
  const viaPdf = page.getByRole("link", { name: "Drucken (über PDF)" });
  await expect(viaPdf).toHaveAttribute("href", `/api/invoices/${id}/pdf`);
  await expect(page.getByRole("button", { name: "Drucken / als PDF speichern" })).toHaveCount(0);
  await expect(page.getByText(/Das Original-PDF wird nachgeholt/)).toBeVisible();
  // Strg+P: Bildschirmansicht wird nicht als Beleg gedruckt, stattdessen der Hinweis
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".invoice-sheet")).toBeHidden();
  await expect(page.getByText(/nur über das archivierte PDF gedruckt/)).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  // PDF-Abruf holt das Archiv nach → danach normaler Druck
  const pdf = await page.request.get(`/api/invoices/${id}/pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  await page.reload();
  await expect(page.getByRole("button", { name: "Drucken / als PDF speichern" })).toBeVisible();
  await expect(page.getByText(/Beleg-Archiv: Original vom/)).toBeVisible();

  // Kassenzahlung ohne Zahlungsbeleg (Anlegen bei der Buchung gescheitert): Karte „Zahlungsbeleg fehlt“, nachträglich erstellen
  await withDemoOrg(async (q, org) => {
    await q("insert into payments (organization_id, invoice_id, method, amount_cents, paid_at) values ($1, $2, 'cash', 1500, now())", [org, id]);
    await q("update invoices set paid_cents = paid_cents + 1500, status = 'partially_paid' where id = $1", [id]);
  });
  await page.goto(`/rechnungen/${id}?zahlungsbeleg=fehlt`);
  await expect(page.getByRole("heading", { name: "Zahlung gebucht – Zahlungsbeleg fehlt" })).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Zahlungsbeleg nachträglich erstellen" }).click();
  await expect(page).toHaveURL(/\?beleg=[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Zahlung erfasst – Zahlungsbeleg aushändigen" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Zahlung gebucht – Zahlungsbeleg fehlt" })).toHaveCount(0);
  const receiptHref = await page.getByRole("link", { name: /^Zahlungsbeleg ZB\d{4}-\d{4} drucken$/ }).getAttribute("href");
  expect((await page.request.get(receiptHref!)).status()).toBe(200);
  // ?zahlungsbeleg=fehlt ohne fehlenden Beleg: Warnung bleibt sichtbar, aber ohne Knopf zum Nachholen
  await page.goto(`/rechnungen/${issuedId}?zahlungsbeleg=fehlt`);
  await expect(page.getByRole("heading", { name: "Zahlung gebucht – Zahlungsbeleg fehlt" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Zahlungsbeleg nachträglich erstellen" })).toHaveCount(0);
});

test("Rechnungsformular auf dem iPad (Hochformat) ohne horizontales Scrollen", async () => {
  await page.setViewportSize({ width: 1024, height: 1366 });
  try {
    await page.goto(`/rechnungen/neu?patient=${patientUrl.split("/").pop()}`);
    await expect(page.getByLabel("Pos. 1: Leistung auswählen")).toBeVisible();
    const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    expect(scroll).toBeLessThanOrEqual(client);
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
  }
});

test("Terminseite: Rechnung/Quittung für erbrachte Behandlungen, nur Anzahlung für künftige Termine", async () => {
  const pid = patientUrl.split("/").pop()!;
  const past = await insertAppointment(pid, new Date(Date.now() - 3 * 86_400_000));
  const future = await insertAppointment(pid, new Date(Date.now() + 5 * 86_400_000));
  await page.goto(`/kalender/termin/${past}`);
  await expect(page.getByRole("link", { name: "Quittung", exact: true })).toBeVisible();
  await expect(page.getByText("Bezahlte Quittungen können später in die Sammelrechnung übernommen werden.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Anzahlung|Sammelrechnung/ })).toHaveCount(0);
  // künftiger Termin: nur die Anzahlung (Vorauszahlung) – Rechnung/Quittung erst nach der Behandlung
  await page.goto(`/kalender/termin/${future}`);
  await expect(page.getByRole("link", { name: "Anzahlung (Vorauszahlung)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Quittung", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Rechnung erstellen" })).toHaveCount(0);
  // direkt aufgerufen: für den vergangenen Termin keine Anzahlung, sondern der Weg zur Quittung
  await page.goto(`/rechnungen/anzahlung?termin=${past}`);
  await expect(page.getByText(/Für erbrachte Behandlungen bitte eine Quittung erstellen\./).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Anzahlung quittieren" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Quittung erstellen" })).toBeVisible();
  // Einstieg „Anzahlung ohne Termin“: Rechnungsliste und Patientenakte (mit Person)
  await page.goto("/rechnungen");
  await page.getByRole("button", { name: "Weitere Aktionen" }).click();
  await expect(page.getByRole("link", { name: "Anzahlung ohne Termin" })).toHaveAttribute("href", "/rechnungen/anzahlung");
  await page.goto(patientUrl);
  await expect(page.getByRole("link", { name: "Anzahlung (Vorauszahlung)" })).toHaveAttribute("href", `/rechnungen/anzahlung?patient=${pid}`);
});

test("öffentliche Online-Buchung", async ({ browser }) => {
  // eigener, anonymer Browser-Kontext (ohne Praxis-Sitzung)
  const ctx = await browser.newContext();
  const pub = await ctx.newPage();
  pub.on("console", (m) => m.type() === "error" && consoleErrors.push(`${pub.url()}: ${m.text()}`));
  pub.on("pageerror", (e) => consoleErrors.push(`${pub.url()}: ${e.message}`));
  await pub.goto(`/buchen/${await demoSlug()}`);
  await expect(pub.getByRole("heading", { name: "Termin anfragen" })).toBeVisible();
  const card = (t: string) => pub.locator("section").filter({ has: pub.getByRole("heading", { name: t }) });
  await card("1. Leistung").getByRole("button").first().click();
  await card("2. Tag und Uhrzeit").locator("button:not([disabled])").first().click();
  await card("2. Tag und Uhrzeit").getByRole("button", { name: /^\d{2}:\d{2}/ }).first().click();
  await pub.getByLabel("Vorname", { exact: true }).fill("Olga");
  await pub.getByLabel("Nachname", { exact: true }).fill(`Online-${run}`);
  // Festnetz ist ausdrücklich erlaubt (ältere Zielgruppe)
  await pub.getByLabel("Telefonnummer (Mobil oder Festnetz)", { exact: true }).fill("030 7654321");
  // Datenschutzhinweise der Praxis sind verlinkt (kein Pflicht-Häkchen mehr)
  await expect(pub.getByRole("link", { name: "Datenschutzhinweisen der Praxis" })).toHaveAttribute("href", /\/(p|buchen)\/[a-z0-9-]+\/datenschutz$/);
  await pub.getByLabel(/Nicht rechtzeitig/).check();
  await pub.getByRole("button", { name: /Termin anfragen/ }).click();
  // Bestätigung nennt Leistung, Wunschtag und -zeit und hat den Fokus (das Formular ist weg)
  await expect(pub.getByText(/Ihre Terminanfrage ist eingegangen: .+ am .+ um \d{2}:\d{2} Uhr\./)).toBeVisible();
  await expect(pub.getByRole("status").filter({ hasText: "Ihre Terminanfrage ist eingegangen" })).toBeFocused();
  // Impressum und Datenschutz der Praxis (Demo ohne Website → Ersatzseiten der Online-Buchung)
  for (const [link, heading] of [["Impressum", "Impressum"], ["Datenschutz", "Datenschutz"]] as const) {
    await pub.goto(`/buchen/${await demoSlug()}`);
    await pub.getByRole("navigation", { name: /^Rechtliches/ }).getByRole("link", { name: link, exact: true }).click();
    await expect(pub.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
  await ctx.close();
  // Praxis: Hinweis zur automatischen Löschung nach 6 Monaten an der neuen Anfrage und bei der Online-Buchung – erst,
  // wenn die Inhaber:in die AVV (ab Version 0.3) akzeptiert hat; vorher „startet, sobald …“ und Hinweis auch auf „Heute“
  const retention = /werden 6 Monate nach Eingang automatisch gelöscht/;
  await page.goto("/heute");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (await page.getByText(/Neue Fassung des Vertrags zur Datenverarbeitung \(AVV\)/).isVisible()) {
    await page.goto("/einstellungen/praxis");
    const acceptAvv = page.getByRole("button", { name: /^AVV [\d.]+ akzeptieren$/ });
    await expect(page.getByText(/Die automatische Löschung von Online-Anfragen ohne Termin nach 6 Monaten startet, sobald/)).toBeVisible();
    await acceptAvv.click();
    await expect(acceptAvv).toHaveCount(0);
  }
  await page.goto("/posteingang");
  await expect(page.getByText(retention).first()).toBeVisible();
  await page.goto("/einstellungen/praxis");
  await expect(page.getByText(retention)).toBeVisible();
  await expect(page.getByText("Online-Buchung gesperrt: Impressumsangaben fehlen")).toHaveCount(0);

  // Anfrage per Namenssuche zuordnen (nur Tastatur), Termin öffnen und bestätigen – danach nicht mehr „Unbestätigt“
  await page.goto("/posteingang");
  const card2 = page.getByText(new RegExp(`Online-${run}`)).first().locator("xpath=ancestor::*[.//input[@name='patientId']][1]");
  const search = card2.getByRole("combobox", { name: "Patient:in" });
  await search.fill(lastName);
  await expect(card2.getByRole("option").first()).toContainText(lastName);
  await search.press("Enter");
  await expect(card2.getByRole("button", { name: /^ändern/ })).toBeFocused();
  await card2.getByRole("button", { name: "Zuordnen", exact: true }).click();
  await page.getByRole("link", { name: "Termin öffnen und bestätigen" }).first().click();
  await expect(page).toHaveURL(/\/kalender\/termin\//);
  await expect(page.getByText(/unbestätigt/i).first()).toBeVisible();
  await page.getByRole("button", { name: "Termin bestätigen" }).click();
  await expect(page.getByText(/bestätigt\. PodoHero schickt keine Nachricht – bitte selbst Bescheid geben/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Termin bestätigen" })).toHaveCount(0);
  await expect(page.getByText("Unbestätigt", { exact: false })).toHaveCount(0);
});

test("Patientenportal: Link erzeugen, Termin buchen und verschieben", async ({ browser }) => {
  await page.goto(patientUrl);
  await page.getByRole("button", { name: /Patientenportal-Link/ }).click();
  const linkInput = page.locator("input[readonly]").first();
  await expect(linkInput).toHaveValue(/\/portal\/[A-Za-z0-9_-]{43}$/);
  const url = new URL((await linkInput.inputValue())!, page.url());

  // Portal in einem eigenen Kontext (wie auf dem Handy der Person)
  const ctx = await browser.newContext();
  const pp = await ctx.newPage();
  pp.on("console", (m) => m.type() === "error" && consoleErrors.push(`${pp.url()}: ${m.text()}`));
  pp.on("pageerror", (e) => consoleErrors.push(`${pp.url()}: ${e.message}`));
  await pp.goto(url.pathname);
  await expect(pp).toHaveURL(/\/portal$/);
  await expect(pp.getByRole("heading", { name: `Hallo ${firstName}!` })).toBeVisible();

  await pp.getByRole("link", { name: "Termin buchen" }).click();
  await expect(pp).toHaveURL(/\/portal\/buchen$/);
  await pp.getByRole("button", { name: /^PK|Komplex/ }).first().click();
  // ein paar Tage später (Verschieben/Absagen ist nur bis 24 h vorher möglich)
  await pp.getByRole("group", { name: "Tag wählen" }).locator("button:not([disabled])").nth(3).click();
  await pp.getByRole("group", { name: "Uhrzeit wählen" }).getByRole("button").first().click();
  await pp.getByRole("button", { name: /Verbindlich buchen/ }).click();
  await expect(pp.getByText(/ist gebucht/)).toBeVisible();
  // Formular weg → Bestätigung hat den Fokus (sonst <body>, nichts wird vorgelesen)
  await expect(pp.getByRole("status").filter({ hasText: "ist gebucht" })).toBeFocused();

  await pp.goto("/portal");
  await pp.getByRole("link", { name: "Verschieben" }).first().click();
  await expect(pp.getByRole("heading", { name: "Termin verschieben" })).toBeVisible();
  const days = pp.getByRole("group", { name: "Tag wählen" }).locator("button:not([disabled])");
  await days.nth(5).click();
  await pp.getByRole("group", { name: "Uhrzeit wählen" }).getByRole("button").last().click();
  await pp.getByRole("button", { name: /Verschieben auf/ }).click();
  await expect(pp.getByRole("status").filter({ hasText: /wurde auf .* verschoben/ })).toBeFocused();
  await ctx.close();

  // Praxis sieht beides im Posteingang
  await page.goto("/posteingang");
  await expect(page.getByText("Neue Buchung über das Patientenportal").first()).toBeVisible();
  await expect(page.getByText("Terminverschiebung über das Patientenportal").first()).toBeVisible();
});

test("Kasse: Kassenbuch-Eintrag, Formel-Schutz, DSFinV-K-Exportseite", async () => {
  await page.goto("/kasse");
  await expect(page.getByRole("heading", { name: "Kasse", exact: true })).toBeVisible();
  const reason = page.getByLabel("Grund / Beleg *");
  await page.getByLabel("Betrag (€)").fill("1,00");
  await reason.fill("=HYPERLINK(1)");
  await page.getByRole("button", { name: "Im Kassenbuch erfassen" }).click();
  await expect(page.getByText(/darf nicht mit =, \+, - oder @ beginnen/)).toBeVisible();
  await page.getByLabel("Betrag (€)").fill("1,00");
  await reason.fill(`E2E Porto ${run}`);
  await page.getByRole("button", { name: "Im Kassenbuch erfassen" }).click();
  await expect(page.getByText("Im Kassenbuch erfasst.")).toBeVisible();
  await page.getByRole("link", { name: /DSFinV-K-Export/ }).click();
  await expect(page).toHaveURL(/\/kasse\/export/);
});

test("Leistungen: Kategorie umbenennen, Leistung archivieren gibt das Kürzel frei", async () => {
  const cat = `Kat ${run}`;
  await page.goto("/einstellungen/leistungen/kategorien");
  await page.getByLabel("Name", { exact: true }).fill(cat);
  await page.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("heading", { name: cat })).toBeVisible();
  const card = page.locator("li").filter({ has: page.getByRole("heading", { name: cat }) });
  await card.getByText("Umbenennen, verschieben oder löschen").click();
  await card.getByLabel(`Neuer Name für „${cat}“`).fill(`${cat} neu`);
  await card.getByRole("button", { name: "Umbenennen" }).click();
  await expect(page.getByRole("heading", { name: `${cat} neu` })).toBeVisible();

  // Leistung mit eigenem Kürzel in der neuen Kategorie anlegen, archivieren, Kürzel neu vergeben
  const code = `Z${run.slice(-4).toUpperCase()}`;
  const neu = async (name: string) => {
    await page.goto("/einstellungen/leistungen?neu=1");
    await page.getByLabel(/^Kürzel/).fill(code);
    await page.getByLabel("Bezeichnung", { exact: true }).fill(name);
    // Formularfeld (die Werkzeugleiste hat ebenfalls eine Auswahl „Kategorie“ als Filter)
    await page.locator(`select[name="categoryId"]`).selectOption({ label: `${cat} neu` });
    await page.getByLabel("Preis (€, brutto)").fill("12,00");
    await page.getByRole("button", { name: "Anlegen" }).click();
    await expect(page.getByText("Gespeichert.")).toBeVisible();
  };
  await neu(`Erste ${run}`);
  await page.goto("/einstellungen/leistungen?sort=name");
  await page.getByRole("button", { name: `Erste ${run} archivieren` }).click();
  // Liste „Aktiv“ ohne den archivierten Eintrag = Aktion fertig
  await expect(page.getByRole("button", { name: `Erste ${run} archivieren` })).toHaveCount(0);
  await page.goto("/einstellungen/leistungen?status=archiviert&sort=name");
  await expect(page.getByText(`${code}_archiv`, { exact: true }).first()).toBeVisible();
  await neu(`Zweite ${run}`);
  await page.goto(`/einstellungen/leistungen?sort=name&q=${code}`);
  await expect(page.getByRole("heading", { name: `Zweite ${run}` })).toBeVisible();

  // früher (vor der Kürzel-Freigabe) archivierte Leistung blockiert ihr Kürzel → Hinweis im Archiv, Freigeben per Knopf
  const early = `Y${run.slice(-4).toUpperCase()}`;
  await withDemoOrg((q, org) => q("insert into services (organization_id, code, name, price_cents, active) values ($1, $2, $3, 100, false)", [org, early, `Früh ${run}`]));
  await page.goto("/einstellungen/leistungen?status=archiviert&sort=name");
  const note = page.getByRole("note").filter({ hasText: "blockier" });
  await expect(note).toContainText(early);
  await note.getByRole("button", { name: "Kürzel freigeben" }).click();
  await expect(page.getByText(/Kürzel freigegeben\./)).toBeVisible();
  await expect(page.getByText(`${early}_archiv`, { exact: true }).first()).toBeVisible();
});

test("Heute: Hinweis „Bestand knapp“ mit Link zum Nachbestellen", async () => {
  // Bestand > 0: der Hinweis muss den echten Bestand zeigen (früher immer 0, siehe stockSum in src/server/products.ts)
  await insertLowStockProduct(`Fußcreme ${run}`, 2, 5);
  await page.goto("/heute");
  const hint = page.getByRole("status").filter({ hasText: "Bestand knapp" });
  await expect(hint).toContainText(`E2E Fußcreme ${run} (2 von mind. 5)`);
  await hint.getByRole("link", { name: "nachbestellen" }).click();
  await expect(page).toHaveURL(/\/produkte\/nachbestellen$/);
});

test("Abo kündigen und Kündigung zurücknehmen (Testmodus), Hinweis unter Daten & Kündigung", async () => {
  await page.goto("/einstellungen/daten");
  await expect(page.getByText(/Der Löschantrag gilt\s+zugleich als Kündigung deines Abos zum Ende des laufenden Abrechnungszeitraums/)).toBeVisible();
  await expect(page.getByText(/Ist\s+das Abo bereits beendet, kannst du bis zur Löschung lesen und exportieren\. Ohne Löschantrag bleibt die Praxis nach Vertragsende im\s+Nur-Lesen-Modus, bis du wieder einen Tarif wählst – höchstens 12 Monate\./)).toBeVisible();
  // Buchhaltung E2/E6: Kassenabmeldung und Inhalt des Exports
  await expect(page.getByTestId("kassenabmeldung")).toContainText("§ 146a Abs. 4 AO");
  await expect(page.getByTestId("kassenabmeldung")).toContainText("war die Kasse noch nicht gemeldet, melde Anschaffung und Außerbetriebnahme zusammen");
  await expect(page.getByTestId("export-belege")).toContainText("Original-PDF mit Prüfsumme");
  const restore = await setDemoBilling({ plan: "praxis", subscriptionStatus: "active", stripeSubscriptionId: `sub_mock_e2e${run}` });
  try {
    await page.goto("/einstellungen/abo");
    await expect(page.getByRole("heading", { name: "Abo kündigen" })).toBeVisible();
    // laufendes (Pseudo-)Abo: Kostenlos-Wechsel verweist auf „Abo kündigen“
    await expect(page.getByText("Bitte zuerst das bezahlte Abo kündigen („Abo kündigen“ auf dieser Seite).", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Kostenlos weiter nutzen" })).toBeDisabled();
    await page.getByRole("button", { name: "Abo kündigen …" }).click();
    await page.getByRole("button", { name: "Abo zum Periodenende kündigen" }).click();
    // Bestätigung ist Pflicht (required) – erst mit Haken wird gekündigt
    await expect(page.getByTestId("abo-gekuendigt")).toHaveCount(0);
    await page.getByLabel(/Ich kündige das Abo zum/).check();
    await page.getByRole("button", { name: "Abo zum Periodenende kündigen" }).click();
    await expect(page.getByTestId("abo-gekuendigt")).toContainText("gekündigt");
    await page.getByRole("button", { name: "Kündigung zurücknehmen" }).click();
    await expect(page.getByText("Die Kündigung ist zurückgenommen – dein Abo läuft weiter.").or(page.getByRole("button", { name: "Abo kündigen …" }))).toBeVisible();
    await expect(page.getByTestId("abo-gekuendigt")).toHaveCount(0);
  } finally {
    await restore();
  }
  // Nebenwirkung der Pseudo-Abo-ID: Ist das Abo beendet, blockiert die verbliebene ID den Kostenlos-Wechsel nicht
  const restoreEnded = await setDemoBilling({ plan: "praxis", subscriptionStatus: "canceled", stripeSubscriptionId: `sub_mock_e2e${run}` });
  try {
    await page.goto("/einstellungen/abo");
    await expect(page.getByRole("heading", { name: "Kostenlos weiter nutzen" })).toBeVisible();
    await expect(page.getByText("Bitte zuerst das bezahlte Abo kündigen", { exact: false })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Abo kündigen" })).toHaveCount(0);
  } finally {
    await restoreEnded();
  }
});

test("Schnittstellen: externer KI-Anbieter nur mit Datenschutz-Bestätigung der Inhaber:in; ungültige Bestätigung → Hinweis auf „Heute“", async () => {
  const llmForm = () => page.locator('form:has(input[name="provider"][value="llm"]):has(select[name="status"])');
  const box = () => llmForm().getByRole("checkbox", { name: /zur Verschwiegenheit nach § 203 Abs\. 4 StGB verpflichtet/ });
  // Abschnitte sind eingeklappt; die Sprungmarke öffnet das KI-Sprachmodell
  await page.goto("/einstellungen/schnittstellen#llm");
  // Häkchen ist nie vorbelegt
  await expect(box()).not.toBeChecked();
  await llmForm().locator('select[name="status"]').selectOption("connected");
  // ohne eigene Basis-URL (Plattform-Anbieter): nur das Modell als Ziel, damit der Test keine DNS-Auflösung braucht
  await llmForm().locator('input[name="config_baseUrl"]').fill("");
  await llmForm().locator('input[name="config_model"]').fill("modell-a");
  await llmForm().getByRole("button", { name: "Speichern" }).click();
  await expect(llmForm().getByRole("alert")).toContainText("Datenschutz-Bestätigung");
  await box().check();
  await llmForm().getByRole("button", { name: "Speichern" }).click();
  await expect(llmForm().getByRole("status")).toContainText("KI-Sprachmodell gespeichert.");
  await page.reload();
  await expect(llmForm().getByText(/^Bestätigt am \d{2}\.\d{2}\.\d{4}.* für den Plattform-Anbieter \(Modell modell-a\)/)).toBeVisible();
  await expect(box()).not.toBeChecked();
  // anderes Modell ohne neue Bestätigung → abgelehnt
  await llmForm().locator('input[name="config_model"]').fill("modell-b");
  await llmForm().getByRole("button", { name: "Speichern" }).click();
  await expect(llmForm().getByRole("alert")).toContainText("Datenschutz-Bestätigung");
  // Bestätigung mit altem Wortlaut (z. B. vor dem Update) → KI pausiert, Hinweis auf „Heute“
  await withDemoOrg((q, org) =>
    q("update integration_connections set config = jsonb_set(config, '{dataProcessingApproval,version}', '\"ki-avv-eu-kein-training-v1\"') where organization_id = $1 and provider = 'llm'", [org]),
  );
  await page.goto("/heute");
  await expect(page.getByText("KI-Funktionen pausiert: Bitte unter Einstellungen → Schnittstellen die Datenschutz-Bestätigung erneuern.")).toBeVisible();
  // zurück auf „aus“ (ohne Häkchen erlaubt, Bestätigung wird entfernt) – danach kein Hinweis mehr
  await page.goto("/einstellungen/schnittstellen#llm");
  await llmForm().locator('select[name="status"]').selectOption("disconnected");
  await llmForm().locator('input[name="config_baseUrl"]').fill("");
  await llmForm().locator('input[name="config_model"]').fill("");
  await llmForm().getByRole("button", { name: "Speichern" }).click();
  await expect(llmForm().getByRole("status")).toContainText("KI-Sprachmodell gespeichert.");
  await page.goto("/heute");
  await expect(page.getByText(/KI-Funktionen pausiert/)).toHaveCount(0);
});

test("Anamnese: IWGDF-Klasse ist reines Eingabefeld, kein Vorschlag, Messwerte setzen kein Merkmal „Neuropathie“", async () => {
  await page.goto(`${patientUrl}/anamnese`);
  if (await page.locator("dialog[open]").count()) await page.keyboard.press("Escape");
  await page.getByLabel("Diabetes mellitus", { exact: false }).first().check();
  const klasse = page.getByLabel("Einstufung durch die Fachkraft");
  await expect(klasse).toBeVisible();
  // auffällige Angaben, aus denen früher Klasse 3 und „Neuropathie“ errechnet wurden
  await page.getByLabel(/pAVK/).first().check();
  await page.getByLabel(/Ulkus/).first().check();
  await page.getByLabel(/Heute getestet/).check();
  await page.getByLabel("Monofilament links").selectOption("absent");
  await page.getByLabel("Stimmgabel rechts (0–8)").fill("1");
  await expect(klasse).toHaveValue("");
  await expect(klasse.locator("option")).toHaveText(["– nicht eingestuft –", "0 – sehr geringes Risiko", "1 – geringes Risiko", "2 – mittleres Risiko", "3 – hohes Risiko"]);
  await expect(page.locator("form", { hasText: "Als neue Version speichern" })).not.toContainText("Vorschlag");
  // Nachschlagetabelle: zugeklappt, statisch, mit Quelle
  const tabelle = page.locator("details", { hasText: "IWGDF-Risikoklassen laut Leitlinie (zum Nachschlagen)" });
  await expect(tabelle.getByRole("table")).toBeHidden();
  await tabelle.locator("summary").click();
  await expect(tabelle.getByRole("row")).toHaveCount(5);
  await expect(tabelle).toContainText("Die Software bewertet nicht; die Einstufung nimmst du vor.");
  await expect(tabelle).toContainText("Quelle: IWGDF-Leitlinie 2023");
  await page.getByRole("button", { name: "Als neue Version speichern" }).click();
  await expect(page).toHaveURL(/\/anamnese\?gespeichert=1/);
  const aktuell = page.locator("dl").first();
  await expect(aktuell).toContainText("Monofilament li aufgehoben");
  await expect(aktuell).not.toContainText("IWGDF-Risikoklasse");
  // Akte: Diabetes und pAVK übernommen (angekreuzt), „Neuropathie“ nicht (nur Messwerte)
  await page.goto(patientUrl);
  if (await page.locator("dialog[open]").count()) await page.keyboard.press("Escape");
  await expect(page.getByText("pAVK", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Neuropathie", { exact: true })).toHaveCount(0);
});

test("Abmelden", async () => {
  await page.goto("/heute");
  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/kunden");
  await expect(page).toHaveURL(/\/login$/);
});

test("keine Konsolenfehler", async () => {
  expect(consoleErrors).toEqual([]);
});
