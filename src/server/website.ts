import "server-only";
import { cache } from "react";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { consents, integrationConnections, organizations, patientLinks, services } from "@/db/schema";
import { isPrivateOnly } from "@/lib/features";
import { imprintSettings, missingImprintFields, type ImprintField, type ImprintSettings } from "@/lib/imprint";
import { aiReplyDisclosure, type AiReplyDisclosure } from "@/lib/ai-replies";
import { avvAcceptedAtLeast, RETENTION_MIN_AVV } from "@/lib/legal";
import { OFFER_PURPOSE } from "@/lib/waitlist";
import { PORTAL_PURPOSE } from "@/lib/portal";
import { LEGAL_REF_PARAM, signLegalRef } from "@/lib/legal-ref";
import { mailSettingsFor } from "@/server/mail";
import { bookingBlockedByImprint, publicBookingAvailable } from "@/server/portal-booking";
import { defaultServiceDescription, homeVisitAreas, safeUrl, websiteOpeningHours, websitePublished, websiteSettings, type OpeningHour } from "@/lib/website";

/**
 * Öffentliche Praxis-Website (/p/[slug]): liefert NUR öffentliche Geschäftsangaben der Praxis
 * (Name, Adresse, Kontakt, Leistungen, Zeiten) – nie Patientendaten. null, wenn nicht veröffentlicht.
 */
export type PublicSite = {
  slug: string;
  name: string;
  legalName: string | null;
  street: string | null;
  zip: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  vatId: string | null;
  websiteUrl: string | null;
  claim: string;
  about: string;
  practitioner: { name: string; qualification?: string } | null;
  openingDate: string | null;
  imprint: string;
  /** strukturierte Impressums-Pflichtangaben (Einstellungen → Praxis, src/lib/imprint.ts) */
  imprintInfo: ImprintSettings;
  privacy: string;
  /** KI-Antwortvorschläge eingeschaltet: Anbieter und Land für die Datenschutzhinweise (src/lib/ai-replies.ts), sonst null */
  aiReplies: AiReplyDisclosure | null;
  /**
   * Automatische Löschung unbestätigter Online-Anfragen nach 6 Monaten aktiv (AVV ab RETENTION_MIN_AVV akzeptiert –
   * dieselbe Prüfung wie der Löschlauf, src/server/online-request-retention.ts); sonst kein fester Zeitraum im Text
   */
  onlineRequestRetention: boolean;
  /** genutzte Patientenseiten und Nachrichtendienste – die Datenschutzhinweise nennen nur, was die Praxis wirklich nutzt */
  patientPages: PatientPagesUse;
  showPrices: boolean;
  onlineBooking: boolean;
  /** Praxis nur für Privatpatient:innen & Selbstzahler (src/lib/features.ts): Badge, keine Kassen-Hinweise */
  privateOnly: boolean;
  openingHours: OpeningHour[];
  homeVisitAreas: string[];
  services: { name: string; description: string; durationMin: number; priceCents: number | null; category: string }[];
};

/** Welche Patientenseiten (persönliche Links) und Nachrichtendienste nutzt die Praxis? */
export type PatientPagesUse = {
  portal: boolean;
  anamnesis: boolean;
  offer: boolean;
  sms: boolean;
  /** WhatsApp eingerichtet oder mindestens eine gültige Einwilligung (dann zeigt die Akte den WhatsApp-Link) */
  whatsapp: boolean;
  /** WhatsApp-Schnittstelle eingerichtet (Kästchen im Anamnesebogen) */
  whatsappConnected: boolean;
  /** E-Mails der Praxis gehen über den Mail-Server von PodoHero (PATIENT_MAIL_VIA_PLATFORM=1, kein eigenes Konto) */
  mailViaPlatform: boolean;
};

/** Gilt bei irgendeiner Person eine WhatsApp-Einwilligung (jeweils neuester Eintrag)? Nach außen nur ja/nein je Praxis. */
async function anyWhatsappConsent(organizationId: string): Promise<boolean> {
  return withOrg(organizationId, async (tx) => {
    const latest = tx
      .selectDistinctOn([consents.patientId], { granted: consents.granted })
      .from(consents)
      .where(and(eq(consents.organizationId, organizationId), eq(consents.type, "whatsapp")))
      .orderBy(consents.patientId, desc(consents.recordedAt), asc(consents.granted))
      .as("latest");
    return (await tx.select({ granted: latest.granted }).from(latest).where(eq(latest.granted, true)).limit(1)).length > 0;
  });
}

