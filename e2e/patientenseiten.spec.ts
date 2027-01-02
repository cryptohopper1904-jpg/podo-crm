/**
 * Patientenseiten mit persönlichem Link (Portal, Anamnesebogen, Wartelisten-Angebot): Links zu Impressum und
 * Datenschutzhinweisen der Praxis, Überschriften und Bereiche, Meldungen mit Fokus, verständliche HbA1c-Meldung.
 * Eigene Praxis je Lauf (ohne Website, ohne Online-Buchung) – die Demo-Praxis bleibt unverändert.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { generateLinkToken } from "../src/lib/patient-link";
import { hashPortalToken, newPortalToken } from "../src/lib/portal";
import { createOwnPractice, type OwnPractice } from "./support";

let practice: OwnPractice;
let patient = "";
let slug = "";

test.beforeAll(async () => {
  practice = await createOwnPractice();
  await practice.asOrg(async (c) => {
    await c.query("update organizations set settings = (coalesce(settings, '{}'::jsonb) - 'website') || '{\"onlineBooking\": {\"enabled\": false}}'::jsonb where id = $1", [practice.org]);
    slug = (await c.query("select slug from organizations where id = $1", [practice.org])).rows[0].slug;
    patient = (await c.query("insert into patients (organization_id, number, first_name, last_name) values ($1, (select coalesce(max(number), 0) + 1 from patients where organization_id = $1), 'Erika', 'Muster') returning id", [practice.org])).rows[0].id;
  });
});
test.afterAll(async () => {
  await practice?.end();
});

const addLink = (purpose: string, hash: string, appointment: string | null = null, expires = "2 days") =>
  practice.asOrg((c) =>
    c.query("insert into patient_links (organization_id, patient_id, purpose, token_hash, expires_at, appointment_id) values ($1,$2,$3,$4, now() + $6::interval, $5)", [practice.org, patient, purpose, hash, appointment, expires]),
  );

/** Genau ein main und eine h1; keine übersprungene Überschriftenebene */
async function expectStructure(page: Page) {
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("h1")).toHaveCount(1);
  const levels = await page.locator("h1, h2, h3, h4").evaluateAll((els) => els.map((e) => Number(e.tagName[1])));
  levels.forEach((l, i) => expect(l - (levels[i - 1] ?? 0), `Ebenen ${levels.join(",")}`).toBeLessThanOrEqual(1));
}

async function expectLegal(page: Page) {
  const nav = page.getByRole("navigation", { name: /^Rechtliches/ });
  await expect(nav.getByRole("link", { name: /^Impressum/ })).toHaveAttribute("href", new RegExp(`^/buchen/${slug}/impressum\\?h=`));
  await expect(nav.getByRole("link", { name: /^Datenschutz/ })).toHaveAttribute("href", new RegExp(`^/buchen/${slug}/datenschutz\\?h=`));
}

test("Anamnesebogen: Hinweise bei der Pflichtbestätigung, HbA1c am Feld erklärt, Danke fokussiert", async ({ page }) => {
  const { token, tokenHash } = generateLinkToken();
  await addLink("anamnesis", tokenHash);
  await page.goto(`/anamnese/${token}`);
  await expectLegal(page);

  await page.getByRole("checkbox", { name: /Diabetes/ }).first().check();
  await expectStructure(page);
  // WhatsApp ist in dieser Praxis nicht eingerichtet
  await expect(page.getByRole("checkbox", { name: /WhatsApp/ })).toHaveCount(0);
  const hba1c = page.getByLabel(/HbA1c/);
  await hba1c.fill("55");

  // Datenschutzhinweise in neuem Tab: erreichbar ohne Website und ohne Online-Buchung, Eingaben bleiben stehen
  const [legal] = await Promise.all([page.waitForEvent("popup"), page.getByRole("link", { name: /^Datenschutzhinweise lesen/ }).click()]);
  await expect(legal.getByRole("heading", { level: 1, name: "Datenschutz" })).toBeVisible();
  await expect(legal.getByRole("heading", { name: "Online-Anamnesebogen" })).toBeVisible();
  await expect(legal.getByRole("link", { name: /Termin buchen/ })).toHaveCount(0);
  await legal.close();
  await expect(hba1c).toHaveValue("55");

  await page.getByRole("checkbox", { name: /Datenschutzhinweise der Praxis erhalten/ }).check();
  await page.getByRole("button", { name: "Fragebogen absenden" }).click();
  await expect(hba1c).toHaveAttribute("aria-invalid", "true");
  await expect(hba1c).toHaveAccessibleDescription(/mmol\/mol.*z\. B\. 7,2/);
  await hba1c.fill("7,2 %");
  await page.getByRole("button", { name: "Fragebogen absenden" }).click();
  const done = page.getByRole("region", { name: "Vielen Dank!" });
  await expect(done).toBeFocused();
  await expectStructure(page);
});

