/**
 * Abläufe aus der UI/UX-Überarbeitung: Tagesabschluss in drei Schritten (ungültige Eingaben halten auf), „⋯“-Menü der
 * Terminzeile (Fokus, Tab, keine doppelte Statusänderung), Rechnungsdruck über mehrere Seiten, Kennzahlen bei 360 px,
 * Fehler am Personenfeld der neuen Rechnung, Telefon-Anfrage im Posteingang, Warteliste, Quittung unter „Behandlung“,
 * AVV-Löschhinweis. Läuft in einer eigenen Praxis (createOwnPractice) – der Tagesabschluss lässt sich nicht zurücknehmen.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { berlinDateIso, berlinToUtc } from "../src/lib/format";
import { createOwnPractice, loginAndSetupTotp, type OwnPractice } from "./support";

const TODAY = berlinDateIso();
const LINES = 70;
let page: Page;
let p: OwnPractice;
let invoiceId = "";
const patients: Record<string, string> = {};
const appts: Record<string, string> = {};

const valid = (l: Locator) => l.evaluate((el: HTMLInputElement) => el.checkValidity());

test.beforeAll(async ({ browser }) => {
  p = await createOwnPractice();
  await p.asOrg(async (c) => {
    const one = async (sql: string, params: unknown[]) => (await c.query(sql, params)).rows[0].id as string;
    const heim = await one("insert into billing_contacts (organization_id, kind, name) values ($1,'care_home','Heim Sonnenschein') returning id", [p.org]);
    await one("insert into billing_contacts (organization_id, kind, name) values ($1,'care_home','Heim Abendrot') returning id", [p.org]);
    await c.query("insert into services (organization_id, code, name, price_cents, requires_therapeutic_purpose) values ($1,'PK','Podologische Komplexbehandlung',4500,false)", [p.org]);
    const names = ["Anton", "Berta", "Cora"];
    for (const [i, n] of names.entries()) {
      patients[n] = await one(
        "insert into patients (organization_id, number, first_name, last_name, phone_mobile, billing_contact_id) values ($1,$2,$3,'Beispiel','0151 0000000',$4) returning id",
        [p.org, i + 1, n, n === "Berta" ? heim : null],
      );
    }
    const appt = (key: string, time: string, patient: string, status: string) =>
      one("insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, source, title) values ($1,$2,$3,$4::timestamptz,$4::timestamptz + interval '30 minutes',$5,'manual','Behandlung') returning id", [
        p.org,
        patients[patient],
        p.user,
        berlinToUtc(TODAY, time).toISOString(),
        status,
      ]).then((id) => (appts[key] = id));
    await appt("done", "08:00", "Cora", "done");
    await appt("first", "09:00", "Anton", "planned");
    await appt("second", "10:00", "Berta", "planned");
    await c.query("insert into messages (organization_id, channel, direction, from_address, subject, body, status) values ($1,'phone','inbound','030 1234567','Neue Online-Buchung (unbestätigt)','E2E Rückrufbitte','new')", [p.org]);
    await c.query("insert into waitlist (organization_id, patient_id, dayparts, note) values ($1,$2,'{morning}','E2E Notiz')", [p.org, patients.Anton]);
    // ausgestellte Rechnung über mehrere Druckseiten, überwiesen (12.345,60 € „Heute kassiert“)
    invoiceId = await one("insert into invoices (organization_id, patient_id, status, service_date) values ($1,$2,'draft',$3) returning id", [p.org, patients.Anton, TODAY]);
    await c.query(
      "insert into invoice_lines (organization_id, invoice_id, description, unit_price_cents, total_cents, vat_rate, position) select $1, $2, 'E2E Position ' || lpad(i::text, 3, '0') || ' Podologische Behandlung mit ausführlicher Beschreibung', 17636 + case when i = 1 then 40 else 0 end, 17636 + case when i = 1 then 40 else 0 end, 0, i from generate_series(1, $3) i",
      [p.org, invoiceId, LINES],
    );
    await c.query("update invoices set status='issued', number='R2026-9001', issued_at=$2, due_at=$2, total_cents=1234560, net_cents=1234560 where id=$1", [invoiceId, TODAY]);
    await c.query("insert into payments (organization_id, invoice_id, method, amount_cents) values ($1,$2,'transfer',1234560)", [p.org, invoiceId]);
    await c.query("update invoices set status='paid', paid_cents=1234560 where id=$1", [invoiceId]);
  });
  // ohne Service Worker – sonst sieht page.route die Anfragen der Seite nicht
  page = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  await loginAndSetupTotp(page, p.email);
  if (await page.locator("dialog[open]").count()) await page.keyboard.press("Escape");
});

test.afterAll(async () => {
  await page?.context().close();
  await p?.end();
});

test("Kennzahlen: „12.345,60 €“ bleibt bei 360 px einzeilig in der Kachel", async () => {
  for (const width of [360, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/heute");
    const value = page.locator("[data-stat-value]", { hasText: "12.345,60" });
    await expect(value).toBeVisible();
    const m = await value.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return { lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size, text: range.getBoundingClientRect().width, box: el.getBoundingClientRect().width, font: parseFloat(getComputedStyle(el).fontSize) };
    });
    expect(m.lines, `${width}px`).toBe(1);
    expect(m.text, `${width}px`).toBeLessThanOrEqual(m.box + 0.5);
    expect(m.font, `${width}px`).toBeGreaterThanOrEqual(17);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("„⋯“-Menü: über der nächsten Zeile, Tab hinaus schließt, Escape und Auswahl geben den Fokus zurück", async () => {
  await page.goto("/heute");
  const row = page.locator("[data-appt-row]", { hasText: "Anton Beispiel" });
  const more = row.getByRole("button", { name: /^Weitere Aktionen/ });
  const menu = row.locator("[data-more-menu]");
  await expect(menu).toBeHidden();
  await more.click();
  const items = menu.getByRole("button");
  await expect(items.first()).toBeVisible();
  // jeder Eintrag ist wirklich oben (nicht von der folgenden Terminzeile verdeckt)
  for (const item of await items.all()) {
    expect(await item.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  // per Tastatur öffnen und mit Tab hinter den letzten Eintrag
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await items.last().focus();
  await page.keyboard.press("Tab");
  await expect(menu).toBeHidden();
});

test("„Nicht da“: Fokus zurück, Sperre bis zur Antwort, genau eine Statusänderung", async () => {
  await page.goto("/heute");
  const row = page.locator("[data-appt-row]", { hasText: "Anton Beispiel" });
  const more = row.getByRole("button", { name: /^Weitere Aktionen/ });
  const noShow = row.getByRole("button", { name: "Nicht da" });
  // Antwort zurückhalten, damit der Zustand während der Anfrage prüfbar ist
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let posts = 0;
  await page.route("**/heute", async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      await gate;
    }
    await route.continue();
  });
  await more.click();
  await noShow.click();
  await expect(more).toBeFocused();
  await expect(noShow).toBeHidden();
  await more.click();
  await expect(noShow).toBeDisabled();
  await noShow.click({ force: true });
  await more.focus();
  release();
  await expect(page.getByText(/als „nicht erschienen“ markiert/)).toBeVisible();
  await page.unroute("**/heute");
  expect(posts).toBe(1);
  const log = await p.asOrg((c) => c.query("select count(*)::int as n from audit_log where organization_id = $1 and entity_id = $2 and action like 'appointment.%'", [p.org, appts.first]));
  expect(log.rows[0].n).toBe(1);
  await expect(more).toBeFocused();
});

