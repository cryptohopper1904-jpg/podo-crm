/**
 * Praxis-Alltag: eigene Textbausteine (Einstellungen + Einfügen in der Doku), Folgetermin direkt nach der Doku,
 * Terminzettel und Kalenderdatei ohne Leistung, Aufgaben auf „Heute“ (anlegen mit Link zur Akte, abhaken, zurückholen).
 * Demo-Praxis (scripts/seed-demo.ts), eigene Person je Lauf.
 */
import { expect, test, type Page } from "@playwright/test";
import { loginDemoWithFreshTotp, withDemoOrg } from "./support";

const run = Date.now().toString(36);
const lastName = `Alltag-${run}`;
const snippetTitle = `E2E-Baustein ${run}`;
const snippetBody = `Eigener Text der Praxis (${run})`;
const taskTitle = `E2E Rückruf ${run}`;

test.describe.configure({ mode: "serial" });

let page: Page;
let patientId = "";
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  patientId = await withDemoOrg(async (q, org) => {
    // frühere Läufe gegen dieselbe Datenbank: deren Bausteine entfernen (leerer Zustand prüfbar)
    await q("delete from doc_snippets where organization_id = $1 and title like 'E2E-Baustein %'", [org]);
    const n = (await q("select coalesce(max(number), 0) + 1 as n from patients where organization_id = $1", [org])).rows[0].n;
    const p = await q("insert into patients (organization_id, number, last_name, first_name, visit_interval_weeks) values ($1, $2, $3, 'Erna', 4) returning id", [org, n, lastName]);
    return p.rows[0].id as string;
  });
  const context = await browser.newContext();
  page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`${page.url()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`));
  await loginDemoWithFreshTotp(page);
});

test.afterAll(async () => {
  await page.context().close();
});

test("Kalender abonnieren: Link erzeugen, Anbieter-Knöpfe, Abruf ohne Anmeldung, abschalten", async ({ playwright }) => {
  await page.goto("/einstellungen/kalender");
  const card = page.locator("#abonnieren");
  await card.getByRole("button", { name: /^Link (neu )?erzeugen$/ }).click();
  await expect(card.getByText(/^Link erzeugt\./)).toBeVisible();
  const url = (await card.locator("code").innerText()).trim();
  await expect(card.getByRole("link", { name: /^Apple/ })).toHaveAttribute("href", url.replace(/^https?:/, "webcal:"));
  for (const name of ["Google Kalender", "Outlook (Microsoft 365)"]) await expect(card.getByRole("link", { name })).toHaveAttribute("href", /^https:/);
  // wie eine Kalender-App: ohne Cookies
  const anon = await playwright.request.newContext();
  const path = new URL(url).pathname;
  const res = await anon.get(new URL(path, page.url()).href);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain("BEGIN:VCALENDAR");
  await card.getByRole("button", { name: "Abo abschalten" }).click();
  await expect(card.locator("code")).toHaveCount(0);
  await expect(card.getByText(/^Kalender-Abo abgeschaltet/)).toBeVisible();
  expect((await anon.get(new URL(path, page.url()).href)).status()).toBe(404);
  await anon.dispose();
});

test("Textbausteine: leerer Zustand erklärt das Anlegen, Baustein anlegen", async () => {
  await page.goto("/einstellungen/textbausteine");
  await expect(page.getByRole("heading", { name: "Textbausteine", exact: true })).toBeVisible();
  const others = await withDemoOrg(async (q, org) => Number((await q("select count(*)::int as n from doc_snippets where organization_id = $1", [org])).rows[0].n));
  if (others === 0) await expect(page.getByText("PodoHero bringt keine fertigen medizinischen Texte mit")).toBeVisible();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Anlegen" }) });
  await form.getByLabel("Titel").fill(snippetTitle);
  await form.getByLabel("Text", { exact: true }).fill(snippetBody);
  await form.getByLabel("Passt zu Feld (optional)").selectOption({ label: "Befund" });
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("heading", { name: snippetTitle })).toBeVisible();
});

