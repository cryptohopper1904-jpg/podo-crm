import "server-only";
import { cache } from "react";
import { requestMeta } from "@/lib/auth/session";
import { LEGAL_REF_PARAM, verifyLegalRef } from "@/lib/legal-ref";
import { clientKey, createRateLimiter } from "@/lib/rate-limit";
import { loadPracticeLegal, type PracticeLegal } from "@/server/website";

/**
 * Impressum/Datenschutz unter /buchen/<slug>/…: öffentlich nur, solange die Online-Buchung der Praxis erreichbar ist.
 * Sonst nur mit signiertem Verweis (?h=…, src/lib/legal-ref.ts), den Portal, Anamnesebogen und Wartelisten-Angebot
 * ausstellen, solange der persönliche Link gilt – auch noch nach beantragter Löschung. Ohne beides dieselbe 404 wie bei
 * unbekannter Praxis; ob eine Praxis Patientenseiten nutzt, ist über das Kürzel nicht zu erkennen. Freitexte der Website
 * (Impressum, Datenschutz) gehören zu einer nicht öffentlichen Website und fehlen deshalb beim Zugriff über den Verweis.
 */
export const loadBookingLegal = cache(async (slug: string, ref: string | null = null): Promise<(PracticeLegal & { legalRef: string | null }) | null> => {
  const legal = await loadPracticeLegal(slug, true);
  if (!legal) return null;
  if (legal.onlineBooking) return { ...legal, legalRef: null };
  if (!ref || !verifyLegalRef(legal.organizationId, ref)) return null;
  return { ...legal, imprint: "", privacy: "", legalRef: ref };
});

/** gegen Ausprobieren von Praxis-Kürzeln: je IP */
const limiter = createRateLimiter({ windowMs: 10 * 60_000, max: 60, maxKeys: 10_000 });
const loadLimited = cache(async (slug: string, ref: string | null) => {
  if (limiter.limited(clientKey(await requestMeta()))) return "limited" as const;
  return loadBookingLegal(slug, ref);
});

type LegalPageProps = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Für Seite und Metadaten (je Anfrage einmal gezählt und geladen) */
export async function loadLegalPage(props: LegalPageProps) {
  const ref = (await props.searchParams)[LEGAL_REF_PARAM];
  return loadLimited((await props.params).slug, typeof ref === "string" ? ref : null);
}
