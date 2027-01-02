"use server";

import { log } from "@/lib/log";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, withOrg, type Tx } from "@/db";
import { memberships, organizations, passwordResets, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { hashPassword, passwordProblem } from "@/lib/auth/password";
import { requireAuth, revokeUserSessions } from "@/lib/auth/session";
import { generateTotpSecret, matchTotpStep } from "@/lib/auth/totp";
import { passwordCheckProblem } from "@/lib/auth/password-check";
import { ROLES } from "@/lib/auth/permissions";
import { berlinDateIso, parseMoney } from "@/lib/format";
import { parseQualification, readQualification, titleConflict } from "@/lib/qualification";
import { saveQualification } from "@/server/qualification";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { seatCounts, seatProblem } from "@/lib/plans";
import { usedSeats } from "@/server/billing";
import { isValidBic, isValidIban, normalizeBic, normalizeIban } from "@/lib/epc-qr";
import { BOOKING_CHANNELS, LIMITS as DOC_LIMITS, MAX_DUE_DAYS } from "@/lib/practice-documents";
import { LOGO_KINDS, LogoError, removeLogo, uploadLogo } from "@/server/practice-logos";
import { setBillingMode } from "@/server/features";
import { INVITE_OK, inviteMember, revokeInvite } from "@/server/invites";
import { Gkv302Fehler, KOTR_MAX_BYTES, kotrEntfernen, kotrHochladen, saveTarifkennzeichen } from "@/server/gkv302-export";
import { ikProblem, isLegsCode } from "@/lib/rules/gkv-ids";
import { isValidIsoDate } from "@/lib/iso-date";
import {
  createServiceCategory,
  deleteServiceCategory,
  moveServiceCategory,
  moveServicesToCategory,
  releaseArchivedCodes,
  renameServiceCategory,
  saveService,
  ServiceCatalogError,
  setServiceActive,
} from "@/server/service-catalog";
import { dunningSettingsInput, saveDunningSettings } from "@/server/dunning";
import { DUNNING_STAGES } from "@/lib/dunning";
import { isClosedWeek, validateWeek, weekSummary, weekToList } from "@/lib/opening-hours";
import { DEFAULT_PROFESSION_STATE, DEFAULT_REGULATIONS, isKnownLegalForm, isKnownProfession, registerApplicable, requiresRegister } from "@/lib/imprint";
import { SUPPORT_PAYEE_MESSAGE } from "@/integrations/support-guard";
import { setOnlineBookingEnabled } from "@/server/portal-booking";
import { AI_PROVIDER_MAX, aiCountry, aiReplySettings } from "@/lib/ai-replies";
import { avvReacceptance, LEGAL_VERSIONS, storedLegalAcceptance } from "@/lib/legal";
import { optEmail, optZip } from "@/lib/form-fields";

export type SettingsState = { error?: string; ok?: string; secret?: string } | undefined;
const opt = z.string().trim().max(300).optional().transform((v) => v || null);

export async function savePracticeAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const d = z
    .object({
      name: z.string().trim().min(2),
      legalName: opt, street: opt, zip: optZip, city: opt, phone: opt, email: optEmail,
      state: z.string().length(2),
      smallBusiness: z.string().optional(),
      materialCost: z.string().optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!d.success) return { error: d.error.issues[0]?.message };
  const { smallBusiness, materialCost, ...rest } = d.data;
  // Heilpraktikererlaubnis: Erklärung der Praxis, deshalb nur Inhaber:in, nicht der Support. Vor dem Speichern prüfen.
  const sent = form.has("qualificationKind");
  if (sent && (auth.role !== "owner" || auth.support)) return { error: "Die Heilpraktikererlaubnis kann nur die Inhaber:in ändern." };
  const qualification = sent ? parseQualification(Object.fromEntries(form), berlinDateIso(new Date())) : null;
  if (qualification && "error" in qualification) return { error: qualification.error };
  // nur speichern, was sich gegenüber dem angezeigten Stand geändert hat – und nur, wenn dieser noch gilt
  const before = form.get("qualificationBefore");
  const changed = !!qualification && JSON.stringify(qualification.value) !== before;
  if (changed && typeof before === "string") {
    const [cur] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
    if (JSON.stringify(readQualification(cur?.settings)) !== before) return { error: "Die Heilpraktikererlaubnis wurde inzwischen in einem anderen Fenster geändert. Bitte die Seite neu laden." };
  }
  // Support: Name (GiroCode, Kontoinhaber) und Umsatzsteuer-Status bleiben, der Rest (Anschrift, Kontakt …) ist erlaubt
  if (auth.support) {
    const [cur] = await db
      .select({ name: organizations.name, legalName: organizations.legalName, smallBusiness: organizations.smallBusiness })
      .from(organizations)
      .where(eq(organizations.id, auth.organization.id));
    if (!cur || cur.name.trim() !== rest.name || (cur.legalName?.trim() || null) !== rest.legalName || cur.smallBusiness !== (smallBusiness === "on")) return { error: SUPPORT_PAYEE_MESSAGE };
  }
  // settings atomar zusammenführen (||), statt gelesene Einstellungen zurückzuschreiben – sonst überschreibt ein
  // gleichzeitiges Speichern (z. B. Impressum, Fahrten) die Änderung des anderen (AppSec)
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({
        ...rest,
        smallBusiness: smallBusiness === "on",
        settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || ${JSON.stringify({ materialCostCents: parseMoney(materialCost ?? "") ?? 350 })}::jsonb`,
      })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.practice" });
  const conflict = changed && qualification ? await saveQualification(auth, qualification.value, "settings") : null;
  // Anschrift/Kontakt gehören zum Impressum → Hinweis „Online-Buchung gesperrt“ (Einstellungen, Heute) neu prüfen
  revalidatePath("/einstellungen", "layout");
  revalidatePath("/heute");
  return { ok: conflict ? `Gespeichert. ${conflict} Ändern kannst du sie unter „Belege: Fußzeile & Terminbuchung“.` : "Gespeichert." };
}

/** Einstellungen → Praxis → Impressum (§ 5 DDG): strukturierte Pflichtangaben in settings.imprint (src/lib/imprint.ts). */
export async function saveImprintAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const d = z
    .object({
      owner: z.string().trim().max(200, "Name ist zu lang."),
      professionChoice: z.string().trim().max(120).optional(),
      professionOther: z.string().trim().max(120, "Berufsbezeichnung ist zu lang.").optional(),
      professionState: z.string().trim().max(120).optional(),
      regulations: z.string().trim().max(500, "Berufsrechtliche Regelungen: höchstens 500 Zeichen.").optional(),
      authority: z.string().trim().max(500, "Aufsichtsbehörde: höchstens 500 Zeichen.").optional(),
      legalForm: z.string().trim().max(60).optional().refine((v) => !v || isKnownLegalForm(v), "Bitte eine Rechtsform aus der Liste wählen."),
      registerCourt: z.string().trim().max(120, "Registergericht ist zu lang.").optional(),
      registerNumber: z.string().trim().max(60, "Registernummer ist zu lang.").optional(),
      economicId: z.string().trim().max(40, "Wirtschafts-ID ist zu lang.").optional(),
      dpo: z.string().trim().max(500, "Datenschutzbeauftragte:r: höchstens 500 Zeichen.").optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!d.success) return { error: d.error.issues[0]?.message };
  const v = d.data;
  const known = isKnownProfession(v.professionChoice ?? "");
  const profession = known ? v.professionChoice! : v.professionChoice ? (v.professionOther ?? "") : "";
  const [org] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
  const conflict = titleConflict(profession, readQualification(org?.settings));
  if (conflict) return { error: conflict };
  const legalForm = v.legalForm ?? "";
  const registered = requiresRegister(legalForm);
  const imprint = {
    owner: v.owner,
    profession,
    professionState: v.professionState || DEFAULT_PROFESSION_STATE,
    // PodG-Standardtext nur für die Berufsbezeichnungen nach PodG; bei Freitext nur eigene Angaben der Praxis
    regulations: known ? v.regulations || DEFAULT_REGULATIONS : v.regulations === DEFAULT_REGULATIONS ? "" : (v.regulations ?? ""),
    authority: v.authority ?? "",
    legalForm,
    // Pflicht bei registerpflichtiger Rechtsform, ohne Angabe der Rechtsform freiwillig; bei Rechtsform ohne Register
    // (Einzelpraxis, GbR) geleert (Code-Review N3)
    registerCourt: registerApplicable(legalForm) ? (v.registerCourt ?? "") : "",
    registerNumber: registerApplicable(legalForm) ? (v.registerNumber ?? "") : "",
    economicId: v.economicId ?? "",
    dpo: v.dpo ?? "",
  };
  // settings atomar zusammenführen (andere Schlüssel bleiben unverändert)
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || ${JSON.stringify({ imprint })}::jsonb` })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.imprint" });
  revalidatePath("/einstellungen", "layout");
  revalidatePath("/heute");
  const incomplete = !imprint.owner || !imprint.profession || (registered && (!imprint.registerCourt || !imprint.registerNumber));
  return { ok: incomplete ? "Gespeichert. Es fehlen noch Pflichtangaben – die Online-Buchung bleibt gesperrt." : "Gespeichert." };
}

/**
 * KI-Antwortvorschläge (Posteingang, Google-Bewertungen) an/aus – Standard aus. Einschalten nur durch die
 * Inhaber:in (Recht M-88-7) mit den Bestätigungen (AVV mit dem KI-Anbieter, Geheimhaltung nach § 203 Abs. 3 und 4
 * StGB, bei Drittland zusätzlich Angemessenheitsbeschluss/Standardvertragsklauseln) sowie Anbieter-Name und Land aus der
 * Liste; beides steht danach in den Datenschutzhinweisen der Online-Buchung. Ausschalten darf jede Person mit
 * settings.manage; dabei verfallen die Bestätigungen (nach erneutem Einschalten neu bestätigen, Recht N-88-7).
 * Nicht per Support-Freigabe: das sind Erklärungen der Praxis.
 */
export async function saveAiRepliesAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  if (auth.support) return { error: "Nur die Praxis selbst kann KI-Antwortvorschläge ein- oder ausschalten." };
  const enable = form.get("enabled") === "on";
  if (enable && auth.role !== "owner") return { error: "KI-Antwortvorschläge einschalten kann nur die Inhaberin bzw. der Inhaber der Praxis." };
  const provider = String(form.get("provider") ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  const countryRaw = String(form.get("country") ?? "").trim();
  if (provider.length > AI_PROVIDER_MAX) return { error: `Anbieter: höchstens ${AI_PROVIDER_MAX} Zeichen.` };
  const country = aiCountry(countryRaw);
  const avv = form.get("avvConfirmed") === "on";
  const confidentiality = form.get("confidentialityConfirmed") === "on";
  const transfer = form.get("transferConfirmed") === "on";
  if (enable) {
    if (!provider || !countryRaw) return { error: "Bitte Anbieter und Land des KI-Dienstes angeben." };
    if (!country) return { error: "Bitte das Land der Verarbeitung aus der Liste wählen." };
    if (!avv || !confidentiality) return { error: "Bitte beide Punkte bestätigen (AVV und Geheimhaltung) – sonst bleiben KI-Antwortvorschläge aus." };
    if (!country.euEea && !transfer) {
      return { error: "Für ein Land außerhalb von EU/EWR bitte bestätigen, dass ein Angemessenheitsbeschluss oder Standardvertragsklauseln bestehen." };
    }
  }
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
  const before = aiReplySettings(o?.settings);
  const now = new Date().toISOString();
  const aiReplies = enable
    ? { enabled: true, provider, country: country!.name, avvConfirmed: true, confidentialityConfirmed: true, transferConfirmed: !country!.euEea, at: now, by: auth.user.id }
    : // Anbieter/Land als Vorbelegung behalten, Bestätigungen nicht (gelten nur für die jeweilige Einschaltung)
      { enabled: false, provider: before.provider, country: before.country, avvConfirmed: false, confidentialityConfirmed: false, transferConfirmed: false, at: before.at, by: before.by, offAt: now, offBy: auth.user.id };
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || ${JSON.stringify({ aiReplies })}::jsonb` })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({
    organizationId: auth.organization.id,
    userId: auth.user.id,
    action: enable ? "settings.ai_replies.on" : "settings.ai_replies.off",
    meta: enable
      ? { provider, country: country!.name, avvConfirmed: true, confidentialityConfirmed: true, ...(country!.euEea ? {} : { transferConfirmed: true }) }
      : {},
  });
  revalidatePath("/einstellungen/praxis");
  revalidatePath("/posteingang");
  revalidatePath("/bewertungen");
  return { ok: enable ? "KI-Antwortvorschläge eingeschaltet. Die Datenschutzhinweise deiner Buchungsseite nennen jetzt den Anbieter." : "KI-Antwortvorschläge ausgeschaltet." };
}

/**
 * Nachträgliche Zustimmung zur aktuellen AVV durch die Inhaber:in (Hinweis in den Einstellungen). Gespeichert werden
 * Version, Zeitpunkt und Person (organizations.settings.legalAcceptance); erst danach läuft z. B. die automatische
 * Löschung unbestätigter Online-Anfragen (AVV § 3 Nr. 4).
 */
export async function acceptAvvAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  void form;
  const auth = await requireAuth("settings.manage");
  if (auth.role !== "owner" || auth.support) return { error: "Die AVV kann nur die Inhaberin bzw. der Inhaber der Praxis bestätigen." };
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
  const prev = storedLegalAcceptance(o?.settings);
  const legalAcceptance = avvReacceptance(prev, auth.user.id);
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || ${JSON.stringify({ legalAcceptance })}::jsonb` })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "legal.avv_accepted", meta: { avv: LEGAL_VERSIONS.avv, previous: prev?.avv ?? null } });
  revalidatePath("/einstellungen", "layout");
  revalidatePath("/heute");
  revalidatePath("/posteingang");
  return { ok: `AVV Version ${LEGAL_VERSIONS.avv} akzeptiert.` };
}

