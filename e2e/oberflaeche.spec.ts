/**
 * Oberfläche Dezember 2026: letzter Befund je Rolle, Einwilligung mit Rückfrage, Rückfrage bei ungespeicherter Doku,
 * „Heute“ mit aktuellem Termin, Verordnungsliste am Handy, eingeklappte Einstellungen, Fokus (Aktionsleiste, Speichern,
 * ersetzte Knöpfe), Grund am gesperrten Knopf, Kontrastmodus. Eigene Praxis (createOwnPractice).
 */
import { expect, test, type Page } from "@playwright/test";
import { createOwnPractice, DEMO_EMAIL, DEMO_PASSWORD, loginAndSetupTotp, type OwnPractice } from "./support";

const FINDING = "E2E Rhagaden an der linken Ferse";
let p: OwnPractice;
let page: Page;
let desk: Page;
let patient = "";
let running = "";

test.beforeAll(async ({ browser }) => {
  p = await createOwnPractice();
  const deskMail = p.email.replace("e2e-", "e2e-empfang-");
  await p.asOrg(async (c) => {
    const one = async (sql: string, params: unknown[]) => (await c.query(sql, params)).rows[0].id as string;
    const u = await one("insert into users (email, name, password_hash) select $2, 'Emil Empfang', password_hash from users where email = $1 returning id", [DEMO_EMAIL, deskMail]);
    await c.query("insert into memberships (organization_id, user_id, role) values ($1,$2,'reception')", [p.org, u]);
    await c.query("insert into services (organization_id, code, name, price_cents, requires_therapeutic_purpose) values ($1,'PK','Podologische Komplexbehandlung',4500,false)", [p.org]);
    patient = await one("insert into patients (organization_id, number, first_name, last_name, preferred_channel) values ($1,1,'Ida','Beispiel','whatsapp') returning id", [p.org]);
    const next = await one("insert into patients (organization_id, number, first_name, last_name) values ($1,2,'Udo','Beispiel') returning id", [p.org]);
    await c.query("insert into treatment_records (organization_id, patient_id, author_id, treated_at, findings, foot_points, hash) values ($1,$2,$3,now() - interval '20 days',$4,$5,'e2e')", [p.org, patient, p.user, FINDING, JSON.stringify([{ side: "left", point: "FR", label: "Fersenrand (Rhagaden)" }])]);
    const appt = (who: string, from: string, to: string) =>
      one(`insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, source, title) values ($1,$2,$3,now() + interval '${from}',now() + interval '${to}','planned','manual','Behandlung') returning id`, [p.org, who, p.user]);
    running = await appt(patient, "-5 minutes", "30 minutes");
    await appt(next, "35 minutes", "60 minutes");
    await c.query("insert into prescriptions (organization_id, patient_id, diagnosis_group, issued_at, units, status) values ($1,$2,'DF',current_date - 23,6,'open')", [p.org, patient]);
  });
  // ohne Service Worker – sonst sieht page.route die Anfragen nicht
  page = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  await loginAndSetupTotp(page, p.email);
  desk = await (await browser.newContext()).newPage();
  await desk.goto("/login");
  await desk.getByLabel("E-Mail", { exact: true }).fill(deskMail);
  await desk.getByLabel("Passwort", { exact: true }).fill(DEMO_PASSWORD);
  await desk.getByRole("button", { name: "Anmelden" }).click();
  await desk.waitForURL((u) => !u.pathname.startsWith("/login"));
});
test.beforeEach(() => page.setViewportSize({ width: 1280, height: 800 }));
test.afterAll(async () => {
  await page?.context().close();
  await desk?.context().close();
  await p?.end();
});

const closeDialog = async (on: Page) => {
  if (await on.locator("dialog[open]").count()) await on.keyboard.press("Escape");
};

/** Seite ist bedienbar (React hat das Feld übernommen) */
const ready = (field: import("@playwright/test").Locator) => expect.poll(() => field.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true);

