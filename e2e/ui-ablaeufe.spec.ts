/**
 * Abläufe aus der UI/UX-Überarbeitung: Tagesabschluss in drei Schritten (ungültige Eingaben halten auf), „⋯“-Menü der
 * Terminzeile (Fokus, Tab, keine doppelte Statusänderung), Rechnungsdruck über mehrere Seiten, Kennzahlen bei 360 px,
 * Fehler am Personenfeld der neuen Rechnung, Telefon-Anfrage im Posteingang, Warteliste, Quittung unter „Behandlung“,
 * AVV-Löschhinweis. Läuft in einer eigenen Praxis (createOwnPractice) – der Tagesabschluss lässt sich nicht zurücknehmen.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { berlinDateIso, berlinToUtc } from "../src/lib/format";
import { addDaysIso } from "../src/lib/invoice-math";
import { createOwnPractice, loginAndSetupTotp, type OwnPractice } from "./support";

const TODAY = berlinDateIso();
const YESTERDAY = addDaysIso(TODAY, -1);
const LINES = 70;
/** Rückrufnummern aus der Online-Buchung, die nie als Direktlink erscheinen dürfen (teuer oder Ausland) */
const SPECIAL_NUMBERS = ["0900 1234567", "+49 (0)137 123456", "0049 180 5123456", "11833", "+882 16 1234567"];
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
    for (const [i, n] of SPECIAL_NUMBERS.entries()) {
      await c.query("insert into messages (organization_id, channel, direction, from_address, subject, body, status) values ($1,'phone','inbound',$2,'Neue Online-Buchung (unbestätigt)',$3,'new')", [p.org, n, `E2E Sondernummer ${i}`]);
    }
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

const closings = (o: OwnPractice) =>
  o.asOrg((c) => c.query("select business_date::text as day, counted_cash_cents, expected_cash_cents, difference_cents, difference_reason from cash_closings where organization_id = $1 order by number", [o.org])).then((r) => r.rows);

test("Tagesabschluss: nur ein Klick auf „Tagesabschluss erstellen“ schließt ab – nicht „Zurück“ → „Weiter“, nicht Enter", async () => {
  await page.goto("/kasse");
  const heading = (name: string) => page.getByRole("heading", { name, exact: true });
  const confirm = page.getByRole("checkbox", { name: /^Bestand gezählt/ });
  await expect(heading("1 · Bargeld zählen")).toBeVisible();
  await page.locator('input[name="d_5000"]').fill("1");
  await page.getByRole("button", { name: "Weiter: Prüfen" }).click();
  await page.getByLabel(/^Begründung der Differenz/).fill("Wechselgeld");
  await page.getByRole("button", { name: "Weiter: Abschließen" }).click();
  await confirm.check();
  // Haken gesetzt → „Zurück“ → „Weiter: Abschließen“: landet nur in Schritt 3; der Haken gilt nicht mehr
  await page.getByRole("button", { name: "Zurück" }).click();
  await expect(heading("2 · Prüfen")).toBeVisible();
  await page.getByRole("button", { name: "Weiter: Abschließen" }).click();
  await page.waitForTimeout(1000);
  expect(await closings(p)).toEqual([]);
  await expect(page).toHaveURL(/\/kasse$/);
  await expect(heading("3 · Abschließen")).toBeVisible();
  await expect(confirm).not.toBeChecked();
  // Enter auf dem gesetzten Haken und in den Feldern der Schritte 2 und 1
  await confirm.check();
  await confirm.press("Enter");
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Zurück" }).click();
  await page.getByLabel(/^Begründung der Differenz/).press("Enter");
  await page.getByRole("button", { name: "Zurück" }).click();
  await page.locator('input[name="d_5000"]').press("Enter");
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/kasse$/);
  expect(await closings(p)).toEqual([]);
});