/**
 * Einstellungen → Öffnungszeiten: Zeitfenster je Wochentag (settings.practiceHours, eine Quelle der Wahrheit für
 * Verfügbarkeit, Online-Buchung, KI-Telefon und Website). Der alte Mo–Fr-Bereich (settings.opening) entfällt dabei.
 */
export async function saveOpeningHoursAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get("hours") ?? ""));
  } catch {
    return { error: "Öffnungszeiten konnten nicht gelesen werden." };
  }
  const v = validateWeek(raw);
  if (v.error !== undefined) return { error: v.error };
  const list = weekToList(v.week);
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`(coalesce(${organizations.settings}, '{}'::jsonb) - 'opening') || ${JSON.stringify({ practiceHours: list })}::jsonb` })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.opening_hours", meta: { hours: weekSummary(v.week) } });
  revalidatePath("/einstellungen/oeffnungszeiten");
  return { ok: isClosedWeek(v.week) ? "Gespeichert – die Praxis hat derzeit keine Öffnungszeiten." : "Gespeichert." };
}

/**
 * Person ins Team einladen. Die Antwort ist in beiden Fällen (neues oder bereits bestehendes Konto) dieselbe – keine
 * Konto-Enumeration; die Mitgliedschaft bleibt „ausstehend“, bis die Person sich anmeldet bzw. bestätigt
 * (src/server/invites.ts).
 */