test("Letzter Befund steht in Akte und Doku vorn – am Empfang nicht", async () => {
  for (const path of [`/kunden/${patient}`, `/kunden/${patient}/doku/neu`]) {
    await page.goto(path);
    await closeDialog(page);
    const card = page.locator("section", { has: page.getByRole("heading", { name: "Letzter Befund" }) }).last();
    await expect(card, path).toContainText(FINDING);
    await expect(card, path).toContainText("Links: Fersenrand (Rhagaden)");
  }
  // im Formular steht nichts vorausgefüllt
  await expect(page.locator('textarea[name="findings"]')).toHaveValue("");
  await desk.goto(`/kunden/${patient}`);
  await expect(desk.getByRole("heading", { name: "Ida Beispiel", level: 1 })).toBeVisible();
  await expect(desk.getByRole("heading", { name: "Letzter Befund" })).toHaveCount(0);
  expect(await desk.content()).not.toContain(FINDING);
});

test("Einwilligung: erst nach Rückfrage, Fokus bleibt am Knopf, Widerruf ebenso", async () => {
  await page.goto(`/kunden/${patient}`);
  const count = () => p.asOrg((c) => c.query("select count(*)::int as n from consents where organization_id = $1", [p.org])).then((r) => r.rows[0].n as number);
  const record = page.getByRole("button", { name: /: Erfassen$/ }).first();
  const label = (await record.getAttribute("aria-label"))!.replace(": Erfassen", "");
  page.once("dialog", (d) => d.dismiss());
  await record.click();
  await page.waitForTimeout(500);
  expect(await count()).toBe(0);
  let question = "";
  page.once("dialog", (d) => ((question = d.message()), d.accept()));
  await record.click();
  const revoke = page.getByRole("button", { name: `${label}: Widerrufen` });
  await expect(revoke).toBeVisible();
  expect(question).toContain("Ida Beispiel");
  expect(await count()).toBe(1);
  await expect(revoke).toBeFocused();
  page.once("dialog", (d) => d.accept());
  await revoke.click();
  await expect(page.getByRole("button", { name: `${label}: Erfassen` })).toBeVisible();
  expect(await count()).toBe(2);
});

test("Ungespeicherte Doku: Neuladen, Menü und Zurück fragen nach – ohne Änderung nicht", async () => {
  const url = `/kunden/${patient}/doku/neu`;
  const dialogs: string[] = [];
  let accept = false;
  const onDialog = async (d: import("@playwright/test").Dialog) => {
    dialogs.push(d.type());
    await (accept ? d.accept() : d.dismiss());
  };
  page.on("dialog", onDialog);
  const findings = page.locator('textarea[name="findings"]');
  const menu = page.getByRole("link", { name: "Kalender", exact: true }).first();
  try {
    // unverändert: keine Rückfrage
    await page.goto(`/kunden/${patient}`);
    await page.goto(url);
    await expect(findings).toBeVisible();
    await page.reload();
    await menu.click();
    await expect(page).toHaveURL(/\/kalender/);
    expect(dialogs).toEqual([]);

    await page.goto(`/kunden/${patient}`);
    await page.goto(url);
    await ready(findings);
    await findings.fill("E2E ungespeichert");
    await menu.click();
    await expect.poll(() => dialogs).toEqual(["confirm"]);
    await page.goBack().catch(() => undefined);
    await expect.poll(() => dialogs).toEqual(["confirm", "confirm"]);
    await page.reload({ timeout: 2000 }).catch(() => undefined);
    await expect.poll(() => dialogs).toEqual(["confirm", "confirm", "beforeunload"]);
    await expect(page).toHaveURL(new RegExp(`${url}$`));
    await expect(findings).toHaveValue("E2E ungespeichert");
    // nichts davon liegt im Browser
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]))).not.toContain("ungespeichert");
    // wieder auf den Ausgangsstand: keine Rückfrage mehr; mit Änderung und „OK“ geht es weiter
    accept = true;
    await menu.click();
    await expect(page).toHaveURL(/\/kalender/);
    expect(dialogs).toHaveLength(4);
  } finally {
    page.off("dialog", onDialog);
  }
});