async function mailViaPlatform(organizationId: string): Promise<boolean> {
  if (process.env.PATIENT_MAIL_VIA_PLATFORM !== "1") return false;
  const s = await mailSettingsFor(organizationId);
  return s.kind === "smtp" && s.source === "platform";
}

/** Hat die Praxis je einen persönlichen Link dieser Art erzeugt? (patient_links hat keine RLS, daher immer mit Mandant) */
async function usedLinkPurposes(organizationId: string): Promise<Set<string>> {
  const rows = await db.selectDistinct({ purpose: patientLinks.purpose }).from(patientLinks).where(eq(patientLinks.organizationId, organizationId));
  return new Set(rows.map((r) => r.purpose));
}

export async function patientPagesUse(organizationId: string): Promise<PatientPagesUse> {
  const purposes = await usedLinkPurposes(organizationId);
  // nur eingerichtete Anbieter: „disconnected“ und Testmodus („mock“) versenden nichts
  const active = await withOrg(organizationId, (tx) =>
    tx
      .select({ provider: integrationConnections.provider, status: integrationConnections.status })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.organizationId, organizationId), inArray(integrationConnections.provider, ["sms", "whatsapp"]))),
  );
  const uses = (p: string) => active.some((c) => c.provider === p && c.status !== "disconnected" && c.status !== "mock");
  return { portal: purposes.has(PORTAL_PURPOSE), anamnesis: purposes.has("anamnesis"), offer: purposes.has(OFFER_PURPOSE), sms: uses("sms"), whatsapp: uses("whatsapp") || (await anyWhatsappConsent(organizationId)), whatsappConnected: uses("whatsapp"), mailViaPlatform: await mailViaPlatform(organizationId) };
}

const PUBLIC_CATEGORIES = ["treatment", "brace", "cosmetic", "travel"];

export const loadPublicSite = cache(async (slug: string): Promise<PublicSite | null> => {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
  const [o] = await db.select().from(organizations).where(eq(organizations.slug, slug));
  if (!o || o.deletionRequestedAt || !websitePublished(o)) return null;
  const settings = o.settings ?? {};
  const w = websiteSettings(settings);
  const svc = await withOrg(o.id, (tx) =>
    tx
      .select({ code: services.code, name: services.name, priceCents: services.priceCents, durationMin: services.durationMin, category: services.category })
      .from(services)
      .where(and(eq(services.organizationId, o.id), eq(services.active, true), inArray(services.category, PUBLIC_CATEGORIES)))
      .orderBy(asc(services.name)),
  );
  const practitioner = settings.practitioner as { name?: unknown; qualification?: unknown } | undefined;
  return {
    slug: o.slug,
    name: o.name,
    legalName: o.legalName,
    street: o.street,
    zip: o.zip,
    city: o.city,
    phone: o.phone,
    email: o.email,
    vatId: o.vatId,
    websiteUrl: safeUrl(settings.websiteUrl),
    claim: w.claim,
    about: w.about,
    practitioner: typeof practitioner?.name === "string" && practitioner.name ? { name: practitioner.name, qualification: typeof practitioner.qualification === "string" ? practitioner.qualification : undefined } : null,
    openingDate: typeof settings.openingDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(settings.openingDate) ? settings.openingDate : null,
    imprint: w.imprint,
    imprintInfo: imprintSettings(settings),
    privacy: w.privacy,
    aiReplies: aiReplyDisclosure(settings),
    onlineRequestRetention: avvAcceptedAtLeast(settings, RETENTION_MIN_AVV),
    patientPages: await patientPagesUse(o.id),
    showPrices: w.showPrices,
    // „Termin online buchen“ nur, wenn /buchen wirklich erreichbar ist (eingeschaltet, Impressum vollständig, kein
    // Nur-Lesen/Löschantrag) – gleiche Regel wie Buchungsseite und Datenschutzblock (src/server/portal-booking.ts)
    onlineBooking: await publicBookingAvailable(o.id),
    privateOnly: isPrivateOnly(o),
    openingHours: websiteOpeningHours(settings),
    homeVisitAreas: homeVisitAreas(settings),
    services: svc.map((s) => ({
      name: s.name,
      description: w.serviceDescriptions[s.code] ?? defaultServiceDescription(s.name),
      durationMin: s.durationMin,
      // 0 € = Platzhalter → „auf Anfrage“
      priceCents: s.priceCents > 0 ? s.priceCents : null,
      category: s.category,
    })),
  };
});