export async function inviteMemberAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("users.manage");
  const d = z
    .object({
      name: z.string().trim().min(2, "Name fehlt"),
      email: z.string().trim().toLowerCase().email("E-Mail ungültig"),
      role: z.enum(["owner", "therapist", "reception", "trainee", "accountant"]),
      password: z.string(),
    })
    .safeParse(Object.fromEntries(form));
  if (!d.success) return { error: d.error.issues[0]?.message };
  const org = auth.organization.id;
  // Startpasswort IMMER prüfen (auch wenn es das Konto schon gibt) – sonst verriete die Fehlermeldung, ob ein Konto existiert
  const p = passwordProblem(d.data.password);
  if (p) return { error: `Startpasswort: ${p}` };
  // Plätze laut Tarif (Vorabprüfung; verbindlich in der gesperrten Transaktion)
  const seatPre = seatProblem(auth.billing, await usedSeats(org), d.data.role);
  if (seatPre) return { error: seatPre };
  const r = await inviteMember(org, d.data);
  if ("error" in r) return { error: r.error };
  // Mitgliedschafts- statt Benutzer-ID: die Benutzer-ID verriete, dass (und welches) Konto es schon gibt
  await audit({ organizationId: org, userId: auth.user.id, action: "member.invite", entity: "membership", entityId: r.membershipId, meta: { role: d.data.role } });
  revalidatePath("/einstellungen/team");
  return { ok: INVITE_OK };
}