/** offene Rückfragen beim Klick aufs Menü zählen (immer „Abbrechen“) */
async function asksOnLeave(): Promise<boolean> {
  let asked = false;
  const onDialog = (d: import("@playwright/test").Dialog) => {
    asked = true;
    return d.dismiss();
  };
  page.on("dialog", onDialog);
  const before = page.url();
  await page.getByRole("link", { name: "Kalender", exact: true }).first().click();
  await expect.poll(() => asked || page.url() !== before).toBe(true);
  page.off("dialog", onDialog);
  return asked;
}

test("Ungespeicherte Doku: „Liste aktualisieren“ allein zählt nicht als Änderung, Getipptes schon", async () => {
  const own = await p.asOrg(async (c) => (await c.query("insert into patients (organization_id, number, first_name, last_name) values ($1,7,'Nora','Beispiel') returning id", [p.org])).rows[0].id as string);
  const findings = page.locator('textarea[name="findings"]');
  const open = async () => {
    await page.goto(`/kunden/${own}/doku/neu`);
    await closeDialog(page);
    await ready(findings);
  };
  /** inzwischen kommt ein Termin dazu – die aktualisierte Seite bringt ihn ins Formular */
  const refresh = async () => {
    await p.asOrg((c) => c.query("insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, source, title) values ($1,$2,$3,now() - interval '1 minute',now() + interval '1 minute','planned','manual','Behandlung')", [p.org, own, p.user]));
    await page.getByRole("button", { name: "Liste aktualisieren" }).click();
    await expect(page.getByLabel("Termin", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Liste aktualisieren" })).toBeEnabled();
  };
  await open();
  await refresh();
  expect(await asksOnLeave()).toBe(false);
  await p.asOrg((c) => c.query("delete from appointments where patient_id = $1", [own]));
  await open();
  await findings.fill("E2E getippt");
  await refresh();
  expect(await asksOnLeave()).toBe(true);
  await expect(findings).toHaveValue("E2E getippt");
  await p.asOrg((c) => c.query("delete from appointments where patient_id = $1", [own]));
  page.once("dialog", (d) => d.accept());
});

test("Ungespeicherte Doku: vor dem Laden der Seite getippt und wieder gelöscht fragt nicht", async () => {
  let release = () => {};
  const loaded = new Promise<void>((r) => (release = r));
  const slow = async (route: import("@playwright/test").Route) => {
    await loaded;
    await route.continue();
  };
  await page.route("**/_next/static/**/*.js*", slow);
  await page.goto(`/kunden/${patient}/doku/neu`, { waitUntil: "commit" });
  const findings = page.locator('textarea[name="findings"]');
  await findings.fill("E2E früh getippt");
  release();
  await ready(findings);
  await page.unroute("**/_next/static/**/*.js*", slow);
  await closeDialog(page);
  await expect(findings).toHaveValue("E2E früh getippt");
  expect(await asksOnLeave()).toBe(true);
  await findings.fill("");
  expect(await asksOnLeave()).toBe(false);
});

test("Ungespeicherte Doku: Sprungmarke fragt nicht, danach fragen Menü und Abmelden weiter", async () => {
  const url = `/kunden/${patient}/doku/neu`;
  const dialogs: string[] = [];
  const onDialog = async (d: import("@playwright/test").Dialog) => {
    dialogs.push(d.type());
    await d.dismiss();
  };
  await page.goto(`/kunden/${patient}`);
  await page.goto(url);
  await closeDialog(page);
  const findings = page.locator('textarea[name="findings"]');
  await ready(findings);
  await findings.fill("E2E Sprungmarke");
  page.on("dialog", onDialog);
  try {
    const skip = page.getByRole("link", { name: "Zum Inhalt springen" });
    await skip.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#inhalt$/);
    await page.waitForTimeout(300);
    expect(dialogs).toEqual([]);
    await page.getByRole("link", { name: "Kalender", exact: true }).first().click();
    await expect.poll(() => dialogs.length).toBe(1);
    await page.getByRole("button", { name: "Abmelden" }).first().click();
    await expect.poll(() => dialogs.length).toBe(2);
    // Patientensuche: Ergebnisliste und direkte Auswahl fragen ebenfalls
    const search = page.getByRole("combobox", { name: /suchen/i }).first();
    await search.fill("Beispiel");
    await search.press("Enter");
    await expect.poll(() => dialogs.length).toBe(3);
    await search.fill("Beispiel, U");
    await page.getByRole("option", { name: /Udo/ }).first().click();
    await expect.poll(() => dialogs.length).toBe(4);
    await expect(page).toHaveURL(new RegExp(url));
    await search.press("Escape");
    // Zurück: erst die Sprungmarke (keine Frage), dann die Seite selbst (Frage)
    await page.goBack();
    await page.waitForTimeout(300);
    expect(dialogs).toHaveLength(4);
    await page.goBack().catch(() => undefined);
    await expect.poll(() => dialogs.length).toBe(5);
    await expect(page).toHaveURL(new RegExp(url));
    await expect(findings).toHaveValue("E2E Sprungmarke");
  } finally {
    page.off("dialog", onDialog);
    page.once("dialog", (d) => d.accept());
    await page.goto("/heute");
  }
});

test("Ungespeicherte Doku: Text, der schon vor dem Laden der Seite getippt wurde, zählt mit", async () => {
  const early = await page.context().newPage();
  try {
    await early.addInitScript(() => {
      new MutationObserver((_, o) => {
        const el = document.querySelector<HTMLTextAreaElement>('textarea[name="findings"]');
        if (!el) return;
        o.disconnect();
        el.value = "E2E früh getippt";
      }).observe(document, { childList: true, subtree: true });
    });
    await early.goto(`/kunden/${patient}/doku/neu`);
    await ready(early.locator('textarea[name="findings"]'));
    await early.waitForTimeout(500);
    let asked = 0;
    early.on("dialog", (d) => { asked++; void d.dismiss(); });
    await early.getByRole("link", { name: "Kalender", exact: true }).first().click();
    await expect.poll(() => asked).toBe(1);
    await expect(early).toHaveURL(/doku\/neu$/);
  } finally {
    await early.close({ runBeforeUnload: false });
  }
});

test("Heute, kompakt: unbestätigten Termin bestätigen, Hinweis verschwindet danach", async () => {
  const note = "Unbestätigt – Patient im Posteingang zuordnen und Termin bestätigen.";
  const add = (who: string | null, minute: number, status: string) =>
    p.asOrg(async (c) => (await c.query("insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, source, title, notes) values ($1,$2,$3,date_trunc('day', now() at time zone 'Europe/Berlin') at time zone 'Europe/Berlin' + make_interval(mins => $4),date_trunc('day', now() at time zone 'Europe/Berlin') at time zone 'Europe/Berlin' + make_interval(mins => $4 + 1),$5,'online','Behandlung',$6) returning id", [p.org, who, p.user, minute, status, note])).rows[0].id as string);
  const [open, narrow, unassigned, confirmed] = [await add(patient, 4, "planned"), await add(patient, 6, "planned"), await add(null, 8, "planned"), await add(null, 10, "confirmed")];
  const row = (id: string) => page.locator(`[data-appt-row="kompakt"][data-row-id="${id}"]`);
  const status = (id: string) => p.asOrg(async (c) => (await c.query("select status from appointments where id = $1", [id])).rows[0].status);
  await page.goto("/heute");
  await expect(row(unassigned)).toContainText("bitte Patient:in zuordnen");
  await expect(row(unassigned).getByRole("link", { name: "Patient:in zuordnen" })).toBeVisible();
  await expect(row(confirmed)).toBeVisible();
  await expect(row(confirmed)).not.toContainText("Unbestätigt");
  await row(open).getByRole("button", { name: "Termin bestätigen" }).click();
  await expect(page.getByText(/bitte selbst Bescheid geben/).first()).toBeVisible();
  await expect.poll(() => status(open)).toBe("confirmed");
  await expect(row(open).getByRole("button", { name: "Termin bestätigen" })).toHaveCount(0);
  // Handy: im „⋯“-Menü
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/heute");
  await row(narrow).getByRole("button", { name: /^Weitere Aktionen/ }).click();
  await row(narrow).locator("[data-more-menu]").getByRole("button", { name: "Termin bestätigen" }).click();
  await expect.poll(() => status(narrow)).toBe("confirmed");
});

test("Einstellungen Praxis: Sprunglink zur Online-Buchung zeigt den Schalter", async () => {
  await page.goto("/einstellungen/praxis#online-buchung");
  await expect(page.getByRole("checkbox", { name: "Online-Buchung einschalten" })).toBeInViewport();
});

test("Verbindung weg beim Speichern: Eingaben bleiben, zweites Speichern legt nichts doppelt an", async () => {
  const other = await p.asOrg(async (c) => (await c.query("insert into patients (organization_id, number, first_name, last_name) values ($1,3,'Olga','Beispiel') returning id", [p.org])).rows[0].id as string);
  const url = `/kunden/${other}/doku/neu`;
  const saved = () => p.asOrg(async (c) => (await c.query("select findings from treatment_records where patient_id = $1", [other])).rows.map((r) => r.findings));
  await p.asOrg((c) => c.query("insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, source, title) values ($1,$2,$3,now() - interval '1 minute',now() + interval '1 minute','planned','manual','Behandlung')", [p.org, other, p.user]));
  await page.goto(`/kunden/${other}`);
  await page.goto(url);
  await closeDialog(page);
  const findings = page.locator('textarea[name="findings"]');
  const save = page.getByRole("button", { name: "Prüfen und abschließen" });
  const alert = page.getByRole("alert");
  await ready(findings);
  await findings.fill("E2E Funkloch");
  await page.locator('input[name="confirm"]').check();
  // offline: sicher nichts gespeichert
  await page.context().setOffline(true);
  await save.click();
  await expect(alert.filter({ hasText: "es wurde nichts gespeichert" }).first()).toBeVisible();
  await expect(findings).toHaveValue("E2E Funkloch");
  await page.context().setOffline(false);
  expect(await saved()).toEqual([]);
  // Server speichert, die Antwort geht verloren: Ausgang offen
  const lose = async (route: import("@playwright/test").Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch({ maxRedirects: 0 });
    await route.abort("connectionreset");
  };
  await page.route(`**${url}`, lose);
  await save.click();
  await expect(alert.filter({ hasText: "unklar, ob schon gespeichert" }).first()).toBeVisible();
  await page.unroute(`**${url}`, lose);
  expect(await saved()).toEqual(["E2E Funkloch"]);
  await expect(findings).toHaveValue("E2E Funkloch");
  // spätere Änderung wird nicht still verworfen
  await findings.fill("E2E Funkloch, ergänzt");
  await save.click();
  await expect(alert.filter({ hasText: "ohne deine späteren Änderungen" }).first()).toBeVisible();
  await findings.fill("E2E Funkloch");
  // auch ein geänderter Termin zählt
  const appt = page.getByLabel("Termin", { exact: true });
  const chosen = await appt.inputValue();
  expect(chosen).not.toBe("");
  await appt.selectOption("");
  await save.click();
  await expect(alert.filter({ hasText: "ohne deine späteren Änderungen" }).first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${url}$`));
  await appt.selectOption(chosen);
  await save.click();
  await expect(page).toHaveURL(/doku\/[0-9a-f-]{36}\?gespeichert=1/);
  expect(await saved()).toEqual(["E2E Funkloch"]);
  // „Zurück“ zeigt das leere Formular höchstens einmal
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/kunden/${other}$`));
});

test("Einstellungen offline speichern: Meldung statt Fehlerseite, danach klappt es", async () => {
  await page.goto("/einstellungen/praxis");
  const form = page.locator("form", { has: page.getByLabel("Praxisname", { exact: true }) });
  await page.getByLabel("Praxisname", { exact: true }).fill("E2E Praxis offline");
  await page.context().setOffline(true);
  await form.getByRole("button", { name: "Speichern" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "es wurde nichts gespeichert" }).first()).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByLabel("Praxisname", { exact: true })).toHaveValue("E2E Praxis offline");
  await form.getByRole("button", { name: "Speichern" }).click();
  await expect(form.getByRole("status").filter({ hasText: /peicher/ }).first()).toBeVisible();
});