test("Doku: Baustein in das angeklickte Feld einfügen, danach Vorschlag „Nächsten Termin vergeben“", async () => {
  await page.goto(`/kunden/${patientId}/doku/neu`);
  const picker = page.getByLabel("Textbaustein einfügen");
  // ohne Klick: Ziel ist „Befund“
  await picker.selectOption({ label: snippetTitle });
  const findings = page.getByLabel("Befund", { exact: true });
  await expect(findings).toHaveValue(snippetBody);
  await expect(page.getByText(`„${snippetTitle}“ in „Befund“ eingefügt.`)).toBeVisible();
  // anderes Feld anklicken → dort an der Schreibmarke einfügen
  const reaction = page.getByLabel("Reaktion / Besonderheiten");
  await reaction.fill("Vorher.");
  await picker.selectOption({ label: snippetTitle });
  await expect(reaction).toHaveValue(`Vorher. ${snippetBody}`);
  await expect(findings).toHaveValue(snippetBody);

  await page.getByLabel(/Ich habe die Angaben geprüft/).check();
  await page.getByRole("button", { name: /Prüfen und abschließen/ }).click();
  await expect(page).toHaveURL(/\/doku\/[0-9a-f-]{36}\?gespeichert=1/);

  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Nächsten Termin vergeben" }) });
  await expect(card.getByText(/in 4 Wochen – Wunsch-Intervall aus der Akte/)).toBeVisible();
  const date = await card.getByLabel("Datum").inputValue();
  expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const days = Math.round((new Date(`${date}T12:00:00Z`).getTime() - Date.now()) / 86400_000);
  expect(days).toBeGreaterThanOrEqual(27);
  expect(days).toBeLessThanOrEqual(34); // 4 Wochen, Wochenende und Feiertage übersprungen
  await card.getByRole("button", { name: "Termin vergeben" }).click();
  await expect(page).toHaveURL(new RegExp(`/kalender/neu\\?patient=${patientId}&datum=${date}`));
  await expect(page.locator('form input[name="date"]')).toHaveValue(date);
  await expect(page.getByText(lastName).first()).toBeVisible();
});