/** Offene Einladung zurückziehen (nur ausstehende Mitgliedschaften der eigenen Praxis) */
export async function revokeInviteAction(form: FormData) {
  const auth = await requireAuth("users.manage");
  const id = z.string().uuid().safeParse(form.get("id"));
  if (!id.success) return;
  const r = await revokeInvite(auth.organization.id, id.data);
  if (r) await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "member.invite_revoked", entity: "membership", entityId: id.data });
  revalidatePath("/einstellungen/team");
}

async function currentSeatBilling(tx: Tx, org: string) {
  const [o] = await tx.select({ plan: organizations.plan, seats: organizations.seats }).from(organizations).where(eq(organizations.id, org));
  return o ?? { plan: "starter", seats: 1 };
}

export async function updateMemberAction(form: FormData) {
  const auth = await requireAuth("users.manage");
  const org = auth.organization.id;
  const parsed = z.object({ id: z.uuid(), role: z.enum(ROLES).optional() }).safeParse({ id: form.get("id"), role: form.get("role") || undefined });
  if (!parsed.success) return;
  const { id, role } = parsed.data;
  const active = form.get("active");
  const [m] = await db.select().from(memberships).where(and(eq(memberships.organizationId, org), eq(memberships.id, id)));
  if (!m || m.userId === auth.user.id) return; // eigene Rolle nicht ändern (Aussperren verhindern)
  // Ausstehende Einladung: nicht „entsperren“ (das umginge die Bestätigung der Person) – nur zurückziehen (revokeInviteAction)
  if (m.invitePending) return;
  const nextRole = role ?? m.role;
  const nextActive = active !== null ? active === "1" : m.active;
  const blocked = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seats:${org}`}))`);
    // Belegt die Person danach (neu) einen Platz? Dann Tarif-Plätze prüfen (z. B. Empfang → Podolog:in)
    const billing = await currentSeatBilling(tx, org);
    const takesSeat = nextActive && seatCounts(nextRole, billing.plan) && !(m.active && seatCounts(m.role, billing.plan));
    if (takesSeat && seatProblem(billing, await usedSeats(org, tx), nextRole)) return true;
    await tx
      .update(memberships)
      .set({ ...(role ? { role } : {}), ...(active !== null ? { active: active === "1" } : {}) })
      .where(and(eq(memberships.organizationId, org), eq(memberships.id, id)));
    return false;
  });
  if (blocked) redirect("/einstellungen/team?plaetze=voll");
  // Deaktiviert: laufende Sitzungen der Person in DIESER Praxis sofort beenden (andere Praxen bleiben unberührt)
  const revokedSessions = m.active && !nextActive ? await revokeUserSessions(m.userId, { organizationId: org }) : 0;
  // … und den Kalender-Abo-Link der Person verwerfen (er gilt je Person; in einer anderen Praxis erzeugt sie ihn neu)
  if (m.active && !nextActive) await db.update(users).set({ calendarFeedNonce: null }).where(eq(users.id, m.userId));
  await audit({ organizationId: org, userId: auth.user.id, action: "member.update", entity: "membership", entityId: id, meta: { role, active, revokedSessions } });
  revalidatePath("/einstellungen/team");
}

export async function saveServiceAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  // Prüfung, Kürzel-Regeln, Verweise und Audit: src/server/service-catalog.ts saveService
  let r: Awaited<ReturnType<typeof saveService>>;
  try {
    r = await saveService(auth, Object.fromEntries([...form.entries()].filter(([, v]) => v !== "")));
  } catch (e) {
    log.error("service.save_failed", { error: e });
    return { error: "Speichern hat nicht geklappt – bitte erneut versuchen." };
  }
  if ("error" in r) return { error: r.error };
  revalidatePath("/einstellungen/leistungen");
  return { ok: "Gespeichert." };
}

/**
 * Leistung archivieren bzw. wiederherstellen (services.active). Archivierte Leistungen erscheinen nicht mehr in
 * Termin-, Rechnungs- und Doku-Auswahl, Online-Buchung und Website; bestehende Termine/Rechnungen behalten sie.
 * Archivieren gibt das Kürzel frei („AN“ → „AN_archiv“); ist es beim Wiederherstellen vergeben, erscheint ein Hinweis.
 */
export async function setServiceActiveAction(form: FormData) {
  const auth = await requireAuth("settings.manage");
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success) return;
  const active = form.get("active") === "1";
  const back = String(form.get("back") ?? "");
  let r: Awaited<ReturnType<typeof setServiceActive>>;
  try {
    r = await setServiceActive(auth, id.data, active);
  } catch (e) {
    if (!(e instanceof ServiceCatalogError)) throw e;
    // z. B. alle Archiv-Kürzel belegt: feste Meldung über einen Schlüssel (kein freier Text in der URL)
    const qs = new URLSearchParams(back.replace(/^\?/, ""));
    qs.set("fehler", "archiv-kuerzel");
    qs.set("edit", id.data);
    redirect(`/einstellungen/leistungen?${qs}`);
  }
  revalidatePath("/einstellungen/leistungen");
  // Hinweis nur als fester Schlüssel – das betroffene Kürzel ermittelt die Seite selbst aus der DB
  if (r?.codeConflict || r?.codeInvalid !== undefined) {
    const qs = new URLSearchParams(back.replace(/^\?/, ""));
    qs.set("hinweis", r.codeConflict ? "kuerzel-belegt" : "kuerzel-ungueltig");
    qs.set("edit", id.data);
    redirect(`/einstellungen/leistungen?${qs}`);
  }
}