test("Heute, erledigt: „Quittung“ und „Details“ auf gleicher Höhe", async () => {
  await p.asOrg((c) => c.query("insert into appointments (organization_id, patient_id, therapist_id, starts_at, ends_at, status, source, title) values ($1,$2,$3,date_trunc('day', now() at time zone 'Europe/Berlin') at time zone 'Europe/Berlin' + interval '1 minute',date_trunc('day', now() at time zone 'Europe/Berlin') at time zone 'Europe/Berlin' + interval '2 minutes','done','manual','Behandlung')", [p.org, patient, p.user]));
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/heute");
    const row = page.locator('[data-appt-row="kompakt"]', { hasText: "erledigt" }).first();
    const [a, b] = await Promise.all(["Quittung", "Details"].map((name) => row.getByRole("link", { name, exact: true }).boundingBox()));
    expect(Math.abs(a!.y - b!.y), `${width} px`).toBeLessThan(1);
  }
});

test("Heute: laufender Termin groß mit allen Aktionen, der nächste kompakt mit „⋯“", async () => {
  await page.goto("/heute");
  const now = page.locator('[data-heute-fokus="now"]');
  await expect(now.getByRole("heading", { name: "Jetzt" })).toBeVisible();
  await expect(now).toContainText("Ida Beispiel");
  await expect(now.getByRole("link", { name: "Dokumentieren" })).toBeVisible();
  const rest = page.locator('[data-appt-row="kompakt"]', { hasText: "Udo Beispiel" });
  await rest.getByRole("button", { name: /^Weitere Aktionen/ }).click();
  await expect(rest.locator("[data-more-menu]").getByRole("button", { name: "Absagen" })).toBeVisible();
  await page.keyboard.press("Escape");
  // „Nicht da“ beim laufenden Termin: Er rutscht in die Liste, der nächste wird groß, der Fokus bleibt an der Zeile
  await now.getByRole("button", { name: /^Weitere Aktionen/ }).click();
  await now.getByRole("button", { name: "Nicht da" }).click();
  await expect(page.locator('[data-heute-fokus="next"]')).toContainText("Udo Beispiel");
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-row-id]")?.getAttribute("data-row-id"))).toBe(running);
});

