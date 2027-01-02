"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { withOrg } from "@/db";
import { organizations, products, services } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth/session";
import { isOnboardingKey, nextStep, type OnboardingKey } from "@/lib/onboarding";
import { isTemplateId, SERVICE_TEMPLATES } from "@/lib/service-templates";
import { isBillingMode } from "@/lib/features";
import { berlinDateIso } from "@/lib/format";
import { parseQualification } from "@/lib/qualification";
import { saveQualification } from "@/server/qualification";
import { setBillingMode } from "@/server/features";
import { isViewLevel } from "@/lib/view-level";
import { saveViewLevel } from "@/server/view-level";
import { CASH_SETUPS, type CashSetup } from "@/server/onboarding";
import { externalRegisterEnabled, externalRegisterReason, KasseError, setExternalRegister } from "@/server/kasse";
import { saveBankTaxAction, saveOpeningHoursAction } from "../einstellungen/actions";
import { optEmail, optZip } from "@/lib/form-fields";

export type WelcomeState = { error?: string; ok?: string } | undefined;

async function ownerAuth() {
  const auth = await requireAuth("settings.manage");
  if (auth.role !== "owner" || auth.support) redirect("/kein-zugriff");
  return auth;
}

async function markDone(orgId: string, key: OnboardingKey) {
  await withOrg(orgId, (tx) =>
    tx
      .update(organizations)
      .set({ onboarding: sql`${organizations.onboarding} || ${JSON.stringify({ [key]: true })}::jsonb` })
      .where(eq(organizations.id, orgId)));
}

const goNext = (key: OnboardingKey): never => {
  revalidatePath("/heute");
  redirect(`/willkommen?schritt=${nextStep(key).slug}`);
};

const opt = z.string().trim().max(300).optional().transform((v) => v || null);

export async function savePracticeStepAction(_: WelcomeState, form: FormData): Promise<WelcomeState> {
  const auth = await ownerAuth();
  const d = z
    .object({
      name: z.string().trim().min(2, "Bitte den Praxisnamen angeben.").max(200),
      street: opt, zip: optZip, city: opt, phone: opt, email: optEmail,
      state: z.string().length(2),
      smallBusiness: z.string().optional(),
      billingMode: z.string().optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!d.success) return { error: d.error.issues[0]?.message ?? "Eingaben prüfen." };
  const { smallBusiness, billingMode, ...rest } = d.data;
  // vor dem Speichern prüfen, damit bei fehlerhaften Angaben nichts gespeichert wird; ohne Auswahl bleibt die Frage offen
  const qualification = form.has("qualificationKind") ? parseQualification(Object.fromEntries(form), berlinDateIso(new Date())) : null;
  if (qualification && "error" in qualification) return { error: qualification.error };
  await withOrg(auth.organization.id, (tx) => tx.update(organizations).set({ ...rest, smallBusiness: smallBusiness === "on" }).where(eq(organizations.id, auth.organization.id)));
  // Praxis-Modus (src/lib/features.ts): nur Privat-/Selbstzahler oder mit Kassenzulassung
  if (isBillingMode(billingMode)) await setBillingMode(auth, billingMode, "onboarding");
  if (qualification) await saveQualification(auth, qualification.value, "onboarding");
  await markDone(auth.organization.id, "practice");
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "onboarding.practice" });
  return goNext("practice");
}

export async function applyServiceTemplateAction(_: WelcomeState, form: FormData): Promise<WelcomeState> {
  const auth = await ownerAuth();
  const tpl = form.get("template");
  if (!isTemplateId(tpl)) return { error: "Bitte eine Vorlage wählen." };
  const org = auth.organization.id;
  const all = SERVICE_TEMPLATES[tpl].services();
  // Vorhandene Kürzel bleiben unverändert (keine Überschreibung eigener Preise); Kürzel, die schon ein Produkt hat,
  // werden übersprungen (Schnelleingabe in der Rechnung: Leistungen und Produkte teilen sich die Kürzel)
  await withOrg(org, async (tx) => {
    const taken = new Set(
      (await tx.select({ code: products.code }).from(products).where(eq(products.organizationId, org))).map((p) => (p.code ?? "").toUpperCase()).filter(Boolean),
    );
    const rows = all.filter((s) => !taken.has(s.code.toUpperCase()));
    if (!rows.length) return;
    await tx
      .insert(services)
      .values(rows.map((s) => ({ ...s, organizationId: org })))
      .onConflictDoNothing({ target: [services.organizationId, services.code] });
  });
  // Vorlage „Nur Selbstzahler“ → Praxis-Modus „nur Privat-/Selbstzahler“
  if (tpl === "selfpay") await setBillingMode(auth, "private_only", "onboarding");
  await markDone(org, "services");
  await audit({ organizationId: org, userId: auth.user.id, action: "onboarding.services", meta: { template: tpl } });
  return goNext("services");
}