/** Kürzel früher archivierter Leistungen freigeben (Hinweis in der Archiv-Ansicht) */
export async function releaseArchivedCodesAction(form: FormData) {
  const auth = await requireAuth("settings.manage");
  const back = String(form.get("back") ?? "");
  const r = await releaseArchivedCodes(auth);
  revalidatePath("/einstellungen/leistungen");
  const qs = new URLSearchParams(back.replace(/^\?/, ""));
  qs.set("freigegeben", String(r.released));
  if (r.skipped) qs.set("uebersprungen", String(r.skipped));
  redirect(`/einstellungen/leistungen?${qs}`);
}

// ── Kategorien der Leistungen ──
export type CategoryState = { error?: string; ok?: string } | undefined;
const KAT_PATH = "/einstellungen/leistungen/kategorien";

async function categoryCall(fn: () => Promise<unknown>, ok: string): Promise<CategoryState> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof ServiceCatalogError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "Eingaben prüfen." };
    throw e;
  }
  revalidatePath(KAT_PATH);
  revalidatePath("/einstellungen/leistungen");
  return { ok };
}

export async function createCategoryAction(_: CategoryState, form: FormData): Promise<CategoryState> {
  const auth = await requireAuth("settings.manage");
  return categoryCall(() => createServiceCategory(auth, { name: form.get("name"), kind: form.get("kind") || undefined }), "Kategorie angelegt.");
}

export async function renameCategoryAction(_: CategoryState, form: FormData): Promise<CategoryState> {
  const auth = await requireAuth("settings.manage");
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success) return { error: "Kategorie nicht gefunden." };
  return categoryCall(() => renameServiceCategory(auth, id.data, form.get("name")), "Umbenannt.");
}

export async function moveCategoryAction(form: FormData) {
  const auth = await requireAuth("settings.manage");
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success) return;
  await moveServiceCategory(auth, id.data, form.get("dir") === "up" ? -1 : 1);
  revalidatePath(KAT_PATH);
  revalidatePath("/einstellungen/leistungen");
}

export async function moveServicesAction(_: CategoryState, form: FormData): Promise<CategoryState> {
  const auth = await requireAuth("settings.manage");
  const from = z.uuid().safeParse(form.get("id"));
  const to = z.uuid().safeParse(form.get("to"));
  if (!from.success || !to.success) return { error: "Bitte eine Ziel-Kategorie wählen." };
  return categoryCall(() => moveServicesToCategory(auth, from.data, to.data), "Leistungen verschoben.");
}

export async function deleteCategoryAction(_: CategoryState, form: FormData): Promise<CategoryState> {
  const auth = await requireAuth("settings.manage");
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success) return { error: "Kategorie nicht gefunden." };
  return categoryCall(() => deleteServiceCategory(auth, id.data), "Kategorie gelöscht.");
}

export async function startTotpAction(): Promise<SettingsState> {
  const auth = await requireAuth();
  if (auth.user.totpEnabled) return { error: "2FA ist bereits aktiv." };
  const [u] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, auth.user.id));
  const secret = generateTotpSecret();
  await db.update(users).set({ totpSecretEnc: encryptSecret(secret), totpEnabled: false }).where(and(eq(users.id, auth.user.id), eq(users.totpEnabled, false), eq(users.passwordHash, u?.hash ?? "")));
  return { secret };
}

export async function confirmTotpAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth();
  const [u] = await db.select().from(users).where(eq(users.id, auth.user.id));
  if (!u.totpSecretEnc) return { error: "Bitte zuerst einrichten." };
  const step = matchTotpStep(decryptSecret(u.totpSecretEnc), String(form.get("code") ?? ""));
  if (step === null) return { error: "Code stimmt nicht." };
  // nur, wenn das geprüfte Geheimnis noch gilt (das Konto könnte gerade zurückgesetzt worden sein)
  const [on] = await db.update(users).set({ totpEnabled: true, totpLastStep: step }).where(and(eq(users.id, auth.user.id), eq(users.totpSecretEnc, u.totpSecretEnc))).returning({ id: users.id });
  if (!on) return { error: "Bitte die Einrichtung neu starten." };
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "2fa.enabled" });
  revalidatePath("/einstellungen/sicherheit");
  return { ok: "Zwei-Faktor-Anmeldung ist aktiv." };
}

export async function changePasswordAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth();
  const [before] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, auth.user.id));
  const denied = await passwordCheckProblem({ userId: auth.user.id, organizationId: auth.organization.id, via: "password_change" }, String(form.get("current") ?? ""), "Aktuelles Passwort stimmt nicht.");
  if (denied) return { error: denied };
  const next = String(form.get("next") ?? "");
  const p = passwordProblem(next);
  if (p) return { error: p };
  // Kalender-Abo-Link verwerfen (calendarFeedNonce): wer das Passwort ändert, will alte Zugänge schließen
  // Nur, solange das geprüfte Passwort noch gilt: Ein parallel zurückgesetztes Konto (Ernennung zum Admin) darf nicht wieder aufgehen
  const [changed] = await db
    .update(users)
    .set({ passwordHash: await hashPassword(next), mustChangePassword: false, calendarFeedNonce: null })
    .where(and(eq(users.id, auth.user.id), eq(users.passwordHash, before?.hash ?? "")))
    .returning({ id: users.id });
  if (!changed) return { error: "Das Passwort wurde gerade an anderer Stelle geändert. Bitte melde dich neu an." };
  // offene Links zum Zurücksetzen könnten das neue Passwort sonst noch 30 Minuten lang überschreiben
  await db.update(passwordResets).set({ usedAt: new Date() }).where(and(eq(passwordResets.userId, auth.user.id), isNull(passwordResets.usedAt)));
  // Alle anderen Sitzungen beenden (z. B. auf einem verlorenen Gerät); die aktuelle bleibt bestehen
  const revokedSessions = await revokeUserSessions(auth.user.id, { exceptSessionId: auth.sessionId });
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "password.changed", meta: { revokedSessions } });
  return { ok: "Passwort geändert." };
}