test("Verordnungsliste: Frist und Hinweis bei 390 und 820 px ohne seitliches Wischen", async () => {
  for (const width of [390, 820]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/verordnungen");
    const item = page.getByRole("list", { name: "Verordnungen" }).getByRole("listitem");
    await expect(item).toHaveCount(1);
    await expect(item).toContainText(/noch \d+ Tage?/);
    await expect(item).toContainText("Achtung");
    const box = (await item.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});

test("Einstellungen: eingeklappt mit Stand, Sprungmarke, Link und Fehler klappen auf", async () => {
  const section = (id: string) => page.locator(`details#${id}`);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/einstellungen/praxis");
  await expect(section("mahnwesen")).not.toHaveAttribute("open");
  // Stand in der Kopfzeile: alles, was fehlt; sonst der IBAN-Stand
  const summary = section("bankverbindung").locator("summary");
  const before = await p.asOrg(async (c) => (await c.query("select tax_number, vat_id, iban from organizations where id = $1", [p.org])).rows[0]);
  const bankData = (tax: string | null, vat: string | null, iban: string | null) => p.asOrg((c) => c.query("update organizations set tax_number = $2, vat_id = $3, iban = $4 where id = $1", [p.org, tax, vat, iban]));
  const cases: [string | null, string | null, string[], string[]][] = [
    [null, null, ["Steuernummer fehlt", "IBAN fehlt"], ["IBAN hinterlegt"]],
    [null, "DE02120300000000202051", ["Steuernummer fehlt"], ["IBAN"]],
    ["12/345/67890", null, ["IBAN fehlt"], ["Steuernummer fehlt"]],
    ["12/345/67890", "DE02120300000000202051", ["IBAN hinterlegt"], ["fehlt"]],
  ];
  for (const [tax, iban, shown, hidden] of cases) {
    await bankData(tax, null, iban);
    await page.reload();
    for (const t of shown) await expect(summary).toContainText(t);
    for (const t of hidden) await expect(summary).not.toContainText(t);
  }
  await bankData(before.tax_number, before.vat_id, before.iban);
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(4500);
  // frisch laden: direkt nach dem Neuladen wäre es nur ein Sprung in der noch startenden Seite, den der Router verwerfen kann
  await page.goto("about:blank");
  await page.goto("/einstellungen/praxis#mahnwesen");
  await expect(section("mahnwesen")).toHaveAttribute("open", "");
  // Fehler vom Server in einem Abschnitt, den jemand inzwischen zugeklappt hat
  const bank = section("bankverbindung");
  await bank.locator("summary").click();
  await bank.locator('input[name="iban"]').fill("DE00");
  const send = bank.getByRole("button", { name: "Speichern" });
  await send.evaluate((b: HTMLButtonElement) => {
    b.form!.requestSubmit(b);
    b.closest("details")!.open = false;
  });
  await expect(bank.getByRole("alert").first()).toBeVisible();
  await expect(bank).toHaveAttribute("open", "");
  await page.goto("/einstellungen/schnittstellen#llm");
  await expect(section("llm")).toHaveAttribute("open", "");
  await expect(section("sumup")).not.toHaveAttribute("open");
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(6500);
});

test("Speichern: Fokus bleibt am Knopf, Doppelklick sendet einmal", async () => {
  await page.goto("/einstellungen/praxis");
  let posts = 0;
  await page.route("**/einstellungen/praxis", async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      await new Promise((r) => setTimeout(r, 400));
    }
    await route.continue();
  });
  const save = page.locator('form:has(input[name="name"])').first().getByRole("button", { name: /peicher/ });
  await save.dblclick();
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await expect(save).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(save).not.toHaveAttribute("aria-disabled");
  await page.waitForTimeout(600);
  expect(posts).toBe(1);
  await page.unroute("**/einstellungen/praxis");
});