test("„Absagen“: das Menü verschwindet mit, der Fokus landet auf der ersten Aktion der Zeile", async () => {
  await page.goto("/heute");
  const row = page.locator("[data-appt-row]", { hasText: "Berta Beispiel" });
  const more = row.getByRole("button", { name: /^Weitere Aktionen/ });
  await more.click();
  await row.getByRole("button", { name: "Absagen" }).click();
  await expect(page.getByText(/Termin 10:00 Berta Beispiel abgesagt\./)).toBeVisible();
  await expect(more).toHaveCount(0);
  await expect.poll(() => row.evaluate((el) => el.contains(document.activeElement))).toBe(true);
});

test("Tagesabschluss: drei Schritte, ungültige Eingaben halten jeden Schritt auf", async () => {
  await page.goto("/kasse");
  const heading = (name: string) => page.getByRole("heading", { name, exact: true });
  const next = page.getByRole("button", { name: /^Weiter: / });
  const opening = page.locator('input[name="opening"]');
  const fifty = page.locator('input[name="d_5000"]');
  await expect(heading("1 · Bargeld zählen")).toBeVisible();
  // Schritt 1: Anfangsbestand kein Betrag, dann ungültige Stückzahlen
  for (const bad of ["abc", "-5", "200000"]) {
    await opening.fill(bad);
    await next.click();
    await expect(heading("1 · Bargeld zählen")).toBeVisible();
    await expect(opening).toBeFocused();
    expect(await valid(opening)).toBe(false);
  }
  await opening.fill("100,00");
  for (const bad of ["1.5", "-1", "100001"]) {
    await fifty.fill(bad);
    await next.click();
    await expect(heading("1 · Bargeld zählen")).toBeVisible();
    await expect(fifty).toBeFocused();
  }
  await fifty.fill("1");
  await next.click();
  // Schritt 2: 50 € gezählt, 100 € Soll → Begründung ist Pflicht; ebenso der Buchungstag
  await expect(heading("2 · Prüfen")).toBeVisible();
  const reason = page.getByLabel(/^Begründung der Differenz/);
  await next.click();
  await expect(reason).toBeFocused();
  await reason.fill("Wechselgeld fehlt");
  const day = page.locator('input[name="businessDate"]');
  await day.fill("");
  await next.click();
  await expect(heading("2 · Prüfen")).toBeVisible();
  await day.fill(TODAY);
  await next.click();
  // Schritt 3: ohne Bestätigung kein Abschluss
  await expect(heading("3 · Abschließen")).toBeVisible();
  const submit = page.getByRole("button", { name: /^Tagesabschluss erstellen/ });
  await submit.click();
  await expect(page).toHaveURL(/\/kasse$/);
  const count = () => p.asOrg((c) => c.query("select counted_cash_cents, difference_cents from cash_closings where organization_id = $1", [p.org]));
  expect((await count()).rows).toHaveLength(0);
  await page.getByRole("checkbox", { name: /^Bestand gezählt/ }).check();
  await submit.click();
  await expect(page).toHaveURL(/\/kasse\/abschluss\/[0-9a-f-]{36}/);
  expect((await count()).rows).toEqual([{ counted_cash_cents: 5000, difference_cents: -5000 }]);
});