test("Tagesabschluss: Soll zum gewählten Buchungstag; neue Barzahlung während des Abschlusses → aktuelles Soll und Feld für die Begründung", async ({ browser }) => {
  const own = await createOwnPractice();
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  try {
    const cash = (cents: number, method = "cash") =>
      own.asOrg(async (c) => {
        const patient = (await c.query("insert into patients (organization_id, number, last_name) values ($1, (select coalesce(max(number),0)+1 from patients where organization_id = $1), 'Barzahlung') returning id", [own.org])).rows[0].id;
        const inv = (await c.query("insert into invoices (organization_id, patient_id, status, service_date, total_cents, net_cents) values ($1,$2,'draft',$3,$4,$4) returning id", [own.org, patient, TODAY, cents])).rows[0].id;
        await c.query("insert into payments (organization_id, invoice_id, method, amount_cents) values ($1,$2,$4,$3)", [own.org, inv, cents, method]);
      });
    await cash(4500);
    const pg = await ctx.newPage();
    await loginAndSetupTotp(pg, own.email);
    if (await pg.locator("dialog[open]").count()) await pg.keyboard.press("Escape");
    const box = (label: string) => pg.locator("dl > div", { has: pg.locator("dt", { hasText: label }) }).locator("dd");
    const reason = pg.getByLabel(/^Begründung der Differenz/);
    const submit = pg.getByRole("button", { name: /^Tagesabschluss erstellen/ });
    const confirm = pg.getByRole("checkbox", { name: /^Bestand gezählt/ });

    // gestern: die Barzahlung von heute zählt nicht mit → Soll 0 €, keine Differenz, Begründung nicht nötig
    await pg.goto("/kasse");
    await pg.getByRole("button", { name: "Weiter: Prüfen" }).click();
    await expect(box("Soll laut PodoHero")).toHaveText(/45,00/);
    await pg.locator('input[name="businessDate"]').fill(YESTERDAY);
    await expect(box("Soll laut PodoHero")).toHaveText(/^0,00/);
    await expect(box("Differenz")).toHaveText(/^0,00.*stimmt/);
    await expect(reason).toBeVisible();
    await expect(reason).not.toHaveAttribute("required");
    await pg.getByRole("button", { name: "Weiter: Abschließen" }).click();
    await confirm.check();
    await submit.click();
    await expect(pg).toHaveURL(/\/kasse\/abschluss\//);

    // heute: 45 € gezählt, Soll 45 € – während Schritt 3 kommt eine Barzahlung über 10 € dazu
    await pg.goto("/kasse");
    await pg.locator('input[name="d_2000"]').fill("2");
    await pg.locator('input[name="d_500"]').fill("1");
    await pg.getByRole("button", { name: "Weiter: Prüfen" }).click();
    await expect(box("Differenz")).toHaveText(/stimmt/);
    // solange das Soll geladen wird, geht es nicht weiter
    const next = pg.getByRole("button", { name: "Weiter: Abschließen" });
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await pg.route("**/kasse", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await pg.getByRole("button", { name: "Zurück" }).click();
    await pg.getByRole("button", { name: "Weiter: Prüfen" }).click();
    await expect(pg.getByText("Soll wird aktualisiert …")).toBeVisible();
    await expect(next).toBeDisabled();
    release();
    await expect(next).toBeEnabled();
    await pg.unroute("**/kasse");
    await next.click();
    await confirm.check();
    // neue Kartenzahlung: Bar-Soll gleich, trotzdem erst prüfen und neu bestätigen
    await cash(3000, "card");
    await submit.click();
    await expect(pg.getByRole("alert").filter({ hasText: /Vorgänge geändert: 2 statt 1/ })).toBeVisible();
    await expect(pg.getByText(/^2 Vorgänge/)).toBeVisible();
    await next.click();
    await expect(confirm).not.toBeChecked();
    await confirm.check();
    await cash(1000);
    await submit.click();
    // abgelehnt: zurück bei „Prüfen“ mit aktuellem Soll, Differenz und Pflichtfeld
    await expect(pg.getByRole("alert").filter({ hasText: /Soll.*55,00.*Begründung/ })).toBeVisible();
    await expect(box("Soll laut PodoHero")).toHaveText(/55,00/);
    await expect(box("Differenz")).toHaveText(/-10,00/);
    await expect(reason).toHaveAttribute("required");
    await reason.fill("Zahlung kam nach dem Zählen");
    await pg.getByRole("button", { name: "Weiter: Abschließen" }).click();
    await expect(confirm).not.toBeChecked();
    // noch eine Barzahlung, die Begründung steht schon da: trotzdem kein Abschluss mit einer nie gezeigten Differenz
    await confirm.check();
    await cash(500);
    await submit.click();
    await expect(pg.getByRole("alert").filter({ hasText: /Soll.*geändert.*60,00/ })).toBeVisible();
    await expect(box("Soll laut PodoHero")).toHaveText(/60,00/);
    await expect(box("Differenz")).toHaveText(/-15,00/);
    await expect(reason).toHaveValue("Zahlung kam nach dem Zählen");
    expect(await closings(own)).toHaveLength(1);
    await pg.getByRole("button", { name: "Weiter: Abschließen" }).click();
    await expect(confirm).not.toBeChecked();
    await confirm.check();
    await submit.click();
    await expect(pg).toHaveURL(/\/kasse\/abschluss\//);
    expect(await closings(own)).toEqual([
      { day: YESTERDAY, counted_cash_cents: 0, expected_cash_cents: 0, difference_cents: 0, difference_reason: null },
      { day: TODAY, counted_cash_cents: 4500, expected_cash_cents: 6000, difference_cents: -1500, difference_reason: "Zahlung kam nach dem Zählen" },
    ]);
  } finally {
    await ctx.close();
    await own.end();
  }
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

test("Neue Rechnung: vor der ersten Personenwahl gesetzter Empfänger bleibt erhalten", async () => {
  await page.goto("/rechnungen/neu");
  const search = page.getByRole("combobox", { name: "Patient:in" });
  const receiver = page.locator('select[name="billingContactId"]');
  await receiver.selectOption({ label: "Heim Abendrot" });
  await search.fill("Berta");
  await page.getByRole("option", { name: /Berta/ }).first().click();
  await expect(page.getByRole("button", { name: /^ändern/ })).toBeVisible();
  await expect(receiver.locator("option:checked")).toHaveText("Heim Abendrot");
  // echter Personenwechsel setzt weiterhin neu
  await page.getByRole("button", { name: /^ändern/ }).click();
  await search.fill("Anton");
  await page.getByRole("option", { name: /Anton/ }).first().click();
  await expect(receiver).toHaveValue("");
});

test("Verordnungen: „So läuft eine Verordnung“ am Handy eingeklappt, am Desktop offen", async () => {
  const mobile = page.locator("details", { hasText: "So läuft eine Verordnung" }).locator("ol > li");
  const desktop = page.getByRole("region", { name: "So läuft eine Verordnung" }).getByRole("listitem");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/verordnungen");
  const toggle = page.locator("summary", { hasText: "So läuft eine Verordnung" });
  await expect(toggle).toBeVisible();
  expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(desktop).toHaveCount(0);
  await expect(mobile.first()).toBeHidden();
  await toggle.click();
  await expect(mobile.first()).toBeVisible();
  await expect(mobile).toHaveCount(5);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/verordnungen");
  await expect(page.getByRole("heading", { name: "So läuft eine Verordnung" })).toBeVisible();
  await expect(toggle).toBeHidden();
  await expect(desktop).toHaveCount(5);
  await expect(desktop.first()).toBeVisible();
  await expect(desktop.last()).toBeVisible();
});

test("Posteingang: Sonder- und Auslandsnummern aus der Online-Buchung ohne Direktlink, mit Hinweis", async () => {
  await page.goto("/posteingang");
  for (const [i, n] of SPECIAL_NUMBERS.entries()) {
    const card = page.locator("section", { hasText: `E2E Sondernummer ${i}` }).last();
    await expect(card, n).toBeVisible();
    await expect(card.locator('a[href^="tel:"]'), n).toHaveCount(0);
    await expect(card.getByText(`${n} – Sondernummer/Ausland – bitte vor dem Anruf prüfen`), n).toBeVisible();
    await expect(card.getByRole("button", { name: "Erledigt" }), n).toBeVisible();
  }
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