/** Mit Tab durch die ganze Seite: Wie viele fokussierte Elemente liegen (fast) ganz unter der klebenden Leiste? (WCAG 2.4.11) */
async function hiddenFocus(on: Page) {
  const hidden: string[] = [];
  let seen = 0;
  await on.locator("h1").first().click();
  for (let i = 0; i < 160; i++) {
    await on.keyboard.press("Tab");
    const r = await on.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const form = document.querySelector(".podo-form-actions")?.closest("form");
      if (!el || !form) return null;
      if (!form.contains(el)) return { done: el === document.body, name: "" };
      // verstecktes Dateifeld: sichtbar ist seine Beschriftung
      const shown = el instanceof HTMLInputElement && el.type === "file" ? (el.labels?.[0] ?? el) : el;
      const b = shown.getBoundingClientRect();
      const pts = [0.1, 0.5, 0.9].flatMap((x) => [0.15, 0.5, 0.85].map((y) => [b.left + b.width * x, b.top + b.height * y]));
      const free = pts.some(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && (shown.contains(hit) || hit.contains(shown) || !!hit.closest("label")?.contains(el));
      });
      return { done: false, free, name: `${el.tagName} ${el.getAttribute("name") ?? el.textContent?.slice(0, 30)}` };
    });
    if (!r || r.done) break;
    if (!r.name) continue;
    seen++;
    if (!r.free) hidden.push(r.name);
  }
  return { seen, hidden };
}