test("Portal: Absage bestätigt und fokussiert, Buchung angesagt, Hinweise verlinkt", async ({ page }) => {
  const token = newPortalToken();
  await addLink("portal", hashPortalToken(token));
  await practice.asOrg((c) =>
    c.query("insert into appointments (id, organization_id, patient_id, starts_at, ends_at, status) values ($1,$2,$3, date_trunc('hour', now()) + interval '20 days', date_trunc('hour', now()) + interval '20 days 30 minutes', 'planned')", [randomUUID(), practice.org, patient]),
  );
  // Sitzung abgelaufen bzw. keine: trotzdem Überschrift und main
  await page.goto("/portal");
  await expect(page.getByRole("heading", { level: 1, name: "Sitzung abgelaufen oder Link ungültig" })).toBeVisible();
  await expectStructure(page);

  await page.goto(`/portal/${token}`);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole("heading", { name: "Hallo Erika!" })).toBeVisible();
  await expectLegal(page);
  await expectStructure(page);
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Termin absagen" }).click();
  const ok = page.getByRole("status").filter({ hasText: /Ihr Termin am .* wurde abgesagt/ });
  await expect(ok).toBeFocused();
  // auch nachdem der Termin aus der Liste verschwunden ist, bleibt die Bestätigung stehen
  await expect(page.getByText(/Keine Termine geplant/)).toBeVisible();
  await expect(ok).toBeVisible();
  await expect(ok).toBeFocused();

  await page.getByRole("link", { name: "Datenschutz" }).click();
  await expect(page.getByText("podo_portal")).toBeVisible();
  // Verweis bleibt beim Wechsel zum Impressum erhalten; ohne Verweis gibt es die Seite nicht
  await expectLegal(page);
  await page.getByRole("link", { name: "Impressum" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Impressum" })).toBeVisible();
  expect((await page.request.get(`/buchen/${slug}/impressum`)).status()).toBe(404);
});

test("Wartelisten-Angebot: vergeben, abgelaufen und ungültig haben Überschrift, main und Hinweise", async ({ page }) => {
  const token = newPortalToken();
  const appt = randomUUID();
  // immer ein Dienstagvormittag: an einem Sonntag ist die Praxis zu und das Angebot gilt als vergeben
  await practice.asOrg((c) =>
    c.query("insert into appointments (id, organization_id, starts_at, ends_at, status, title) values ($1,$2, date_trunc('week', now()) + interval '57 weeks 1 day 10 hours', date_trunc('week', now()) + interval '57 weeks 1 day 10 hours 30 minutes', 'cancelled', 'E2E Angebot')", [appt, practice.org]),
  );
  await addLink("waitlist_offer", hashPortalToken(token), appt);
  await page.goto(`/portal/angebot/${token}`);
  await expect(page.getByRole("heading", { level: 1, name: "Ein Termin ist frei geworden" })).toBeVisible();
  await expectLegal(page);
  await expectStructure(page);
  await practice.asOrg((c) => c.query("update patient_links set expires_at = now() - interval '1 minute' where token_hash = $1", [hashPortalToken(token)]));
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Angebot abgelaufen" })).toBeVisible();
  // abgelaufener Link: kein neuer Verweis auf die Hinweise einer nicht öffentlichen Praxis
  await expect(page.getByRole("navigation", { name: /^Rechtliches/ })).toHaveCount(0);
  await practice.asOrg((c) => c.query("update patient_links set revoked_at = now() where token_hash = $1", [hashPortalToken(token)]));
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Leider schon vergeben" })).toBeVisible();
  await expectStructure(page);
  await page.goto(`/portal/angebot/${newPortalToken()}`);
  await expect(page.getByRole("heading", { level: 1, name: "Link ungültig" })).toBeVisible();
  await expectStructure(page);
});