test("Terminzettel und Kalenderdatei: nur Name, Zeit und Praxis – keine Leistung", async () => {
  const startsAt = new Date(Date.now() + 9 * 86400_000);
  startsAt.setUTCHours(9, 0, 0, 0);
  const apptId = await withDemoOrg(async (q, org) => {
    const r = await q(
      "insert into appointments (organization_id, patient_id, starts_at, ends_at, status, title, notes) values ($1, $2, $3, $3::timestamptz + interval '45 minutes', 'planned', 'Nagelspange E2E', 'vertrauliche Notiz') returning id",
      [org, patientId, startsAt.toISOString()],
    );
    return r.rows[0].id as string;
  });

  await page.goto(`/kunden/${patientId}`);
  const upcoming = page.locator("section").filter({ has: page.getByRole("heading", { name: "Kommende Termine" }) });
  await expect(upcoming.getByRole("link", { name: "Kalenderdatei (.ics)" })).toBeVisible();
  await upcoming.getByRole("link", { name: "Terminzettel drucken" }).click();
  await expect(page).toHaveURL(new RegExp(`/kunden/${patientId}/terminzettel$`));
  const slip = page.locator("article");
  await expect(slip.getByText("Ihr nächster Termin")).toBeVisible();
  await expect(slip.getByText(`Erna ${lastName}`, { exact: true })).toBeVisible();
  await expect(slip.getByText("Wenn Sie den Termin nicht wahrnehmen können, sagen Sie bitte rechtzeitig ab.")).toBeVisible();
  await expect(slip.getByRole("button", { name: "Terminzettel drucken" })).toBeVisible();
  await expect(slip).not.toContainText("Nagelspange");
  await expect(slip).not.toContainText("vertrauliche Notiz");

  // am Termin: beide Knöpfe, Zettel nur für diesen Termin
  await page.goto(`/kalender/termin/${apptId}`);
  const nav = page.getByRole("navigation", { name: "Für die Patient:in" });
  await expect(nav.getByRole("link", { name: "Terminzettel drucken" })).toHaveAttribute("href", `/kunden/${patientId}/terminzettel?termin=${apptId}`);
  await expect(nav.getByRole("link", { name: "Kalenderdatei (.ics)" })).toHaveAttribute("href", `/api/patients/${patientId}/termine?termin=${apptId}`);

  const res = await page.request.get(`/api/patients/${patientId}/termine?termin=${apptId}`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/calendar");
  expect(res.headers()["content-disposition"]).toMatch(/^attachment; filename="termin-\d{4}-\d{2}-\d{2}\.ics"$/);
  expect(res.headers()["cache-control"]).toContain("no-store");
  const ics = (await res.text()).replace(/\r\n /g, "");
  expect(ics).toContain("SUMMARY:Termin Praxis ");
  expect(ics).toContain(`DTSTART:${startsAt.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
  expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(ics).not.toContain("Nagelspange");
  expect(ics).not.toContain("vertrauliche");
  expect(ics).not.toContain(lastName);

  // fremde bzw. unbekannte Person: nichts
  expect((await page.request.get("/api/patients/00000000-0000-4000-8000-000000000000/termine")).status()).toBe(404);
  expect((await page.request.get(`/api/patients/${patientId}/termine?termin=00000000-0000-4000-8000-000000000000`)).status()).toBe(404);
});

test("Nach der Doku mit vorhandenem Folgetermin: Hinweis statt Vorschlag", async () => {
  await page.goto(`/kunden/${patientId}/doku/neu`);
  await page.getByLabel("Befund", { exact: true }).fill("Zweiter Eintrag (E2E)");
  await page.getByLabel(/Ich habe die Angaben geprüft/).check();
  await page.getByRole("button", { name: /Prüfen und abschließen/ }).click();
  await expect(page).toHaveURL(/\/doku\/[0-9a-f-]{36}\?gespeichert=1/);
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Nächsten Termin vergeben" }) });
  await expect(card.getByText("Der nächste Termin steht schon:")).toBeVisible();
  await expect(card.getByRole("link", { name: "Terminzettel drucken" })).toBeVisible();
});

test("Aufgaben auf „Heute“: aus der Akte anlegen, abhaken, wieder öffnen", async () => {
  await page.goto(`/kunden/${patientId}`);
  await page.getByRole("link", { name: "Aufgabe", exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/heute\\?aufgabe=${patientId}#aufgaben`));
  const card = page.locator("section#aufgaben");
  await expect(card.getByText("Keine Gesundheitsangaben in den Titel schreiben.")).toBeVisible();
  await expect(card.getByText(`Erna ${lastName}`)).toBeVisible();
  await card.getByRole("button", { name: "Aufgabe anlegen" }).click();
  await expect(card.getByText("Bitte einen Titel angeben.").first()).toBeVisible();
  await card.getByLabel("Titel").fill(taskTitle);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
  await card.getByLabel("Fällig am (optional)").fill(today);
  await card.getByRole("button", { name: "Aufgabe anlegen" }).click();
  const item = card.locator("li").filter({ hasText: taskTitle });
  await expect(item).toBeVisible();
  await expect(item.getByText("heute fällig")).toBeVisible();
  await expect(item.getByRole("link", { name: `Akte Erna ${lastName}` })).toHaveAttribute("href", `/kunden/${patientId}`);
  await expect(card.getByLabel("Titel")).toHaveValue("");
  // nach dem Anlegen: Meldung bleibt, Adresse ohne ?aufgabe=, nächste Aufgabe hängt nicht mehr an der Akte
  await expect(card.getByText("Aufgabe angelegt.")).toBeVisible();
  await expect(page).toHaveURL(/\/heute#aufgaben$/);
  await expect(card.getByRole("link", { name: "Link entfernen" })).toHaveCount(0);
  // Hygiene-Aufgabe (Demo-Daten): sichtbar, aber nicht abhakbar
  const hygiene = card.locator("li").filter({ hasText: "Sterilisator: Validierung" });
  await expect(hygiene.getByRole("link", { name: "Im Bereich Hygiene erledigen" })).toBeVisible();
  await expect(hygiene.getByRole("button")).toHaveCount(0);

  await card.getByRole("button", { name: `Erledigt: ${taskTitle}` }).click();
  await expect(card.getByRole("button", { name: `Erledigt: ${taskTitle}` })).toHaveCount(0);
  await card.getByText(/Zuletzt erledigt/).click();
  await card.getByRole("button", { name: `Wieder öffnen: ${taskTitle}` }).click();
  await expect(card.getByRole("button", { name: `Erledigt: ${taskTitle}` })).toBeVisible();
  await card.getByRole("button", { name: `Erledigt: ${taskTitle}` }).click();
  await expect(card.getByRole("button", { name: `Erledigt: ${taskTitle}` })).toHaveCount(0);
});

test("Textbaustein wieder löschen, keine Konsolenfehler", async () => {
  await page.goto("/einstellungen/textbausteine");
  const row = page.locator("li").filter({ has: page.getByRole("heading", { name: snippetTitle }) });
  await row.getByText("Ändern oder löschen").click();
  await row.getByRole("button", { name: "Textbaustein löschen" }).click();
  await expect(page.getByRole("heading", { name: snippetTitle })).toHaveCount(0);
  expect(errors, errors.join("\n")).toEqual([]);
});