/** Weak PINs, die leicht zu erraten sind (gleiche Ziffern, auf-/absteigende Folgen) */
const COMMON_PINS = new Set(["1212", "2580", "0815", "4711", "1004", "2000", "6969", "1122", "1313", "2468", "1357", "0007", "123123", "112233", "121212", "696969"]);
const weakPin = (pin: string) =>
  /^(\d)\1+$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin) || COMMON_PINS.has(pin) || /^(19|20)\d{2}$/.test(pin);

/** Entsperr-PIN für den Übergabe-Modus setzen oder entfernen (nur eigenes Konto, mit Passwort bestätigt). */
export async function setUnlockPinAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth();
  const denied = await passwordCheckProblem({ userId: auth.user.id, organizationId: auth.organization.id, via: "unlock_pin" }, String(form.get("current") ?? ""), "Passwort stimmt nicht.");
  if (denied) return { error: denied };
  if (form.get("remove") === "1") {
    await db.update(users).set({ unlockPinHash: null }).where(eq(users.id, auth.user.id));
    await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "unlock_pin.removed" });
    return { ok: "PIN entfernt – Entsperren geht jetzt nur mit dem Passwort." };
  }
  const pin = String(form.get("pin") ?? "");
  if (!/^\d{4,8}$/.test(pin)) return { error: "Die PIN muss aus 4 bis 8 Ziffern bestehen." };
  if (weakPin(pin)) return { error: "Bitte keine leicht zu erratende PIN (z. B. 1111 oder 1234)." };
  await db.update(users).set({ unlockPinHash: await hashPassword(pin) }).where(eq(users.id, auth.user.id));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "unlock_pin.set" });
  return { ok: "PIN gespeichert." };
}

/**
 * 2FA-Pflicht für alle Rollen der Praxis (Gesamt-Review H1). Inhaber:innen haben immer Pflicht-2FA;
 * hier legt die Inhaber:in fest, ob auch Team-Mitglieder sie brauchen (src/lib/auth/two-factor.ts).
 */
export async function saveSecurityPolicyAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("users.manage");
  const require2faAllRoles = form.get("require2faAllRoles") === "on";
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({ settings: sql`${organizations.settings} || jsonb_build_object('security', coalesce(${organizations.settings}->'security', '{}'::jsonb) || jsonb_build_object('require2faAllRoles', ${require2faAllRoles}::boolean))` })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "security.2fa_policy", meta: { require2faAllRoles } });
  revalidatePath("/einstellungen/sicherheit");
  return { ok: require2faAllRoles ? "Zwei-Faktor-Anmeldung ist jetzt für das ganze Team Pflicht." : "Zwei-Faktor-Anmeldung ist nur für Inhaber:innen Pflicht." };
}

/** Online-Buchung (Buchungsseite, Buchen im Patientenportal) ein- oder ausschalten */
export async function saveOnlineBookingAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const enabled = form.get("enabled") === "on";
  await setOnlineBookingEnabled(auth, enabled);
  revalidatePath("/", "layout");
  return { ok: enabled ? "Online-Buchung eingeschaltet." : "Online-Buchung ausgeschaltet." };
}

/** Praxis-Modus „nur Privat-/Selbstzahler“ (src/lib/features.ts) – nur settings.manage, protokolliert. */
export async function saveBillingModeAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const mode = form.get("privateOnly") === "on" ? "private_only" : "with_gkv";
  await setBillingMode(auth, mode, "settings");
  revalidatePath("/", "layout");
  return { ok: mode === "private_only" ? "Gespeichert – Kassen-Themen sind jetzt ausgeblendet." : "Gespeichert – Kassen-Themen sind wieder sichtbar." };
}

/**
 * Kassenzulassung (GKV-Stammdaten): IK der Praxis (Prüfziffer), Leistungserbringergruppenschlüssel, Zulassungsdatum,
 * Vertragsstand – nur settings.manage, protokolliert. Quellen: src/lib/rules/gkv-ids.ts, docs/GKV.md.
 */
export async function saveGkvMasterDataAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  if (auth.support) return { error: SUPPORT_PAYEE_MESSAGE };
  const d = z
    .object({
      ik: z.string().trim().max(20).optional().transform((v) => (v ? v.replace(/\s+/g, "") : null)),
      legsCode: z.string().trim().max(10).optional().transform((v) => v || null),
      // echtes Kalenderdatum in plausiblem Bereich (PR #111 A2)
      gkvAdmissionDate: z.string().trim().optional().transform((v) => v || null).refine((v) => v === null || isValidIsoDate(v, { minYear: 1990, maxYear: 2100 }), "Zulassungsdatum ungültig."),
      gkvContractNote: opt,
    })
    .safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")));
  if (!d.success) return { error: d.error.issues[0]?.message };
  const v = d.data;
  const ikError = ikProblem(v.ik, "IK der Praxis");
  if (ikError) return { error: ikError };
  if (v.legsCode && !isLegsCode(v.legsCode)) return { error: "Bitte einen Leistungserbringergruppenschlüssel aus der Liste wählen." };
  await withOrg(auth.organization.id, (tx) => tx.update(organizations).set(v).where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.gkv_master_data", meta: { ik: !!v.ik, legsCode: v.legsCode, admission: !!v.gkvAdmissionDate } });
  revalidatePath("/einstellungen/praxis");
  return { ok: "Gespeichert." };
}

