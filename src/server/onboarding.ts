import "server-only";
import { and, eq } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { integrationConnections, organizations } from "@/db/schema";
import { fiscalIsTestMode } from "@/integrations/tse";
import type { AuthContext } from "@/lib/auth/session";
import { practiceGaps } from "@/lib/invoice-required";
import { usesExternalRegister } from "@/lib/kasse/model";
import { mustGuide, type OnboardingProgress } from "@/lib/onboarding";
import { storedPracticeHours } from "@/lib/opening-hours";
import { readQualification } from "@/lib/qualification";

/** Neue Praxis, Einrichtung weder fertig noch verschoben: „Heute“ leitet die Inhaber:in nach /willkommen. */
export async function guideToSetup(auth: AuthContext): Promise<boolean> {
  if (auth.role !== "owner" || auth.support || auth.readOnly) return false;
  const [o] = await db.select({ onboarding: organizations.onboarding }).from(organizations).where(eq(organizations.id, auth.organization.id));
  return mustGuide(o?.onboarding as OnboardingProgress | undefined);
}

/** Antwort aus dem Schritt „Kasse“ (settings.cashSetup) */
export const CASH_SETUPS = ["external", "podohero", "none"] as const;
export type CashSetup = (typeof CASH_SETUPS)[number];
export const cashSetupOf = (settings: unknown): CashSetup | null => {
  if (usesExternalRegister(settings)) return "external";
  const v = settings && typeof settings === "object" ? (settings as Record<string, unknown>).cashSetup : null;
  return v === "podohero" || v === "none" ? v : null;
};

export type SetupCheck = { label: string; done: boolean; hint: string; href: string };

/** Letzter Schritt: Was ist eingerichtet, was fehlt noch? Aus den echten Einstellungen, nicht aus abgehakten Schritten. */
export async function setupChecks(auth: AuthContext, o: typeof organizations.$inferSelect): Promise<SetupCheck[]> {
  const org = auth.organization.id;
  const [mail] = await withOrg(org, (tx) =>
    tx
      .select({ id: integrationConnections.id })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, "email_imap"), eq(integrationConnections.status, "connected")))
      .limit(1));
  const gaps = practiceGaps(o);
  const cash = cashSetupOf(o.settings);
  const testRegister = cash === "podohero" && fiscalIsTestMode();
  return [
    { label: "Anschrift", done: gaps.address.length === 0, hint: "Pflichtangabe auf Rechnungen", href: "/willkommen?schritt=praxis" },
    { label: "Qualifikation", done: !!readQualification(o.settings), hint: "mit oder ohne Heilpraktikererlaubnis", href: "/willkommen?schritt=praxis" },
    { label: "Steuernummer oder USt-IdNr.", done: !gaps.taxId, hint: "Pflichtangabe auf Rechnungen", href: "/willkommen?schritt=rechnungen" },
    { label: "Bankverbindung", done: !!o.iban, hint: "für Überweisungen und den GiroCode auf Rechnungen", href: "/willkommen?schritt=rechnungen" },
    { label: "Öffnungszeiten", done: !!storedPracticeHours(o.settings ?? {}), hint: "sonst gelten Montag bis Freitag, 8 bis 18 Uhr", href: "/willkommen?schritt=oeffnungszeiten" },
    {
      label: "Kasse",
      done: cash !== null && !testRegister,
      hint: testRegister ? "Die PodoHero-Kasse läuft noch im Testmodus. Ihre Belege sind keine gültigen Kassenbelege." : "festlegen, wie du Bar- und Kartenzahlungen erfasst",
      href: "/willkommen?schritt=kasse",
    },
    { label: "E-Mail-Versand", done: !!mail, hint: "für Terminerinnerungen und Rechnungen per E-Mail", href: "/einstellungen/schnittstellen" },
  ];
}