for (const [name, width, height] of [["100 %", 1280, 800], ["200 %", 640, 400], ["400 %", 320, 256]] as const) {
  test(`Tastatur bei ${name}: kein Feld verschwindet unter der Aktionsleiste`, async () => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    for (const path of [`/kunden/${patient}/doku/neu`, "/kalender/neu"]) {
      await page.goto(path);
      const r = await hiddenFocus(page);
      expect(r.seen, path).toBeGreaterThan(8);
      expect(r.hidden, path).toEqual([]);
    }
  });
}

test("Neue Rechnung: gesperrter Knopf nennt den Grund und sendet nicht", async () => {
  await page.goto("/rechnungen/neu");
  const issue = page.getByRole("button", { name: "Rechnung ausstellen" });
  await expect(issue).toBeDisabled();
  await expect(issue).toHaveAccessibleDescription(/^Noch nicht möglich: /);
  let posts = 0;
  page.on("request", (r) => void (r.method() === "POST" && r.url().includes("/rechnungen/neu") && posts++));
  await issue.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  expect(posts).toBe(0);
});

test("Portal-Link: Feld beschriftet und fokussiert", async () => {
  await page.goto(`/kunden/${patient}`);
  await page.getByRole("button", { name: "Patientenportal-Link" }).click();
  await expect(page.getByRole("textbox", { name: "Link zum Patientenportal" })).toBeFocused();
});