/**
 * Vorschlag aus dem Import (Pododesk-Praxisstammdaten) übernehmen – nur per Klick, nur in LEERE Felder
 * (ein vorhandenes IK wird nie überschrieben). Werte werden erneut geprüft (IK-Prüfziffer, Datum).
 */
export async function applyGkvSuggestionAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  if (auth.support) return { error: SUPPORT_PAYEE_MESSAGE };
  const ik = String(form.get("ik") ?? "").replace(/\s+/g, "") || null;
  const admission = String(form.get("gkvAdmissionDate") ?? "") || null;
  if (ik && ikProblem(ik, "IK aus dem Import")) return { error: ikProblem(ik, "IK aus dem Import")! };
  if (admission && !isValidIsoDate(admission, { minYear: 1990, maxYear: 2100 })) return { error: "Zulassungsdatum ungültig." };
  // atomar: nur in LEERE Felder schreiben (bedingte Updates statt Lesen-dann-Schreiben, PR #111 A3) – parallel
  // gespeicherte Werte aus Einstellungen → Praxis werden so nie überschrieben
  const orgId = auth.organization.id;
  const values = await withOrg(orgId, async (tx) => {
    const out: { ik?: string; gkvAdmissionDate?: string } = {};
    if (ik && (await tx.update(organizations).set({ ik }).where(and(eq(organizations.id, orgId), isNull(organizations.ik))).returning({ id: organizations.id })).length) out.ik = ik;
    if (admission && (await tx.update(organizations).set({ gkvAdmissionDate: admission }).where(and(eq(organizations.id, orgId), isNull(organizations.gkvAdmissionDate))).returning({ id: organizations.id })).length) out.gkvAdmissionDate = admission;
    return out;
  });
  if (!Object.keys(values).length) return { ok: "Nichts übernommen – die Felder sind bereits ausgefüllt (Einstellungen → Praxis)." };
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.gkv_master_data", meta: { source: "import-suggestion", ik: !!values.ik, admission: !!values.gkvAdmissionDate } });
  revalidatePath("/einstellungen/praxis");
  return { ok: "Übernommen – bitte unter Einstellungen → Praxis → Kassenzulassung prüfen." };
}

/** Bankverbindung und Steuerangaben für Rechnungen (Fußzeile, GiroCode) – nur settings.manage, nie im Support-Modus, protokolliert. */
export async function saveBankTaxAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  if (auth.support) return { error: SUPPORT_PAYEE_MESSAGE };
  const d = z
    .object({ accountHolder: opt, iban: opt, bic: opt, bankName: opt, taxNumber: opt, vatId: opt })
    .safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")));
  if (!d.success) return { error: d.error.issues[0]?.message };
  const v = d.data;
  if (v.iban && !isValidIban(v.iban)) return { error: "Die IBAN ist ungültig (Prüfziffer oder Länge stimmt nicht)." };
  if (v.bic && !isValidBic(v.bic)) return { error: "Die BIC ist ungültig (8 oder 11 Zeichen, z. B. COBADEFFXXX)." };
  const values = { ...v, iban: v.iban ? normalizeIban(v.iban) : null, bic: v.bic ? normalizeBic(v.bic) : null };
  await withOrg(auth.organization.id, (tx) => tx.update(organizations).set(values).where(eq(organizations.id, auth.organization.id)));
  // nur, WAS geändert wurde – keine Kontodaten im Protokoll
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.bank_tax", meta: { iban: !!values.iban, bic: !!values.bic, bankName: !!values.bankName, accountHolder: !!values.accountHolder, taxNumber: !!values.taxNumber, vatId: !!values.vatId } });
  revalidatePath("/einstellungen/praxis");
  return { ok: "Gespeichert." };
}

const httpUrl = z
  .string()
  .trim()
  .max(DOC_LIMITS.url)
  .optional()
  .transform((v) => v || null)
  .refine((v) => !v || /^https?:\/\/[^\s]+\.[^\s]+$/i.test(v), "Bitte einen vollständigen Link mit https:// angeben.");