test("Rechnungsdruck: mehrseitig, keine Position und kein Betrag abgeschnitten", async () => {
  await page.setViewportSize({ width: 390, height: 844 }); // schmalster Fall: Tabelle scrollt am Bildschirm
  await page.goto(`/rechnungen/${invoiceId}`);
  // Die Seite wird gestreamt: erst messen, wenn der Beleg wirklich sichtbar ist (vorher steckt er in einem hidden-Block)
  await expect(page.locator(".invoice-sheet td", { hasText: "E2E Position 070" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  // Druckbreite A4 abzüglich Rand
  await page.setViewportSize({ width: 680, height: 900 });
  const cut = await page.locator(".invoice-sheet").evaluate((sheet) => {
    const bad: string[] = [];
    for (const td of sheet.querySelectorAll("td")) {
      const r = td.getBoundingClientRect();
      for (let el = td.parentElement; el && el !== document.documentElement; el = el.parentElement) {
        const s = getComputedStyle(el);
        const b = el.getBoundingClientRect();
        if ((s.overflowX !== "visible" && (r.right > b.right + 1 || r.left < b.left - 1)) || (s.overflowY !== "visible" && r.bottom > b.bottom + 1)) bad.push(`${td.textContent} in ${el.className}`);
      }
      if (r.right > window.innerWidth + 1) bad.push(`${td.textContent} über den Seitenrand`);
    }
    return bad;
  });
  expect(cut).toEqual([]);
  const scroller = page.locator(".invoice-sheet .podo-scroll").first();
  expect(await scroller.evaluate((el) => getComputedStyle(el).overflowX)).toBe("visible");
  await expect(page.locator(".invoice-sheet td", { hasText: /E2E Position/ })).toHaveCount(LINES);
  const pdf = await PDFDocument.load(await page.pdf({ format: "A4", preferCSSPageSize: true, path: process.env.E2E_PDF_OUT }));
  expect(pdf.getPageCount()).toBeGreaterThanOrEqual(4);
  await page.emulateMedia({ media: null });
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("Neue Rechnung: Fehler am Personenfeld, von Hand gesetzter Empfänger bleibt bis zum echten Personenwechsel", async () => {
  await page.goto("/rechnungen/neu");
  const search = page.getByRole("combobox", { name: "Patient:in" });
  const receiver = page.locator('select[name="billingContactId"]');
  const choose = async (name: string) => {
    await search.fill(name);
    await page.getByRole("option", { name: new RegExp(name) }).first().click();
  };
  // Position gewählt, Person fehlt
  await page.getByLabel("Pos. 1: Leistung – Kürzel").fill("pk");
  await page.getByRole("button", { name: "Rechnung ausstellen" }).click();
  await expect(search).toHaveAttribute("aria-invalid", "true");
  await expect(search).toHaveAccessibleDescription(/Bitte eine Patient:in wählen/);
  await choose("Berta");
  await expect(page.locator('[id$="-fehler"]')).toHaveCount(0);
  await expect(receiver.locator("option:checked")).toHaveText("Heim Sonnenschein");
  await receiver.selectOption({ label: "Heim Abendrot" });
  // „ändern“ und dieselbe Person: Empfänger bleibt
  await page.getByRole("button", { name: /^ändern/ }).click();
  await expect(receiver.locator("option:checked")).toHaveText("Heim Abendrot");
  await choose("Berta");
  await expect(receiver.locator("option:checked")).toHaveText("Heim Abendrot");
  // andere Person: deren Empfänger (keiner)
  await page.getByRole("button", { name: /^ändern/ }).click();
  await choose("Anton");
  await expect(receiver).toHaveValue("");
});

test("Posteingang: Telefon-Anfrage mit „Anrufen“ und „Erledigt“ statt „Antwort senden“", async () => {
  await page.goto("/posteingang");
  const card = page.locator("section", { hasText: "E2E Rückrufbitte" }).last();
  await expect(card.getByRole("link", { name: "Anrufen" })).toHaveAttribute("href", "tel:+49301234567");
  await expect(card.getByRole("button", { name: "Antwort senden" })).toHaveCount(0);
  await card.getByRole("button", { name: "Erledigt" }).click();
  await expect.poll(async () => (await p.asOrg((c) => c.query("select status from messages where organization_id = $1 and body = 'E2E Rückrufbitte'", [p.org]))).rows[0].status).not.toBe("new");
});

test("Behandlung: erledigter Termin mit „Quittung“ wie auf „Heute“", async () => {
  for (const path of ["/heute", "/doku"]) {
    await page.goto(path);
    const row = page.locator("[data-appt-row]", { hasText: "Cora Beispiel" });
    await expect(row.getByRole("link", { name: "Quittung" }), path).toBeVisible();
    await expect(row.getByRole("img", { name: "Rechnung offen" }), path).toBeVisible();
  }
});

test("Warteliste: aus dem Kalender erreichbar, wer wartet, anrufen, erledigt", async () => {
  await page.goto("/kalender");
  await page.getByRole("link", { name: "Warteliste" }).click();
  await expect(page).toHaveURL(/\/kalender\/warteliste$/);
  const entry = page.getByTestId("warteliste-eintrag");
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText("Anton Beispiel");
  await expect(entry).toContainText("vormittags");
  await expect(entry).toContainText("E2E Notiz");
  await expect(entry.getByRole("link", { name: "Anton Beispiel anrufen" })).toHaveAttribute("href", "tel:+491510000000");
  await entry.getByRole("button", { name: /erledigt$/ }).click();
  await expect(page.getByText("Niemand auf der Warteliste")).toBeVisible();
});

test("AVV-Banner: Löschhinweis steht sichtbar am Knopf, solange die alte Fassung gilt", async () => {
  await p.asOrg((c) => c.query("update organizations set settings = jsonb_set(settings, '{legalAcceptance}', '{\"avv\":\"0.2\",\"version\":\"agb-?+avv-0.2\"}') where id = $1", [p.org]));
  await page.goto("/heute");
  await expect(page.getByTestId("avv-loeschhinweis")).toHaveText("Mit der Zustimmung werden nicht zugeordnete Online-Anfragen gelöscht, die älter als 6 Monate sind.");
  await expect(page.getByTestId("avv-loeschhinweis")).toBeVisible();
});