test("Kontrastmodus (forced-colors): aktueller Menüpunkt bleibt erkennbar", async () => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/heute");
  const [on, surface] = await page.evaluate(() => {
    const bg = (el: Element | null) => (el ? getComputedStyle(el).backgroundColor : null);
    const nav = document.querySelector('nav a[aria-current="page"]');
    return [bg(nav), bg(document.body)];
  });
  expect(on).toBeTruthy();
  // ohne eigene Regel hätte der Eintrag dieselbe Systemfarbe wie die Fläche
  expect(on).not.toBe(surface);
  expect(on).not.toBe("rgba(0, 0, 0, 0)");
  await page.emulateMedia({ forcedColors: null });
});

test("Genau ein <main> und eine Hauptüberschrift: Fehlerseite der Website, abgelaufenes Portal", async ({ browser }) => {
  const ctx = await browser.newContext();
  const guest = await ctx.newPage();
  await guest.goto("/wissen/gibt-es-nicht");
  await expect(guest.locator("main")).toHaveCount(1);
  await expect(guest.locator("h1")).toHaveCount(1);
  for (const path of ["/portal", "/portal/buchen"]) {
    await guest.goto(path);
    await expect(guest.locator("h1"), path).toHaveCount(1);
  }
  await ctx.close();
});

test("Pflegeheim: Ort bleibt in der schmalen Seitenspalte lesbar", async () => {
  const id = await p.asOrg(async (c) => (await c.query("insert into billing_contacts (organization_id, kind, name, zip, city) values ($1,'care_home','Haus Linde','12345','Musterstadt') returning id", [p.org])).rows[0].id as string);
  for (const width of [1240, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/pflegeheime/${id}`);
    const city = page.getByLabel("Ort", { exact: true });
    await expect(city).toHaveValue("Musterstadt");
    // beim Streamen steht das Feld kurz schon im Dokument, ist aber noch nicht sichtbar (keine Maße)
    await expect(city).toBeVisible();
    expect((await city.boundingBox())!.width, `${width} px`).toBeGreaterThan(110);
  }
});