/** Schritt „Ansicht“: persönliche Ansicht der Inhaber:in speichern (wie Einstellungen → Ansicht) */
export async function saveViewStepAction(_: WelcomeState, form: FormData): Promise<WelcomeState> {
  const auth = await ownerAuth();
  const level = form.get("level");
  if (!isViewLevel(level)) return { error: "Bitte eine Ansicht wählen." };
  if (!(await saveViewLevel(auth.user.id, level))) return { error: "Konnte nicht gespeichert werden." };
  await markDone(auth.organization.id, "view");
  revalidatePath("/", "layout");
  return goNext("view");
}

/** Schritt „Öffnungszeiten“: speichert wie Einstellungen → Öffnungszeiten (gleiche Prüfung, gleiches Protokoll) */
export async function saveHoursStepAction(_: WelcomeState, form: FormData): Promise<WelcomeState> {
  const auth = await ownerAuth();
  const res = await saveOpeningHoursAction(undefined, form);
  if (res?.error) return { error: res.error };
  await markDone(auth.organization.id, "hours");
  return goNext("hours");
}

/** Schritt „Rechnungen“: Steuer- und Bankangaben, gespeichert wie Einstellungen → Bankverbindung & Steuer */
export async function saveInvoiceStepAction(_: WelcomeState, form: FormData): Promise<WelcomeState> {
  const auth = await ownerAuth();
  const res = await saveBankTaxAction(undefined, form);
  if (res?.error) return { error: res.error };
  await markDone(auth.organization.id, "invoice");
  return goNext("invoice");
}

/**
 * Schritt „Kasse“: eigene Kasse mit TSE schaltet „Eigene Praxiskasse verwenden“ ein (gleiche Prüfung und gleiches Protokoll
 * wie unter Kasse), die anderen Antworten schalten sie aus. Die Antwort steht in settings.cashSetup (src/server/onboarding.ts).
 */
export async function saveCashStepAction(_: WelcomeState, form: FormData): Promise<WelcomeState> {
  const auth = await ownerAuth();
  const choice = form.get("cash") as CashSetup;
  if (!CASH_SETUPS.includes(choice)) return { error: "Bitte wähle aus, wie du Bar- und Kartenzahlungen erfasst." };
  const org = auth.organization.id;
  const external = choice === "external";
  const reason = external ? externalRegisterReason.safeParse(form.get("register") ?? "") : null;
  if (reason && !reason.success) return { error: "Bitte gib dein Kassensystem an, z. B. Hersteller und Modell." };
  const active = await externalRegisterEnabled(auth);
  if (active !== external) {
    try {
      await setExternalRegister(auth, external, reason?.data ?? "Geändert bei der Einrichtung der Praxis");
    } catch (e) {
      if (e instanceof KasseError) return { error: e.message };
      throw e;
    }
  }
  await withOrg(org, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || ${JSON.stringify({ cashSetup: choice, ...(active && reason?.success ? { externalCashRegisterInfo: reason.data } : {}) })}::jsonb` })
      .where(eq(organizations.id, org)));
  await audit({ organizationId: org, userId: auth.user.id, action: "onboarding.cash", meta: { choice } });
  await markDone(org, "cash");
  revalidatePath("/kasse");
  return goNext("cash");
}

/** „Später weitermachen“: „Heute“ leitet nicht mehr hierher, die Karte „Praxis einrichten“ bleibt dort stehen */
export async function pauseSetupAction() {
  const auth = await ownerAuth();
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({ onboarding: sql`(${organizations.onboarding} - 'guided') || '{"paused": true}'::jsonb` })
      .where(eq(organizations.id, auth.organization.id)));
  revalidatePath("/heute");
  redirect("/heute");
}

/** Schritte ohne eigenes Formular (Team, Import, Schnittstellen, Rundgang, Fertig) abhaken bzw. überspringen. */
export async function completeStepAction(form: FormData) {
  const auth = await ownerAuth();
  const key = form.get("step");
  if (!isOnboardingKey(key)) redirect("/willkommen");
  await markDone(auth.organization.id, key);
  if (key === "done") {
    await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "onboarding.done" });
    revalidatePath("/heute");
    redirect("/heute");
  }
  goNext(key);
}