/** Angaben für Impressum und Datenschutzhinweise einer Praxis (Website /p und Online-Buchung /buchen) */
export type PracticeLegal = Pick<PublicSite, "slug" | "name" | "legalName" | "street" | "zip" | "city" | "phone" | "email" | "vatId" | "imprint" | "imprintInfo" | "privacy" | "aiReplies" | "onlineRequestRetention" | "patientPages" | "onlineBooking"> & {
  organizationId: string;
  /** Praxis-Website veröffentlicht → Impressum/Datenschutz unter /p/<slug>/…, sonst Ersatzseiten unter /buchen/<slug>/… */
  websitePublished: boolean;
};

/**
 * Impressum/Datenschutz der Praxis ohne Website-Pflicht (für die Online-Buchung): dieselben Stammdaten und Texte wie
 * die Praxis-Website (Einstellungen → Praxis bzw. Website). null bei unbekannter Praxis oder beantragter Löschung;
 * mit `afterDeletionRequest` auch dann (nur für den signierten Verweis, buchen/[slug]/_legal/load.ts).
 */
export const loadPracticeLegal = cache(async (slug: string, afterDeletionRequest = false): Promise<PracticeLegal | null> => {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
  const [o] = await db.select().from(organizations).where(eq(organizations.slug, slug));
  if (!o || (o.deletionRequestedAt && !afterDeletionRequest)) return null;
  const w = websiteSettings(o.settings ?? {});
  return {
    organizationId: o.id,
    slug: o.slug,
    name: o.name,
    legalName: o.legalName,
    street: o.street,
    zip: o.zip,
    city: o.city,
    phone: o.phone,
    email: o.email,
    vatId: o.vatId,
    imprint: w.imprint,
    imprintInfo: imprintSettings(o.settings ?? {}),
    privacy: w.privacy,
    aiReplies: aiReplyDisclosure(o.settings ?? {}),
    onlineRequestRetention: avvAcceptedAtLeast(o.settings ?? {}, RETENTION_MIN_AVV),
    patientPages: await patientPagesUse(o.id),
    onlineBooking: await publicBookingAvailable(o.id),
    websitePublished: websitePublished(o),
  };
});

/**
 * Links zu Impressum und Datenschutzhinweisen der Praxis (Website, sonst Ersatzseiten der Online-Buchung). Mit `legalRef`
 * immer die Ersatzseiten samt signiertem Verweis.
 */
export function practiceLegalLinks(p: Pick<PracticeLegal, "slug" | "websitePublished"> & { legalRef?: string | null }) {
  const q = p.legalRef ? `?${LEGAL_REF_PARAM}=${p.legalRef}` : "";
  const base = p.websitePublished && !q ? `/p/${p.slug}` : `/buchen/${p.slug}`;
  return { imprint: `${base}/impressum${q}`, privacy: `${base}/datenschutz${q}` };
}

export type PatientPageLegal = { name: string; links: { imprint: string; privacy: string } };

/**
 * Impressum/Datenschutz für die Fußzeile der Patientenseiten (Portal, Anamnesebogen, Wartelisten-Angebot) – die Praxis
 * ist dort über den persönlichen Link bekannt. Sind die Seiten nicht ohnehin öffentlich (Website oder Online-Buchung),
 * tragen die Links einen kurzlebigen signierten Verweis – auch nach beantragter Löschung, solange Links noch gelten.
 * `linkValid = false` (Link abgelaufen): kein neuer Verweis, also null, wenn es keine öffentlichen Seiten gibt.
 */
export async function patientPageLegal(organizationId: string, linkValid = true): Promise<PatientPageLegal | null> {
  const [o] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  if (!o) return null;
  const published = !o.deletionRequestedAt && websitePublished(o);
  const isPublic = published || (await publicBookingAvailable(o.id));
  if (!isPublic && !linkValid) return null;
  return { name: o.name, links: practiceLegalLinks({ slug: o.slug, websitePublished: published, legalRef: isPublic ? null : signLegalRef(o.id) }) };
}

export type ImprintWarning = { missing: ImprintField[]; blocks: "booking" | "patientPages" };

/**
 * Hinweis in der App (Heute, Einstellungen): Impressum unvollständig und die Praxis braucht es – Online-Buchung ist
 * eingeschaltet (dann gesperrt) oder sie nutzt Patientenseiten mit persönlichem Link. Sonst null.
 */
export async function imprintWarning(organizationId: string): Promise<ImprintWarning | null> {
  const booking = await bookingBlockedByImprint(organizationId);
  if (booking) return { missing: booking, blocks: "booking" };
  const [o] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  if (!o) return null;
  const missing = missingImprintFields(o, o.settings ?? {});
  if (!missing.length) return null;
  const used = await usedLinkPurposes(organizationId);
  return [PORTAL_PURPOSE, "anamnesis", OFFER_PURPOSE].some((p) => used.has(p)) ? { missing, blocks: "patientPages" } : null;
}
