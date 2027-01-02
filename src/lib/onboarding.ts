/** Onboarding-Assistent (/willkommen): Schritte und Fortschritt (organizations.onboarding). */
export const ONBOARDING_STEPS = [
  // „Wie viel möchtest du sehen?“ zuerst – bestimmt Navigation und Startseite der Inhaber:in (src/lib/view-level.ts)
  { key: "view", slug: "ansicht", label: "Ansicht" },
  { key: "practice", slug: "praxis", label: "Praxisdaten" },
  // Steuernummer und Bankverbindung: ohne sie fehlt auf Rechnungen eine Pflichtangabe bzw. der GiroCode
  { key: "invoice", slug: "rechnungen", label: "Rechnungen" },
  // ohne Öffnungszeiten bieten Online-Buchung und „Freien Termin finden“ Mo–Fr 8–18 Uhr an (UX E-02)
  { key: "hours", slug: "oeffnungszeiten", label: "Öffnungszeiten" },
  { key: "services", slug: "leistungen", label: "Leistungen" },
  // Bar-/Kartenzahlung: eigene Kasse oder PodoHero-Kasse – sonst tragen Belege unbemerkt Testsignaturen
  { key: "cash", slug: "kasse", label: "Kasse" },
  { key: "team", slug: "team", label: "Team einladen" },
  { key: "import", slug: "import", label: "Daten importieren" },
  { key: "integrations", slug: "schnittstellen", label: "Schnittstellen" },
  { key: "tour", slug: "rundgang", label: "Rundgang" },
  { key: "done", slug: "fertig", label: "Fertig" },
] as const;

export type OnboardingKey = (typeof ONBOARDING_STEPS)[number]["key"];
/** `guided`: neue Praxis – „Heute“ leitet in die Einrichtung, bis sie fertig oder auf später verschoben (`paused`) ist */
export type OnboardingProgress = Partial<Record<OnboardingKey | "guided" | "paused", boolean>>;

export const mustGuide = (p: OnboardingProgress | null | undefined): boolean => p?.guided === true && !p.done;

export const isOnboardingKey = (v: unknown): v is OnboardingKey => ONBOARDING_STEPS.some((s) => s.key === v);

export function stepBySlug(slug: unknown) {
  return ONBOARDING_STEPS.find((s) => s.slug === slug) ?? null;
}

export function nextStep(key: OnboardingKey) {
  const i = ONBOARDING_STEPS.findIndex((s) => s.key === key);
  return ONBOARDING_STEPS[Math.min(i + 1, ONBOARDING_STEPS.length - 1)];
}

/** Erster noch offener Schritt (ohne „Fertig“), sonst „Fertig“ */
export function currentStep(p: OnboardingProgress) {
  return ONBOARDING_STEPS.find((s) => s.key !== "done" && !p[s.key]) ?? ONBOARDING_STEPS[ONBOARDING_STEPS.length - 1];
}

export function onboardingPercent(p: OnboardingProgress): number {
  const steps = ONBOARDING_STEPS.filter((s) => s.key !== "done");
  return Math.round((steps.filter((s) => p[s.key]).length / steps.length) * 100);
}