/** Belege: Website, Berufsbezeichnung (Fußzeile), WhatsApp-Hinweis, Buchungsweg auf Rechnungen. */
export async function saveDocumentsAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const d = z
    .object({
      websiteUrl: httpUrl,
      dueDays: z.preprocess(
        (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
        z.coerce.number({ error: "Bitte ein Zahlungsziel in Tagen angeben (0 = sofort)." }).int("Zahlungsziel: ganze Tage").min(0, "Zahlungsziel: mindestens 0 Tage").max(MAX_DUE_DAYS, `Zahlungsziel: höchstens ${MAX_DUE_DAYS} Tage`),
      ),
      qualification: z.string().trim().max(DOC_LIMITS.qualification, "Berufsbezeichnung: höchstens 200 Zeichen").optional().transform((v) => v || null),
      whatsapp: z.string().optional(),
      therapeuticDefault: z.string().optional(),
      bookingChannel: z.enum(BOOKING_CHANNELS).default("none"),
      doctolibUrl: httpUrl,
      customUrl: httpUrl,
      customLabel: z.string().trim().max(DOC_LIMITS.bookingLabel, "Beschriftung: höchstens 60 Zeichen").optional().transform((v) => v || null),
    })
    .safeParse(Object.fromEntries(form));
  if (!d.success) return { error: d.error.issues[0]?.message };
  const v = d.data;
  if (v.bookingChannel === "doctolib" && !v.doctolibUrl) return { error: "Bitte den Doctolib-Link deiner Praxis angeben." };
  if (v.bookingChannel === "custom" && !v.customUrl) return { error: "Bitte den Buchungslink angeben." };
  // z. B. alte Bezeichnung aus einem zweiten, noch offenen Fenster
  const [o] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, auth.organization.id));
  const conflict = titleConflict(v.qualification, readQualification(o?.settings));
  if (conflict) return { error: conflict };
  const booking =
    v.bookingChannel === "doctolib"
      ? { channel: "doctolib", url: v.doctolibUrl }
      : v.bookingChannel === "custom"
        ? { channel: "custom", url: v.customUrl, ...(v.customLabel ? { label: v.customLabel } : {}) }
        : { channel: v.bookingChannel };
  const documents = { dueDays: v.dueDays, therapeuticDefault: v.therapeuticDefault === "on", qualification: v.qualification, whatsapp: v.whatsapp === "on", booking };
  await withOrg(auth.organization.id, (tx) =>
    tx
      .update(organizations)
      .set({
        settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || jsonb_build_object('documents', ${JSON.stringify(documents)}::jsonb, 'websiteUrl', ${v.websiteUrl}::text)`,
      })
      .where(eq(organizations.id, auth.organization.id)));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: "settings.documents", meta: { dueDays: v.dueDays, therapeuticDefault: documents.therapeuticDefault, bookingChannel: v.bookingChannel, whatsapp: documents.whatsapp, qualification: !!v.qualification, website: !!v.websiteUrl } });
  revalidatePath("/einstellungen/praxis");
  return { ok: "Gespeichert." };
}

/** Mahnwesen: Fristen, Gebühren (nur konkrete Kosten) und Textvorlagen je Stufe – nur settings.manage, protokolliert. */
export async function saveDunningSettingsAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  if (auth.support) return { error: SUPPORT_PAYEE_MESSAGE };
  const stages: Record<string, unknown> = {};
  for (const s of DUNNING_STAGES) {
    const feeRaw = String(form.get(`${s}.fee`) ?? "").trim();
    const fee = feeRaw === "" ? 0 : parseMoney(feeRaw);
    if (fee === null) return { error: "Gebühr: bitte einen Betrag wie 2,50 angeben." };
    stages[s] = { days: form.get(`${s}.days`), feeCents: fee, text: String(form.get(`${s}.text`) ?? "") };
  }
  const d = dunningSettingsInput.safeParse({ payDays: form.get("payDays"), stages });
  if (!d.success) return { error: d.error.issues[0]?.message ?? "Eingaben prüfen." };
  await saveDunningSettings(auth, d.data);
  revalidatePath("/einstellungen/praxis");
  revalidatePath("/rechnungen/mahnungen");
  return { ok: "Gespeichert." };
}

/** Logo hochladen (kompakt oder vollständig) – PNG/JPEG bis 1 MB, verschlüsselt gespeichert. */
export async function uploadLogoAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const kind = z.enum(LOGO_KINDS).safeParse(form.get("kind"));
  const file = form.get("file");
  if (!kind.success) return { error: "Ungültige Anfrage." };
  if (!(file instanceof File) || !file.size) return { error: "Bitte eine Bilddatei auswählen." };
  if (file.size > 1024 * 1024) return { error: "Das Logo ist zu groß (höchstens 1 MB)." };
  try {
    await uploadLogo(auth, kind.data, Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    if (e instanceof LogoError) return { error: e.message };
    throw e;
  }
  revalidatePath("/einstellungen/praxis");
  return { ok: "Logo gespeichert." };
}

export async function removeLogoAction(form: FormData) {
  const auth = await requireAuth("settings.manage");
  const kind = z.enum(LOGO_KINDS).safeParse(form.get("kind"));
  if (!kind.success) return;
  await removeLogo(auth, kind.data);
  revalidatePath("/einstellungen/praxis");
}

// ───────────────────────── Direktabrechnung § 302 (Erprobung, docs/GKV-302.md) ─────────────────────────

export async function saveGkv302TarifAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  try {
    await saveTarifkennzeichen(auth, String(form.get("tarifkennzeichen") ?? "").slice(0, 20));
  } catch (e) {
    if (e instanceof Gkv302Fehler) return { error: e.message };
    throw e;
  }
  revalidatePath("/einstellungen/praxis");
  return { ok: "Gespeichert." };
}

export async function uploadKotrAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Bitte eine Kostenträgerdatei auswählen." };
  // Größe vor dem Einlesen prüfen (Server-Action-Grenze 25 MB, KOTR höchstens 8 MB)
  if (file.size > KOTR_MAX_BYTES) return { error: `Die Datei ist zu groß (höchstens ${KOTR_MAX_BYTES / 1024 / 1024} MB).` };
  try {
    const e = await kotrHochladen(auth, file.name.slice(0, 100), Buffer.from(await file.arrayBuffer()));
    revalidatePath("/einstellungen/praxis");
    return { ok: `Kostenträgerdatei ${e.dateiname} (Kassenart ${e.kassenart}, gültig ab ${e.gueltigAb}, ${e.institutionen} Einträge) gespeichert.` };
  } catch (e) {
    if (e instanceof Gkv302Fehler) return { error: e.message };
    throw e;
  }
}

export async function removeKotrAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const auth = await requireAuth("settings.manage");
  const kassenart = z.string().regex(/^[A-Z]{2}$/).safeParse(form.get("kassenart"));
  if (!kassenart.success) return { error: "Ungültige Anfrage (Kassenart)." };
  try {
    if (!(await kotrEntfernen(auth, kassenart.data))) return { error: "Diese Kostenträgerdatei ist nicht (mehr) hinterlegt." };
  } catch (e) {
    if (e instanceof Gkv302Fehler) return { error: e.message };
    throw e;
  }
  revalidatePath("/einstellungen/praxis");
  return { ok: "Kostenträgerdatei entfernt." };
}
