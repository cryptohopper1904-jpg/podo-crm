/**
 * PodoHero – Datenbankschema (Drizzle ORM, PostgreSQL 16)
 *
 * Grundregeln:
 * - Jede fachliche Tabelle trägt `organization_id` (Mandant = Praxis). Zusätzlich zur
 *   App-seitigen Filterung schützt Row-Level-Security (siehe drizzle/0001_security.sql).
 * - Geldbeträge in Cent (integer), nie als Float.
 * - Medizinische Dokumentation (treatment_records, record_addenda) ist append-only
 *   (§ 630f BGB): DB-Trigger verhindern UPDATE/DELETE; Korrekturen nur als Nachtrag.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  doublePrecision,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const orgId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

// ───────────────────────── Enums ─────────────────────────
export const roleEnum = pgEnum("role", ["owner", "therapist", "reception", "trainee", "accountant"]);
export const channelEnum = pgEnum("channel", ["email", "whatsapp", "sms", "phone", "letter", "none", "kim"]);
export const insuranceTypeEnum = pgEnum("insurance_type", ["gkv", "pkv", "self", "beihilfe"]);
export const appointmentStatusEnum = pgEnum("appointment_status", [
  "planned",
  "confirmed",
  "done",
  "cancelled",
  "no_show",
]);
export const appointmentSourceEnum = pgEnum("appointment_source", [
  "manual",
  "doctolib",
  "online",
  "phone",
  "whatsapp",
  "email",
  "voice_agent",
  /** Patientenportal (Buchung/Verschieben per persönlichem Link, Nachrücker von der Warteliste) */
  "portal",
  /** Kalender-Abo (iCal-Import) aus einem externen Kalender, der nicht Doctolib ist */
  "extern",
  /** Übernahme-Assistent: Termine aus einer anderen Praxissoftware (external_id = „<quelle>:<id>“, z. B. „tinana:…“) */
  "import",
]);
/**
 * deposit = Quittung über eine Anzahlung (z. B. bar beim Termin), die später auf die Sammelrechnung der Person
 * angerechnet wird (invoices.collective_invoice_id). Kein eigener Umsatz neben der Sammelrechnung.
 * copayment = Zuzahlungsquittung zu einer GKV-Verordnung (§ 32 Abs. 2 / § 61 SGB V, invoices.prescription_id) –
 * sofort ausgestellt und bezahlt, Zahlung über denselben Kassen-/TSE-Weg wie jede Quittung (Migration 0064).
 */
export const invoiceKindEnum = pgEnum("invoice_kind", ["invoice", "receipt", "collective", "credit_note", "no_show_fee", "deposit", "copayment", "voucher_sale"]);
export const invoiceStatusEnum = pgEnum("invoice_status", [
  "draft",
  "issued",
  "partially_paid",
  "paid",
  "cancelled",
]);
export const paymentMethodEnum = pgEnum("payment_method", [
  "cash",
  "card",
  "transfer",
  "voucher",
  "payment_link",
]);
export const mediaKindEnum = pgEnum("media_kind", ["photo", "audio", "document"]);
export const mediaPurposeEnum = pgEnum("media_purpose", [
  "brace_before",
  "brace_progress",
  "brace_complication",
  "brace_after",
  "finding",
  "wound",
  "document",
  "prescription",
  "voice_report",
  "marketing",
]);
export const footSideEnum = pgEnum("foot_side", ["left", "right"]);
export const consentTypeEnum = pgEnum("consent_type", [
  "privacy_notice",
  "photo_documentation",
  "photo_marketing",
  "whatsapp",
  "email_reminders",
  "sms_reminders",
  "marketing",
  "review_request",
  "ai_processing",
  "call_recording",
  "no_show_terms",
  "recall_notices",
]);
export const billingContactKindEnum = pgEnum("billing_contact_kind", [
  "guardian",
  "relative",
  "care_home",
  "other",
]);
export const integrationProviderEnum = pgEnum("integration_provider", [
  "lexoffice",
  "sumup",
  "doctolib",
  "google_business",
  "email_imap",
  "whatsapp",
  "sms",
  "voice_agent",
  "transcription",
  "llm",
  "calendar_ics",
  "stripe",
  "gkv_billing",
  "kim",
]);
export const integrationStatusEnum = pgEnum("integration_status", [
  "disconnected",
  "mock",
  "connected",
  "error",
]);
export const messageDirectionEnum = pgEnum("message_direction", ["inbound", "outbound"]);
export const messageStatusEnum = pgEnum("message_status", ["new", "suggested", "answered", "archived"]);

// ───────────────────────── Mandanten & Benutzer ─────────────────────────
export const organizations = pgTable("organizations", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  legalName: text("legal_name"),
  street: text("street"),
  zip: text("zip"),
  city: text("city"),
  phone: text("phone"),
  email: text("email"),
  taxNumber: text("tax_number"),
  vatId: text("vat_id"),
  iban: text("iban"),
  /** BIC (optional, für den GiroCode auf Rechnungen) */
  bic: text("bic"),
  bankName: text("bank_name"),
  /** Kontoinhaber:in (Empfängername im GiroCode); leer = rechtlicher Name bzw. Praxisname */
  accountHolder: text("account_holder"),
  /** § 19 UStG – Kleinunternehmerregelung */
  smallBusiness: boolean("small_business").notNull().default(false),
  /** Bundesland für Feiertage, z. B. "BB" */
  state: text("state").notNull().default("BB"),
  // ── Kassenzulassung (GKV, docs/GKV.md) ──
  /** Institutionskennzeichen der Praxis (9 Ziffern, Prüfziffer: src/lib/rules/gkv-ids.ts) – Vertrag § 125 Podologie § 17 */
  ik: text("ik"),
  /** Leistungserbringergruppenschlüssel (7100501 Podologie …), Anlage 2 Vergütung § 1 Abs. 1 */
  legsCode: text("legs_code"),
  /** Datum der Kassenzulassung (§ 124 SGB V) */
  gkvAdmissionDate: date("gkv_admission_date"),
  /** Zulassungs-/Vertragsstand (Freitext, z. B. „Vertrag § 125 Podologie i. d. F. 16.06.2025“) */
  gkvContractNote: text("gkv_contract_note"),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  // ── SaaS-Abo (Phase 3) ──
  /** trial | starter | praxis | plus | internal */
  plan: text("plan").notNull().default("trial"),
  /** trialing | active | past_due | canceled | paused | none */
  subscriptionStatus: text("subscription_status").notNull().default("trialing"),
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  seats: integer("seats").notNull().default(1),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  /**
   * Beginn des Zahlungsverzugs (erstes „past_due“ laut Stripe-Webhook, src/server/billing.ts). Die 14 Tage Kulanz
   * rechnen ab hier – nicht ab current_period_end: Stripe setzt das Periodenende bei der Verlängerung schon vor dem
   * Zahlungsversuch auf die neue Periode (src/lib/plans.ts accessMode, Migration 0073). Leer, solange kein Verzug besteht.
   */
  pastDueSince: timestamp("past_due_since", { withTimezone: true }),
  /** Onboarding-Fortschritt, z. B. { practice: true, services: true, team: false, import: false, integrations: false } */
  onboarding: jsonb("onboarding").$type<Record<string, boolean>>().notNull().default({}),
  /** Löschung beantragt (Kündigung): nach Frist + Aufbewahrungsprüfung endgültig */
  deletionRequestedAt: timestamp("deletion_requested_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  // Ein Stripe-Kunde gehört genau einer Praxis (Webhook-Zuordnung über die Kunden-ID, Migration 0053)
  uniqueIndex("organizations_stripe_customer_id").on(t.stripeCustomerId).where(sql`${t.stripeCustomerId} is not null`),
]);

/**
 * Praxis-Logos (Einstellungen → Praxisdaten): „compact“ = Zeichen (dezent auf Bögen/Quittungen),
 * „full“ = vollständiges Logo (Rechnungskopf, E-Mails). Datei verschlüsselt in der Ablage (src/lib/storage.ts),
 * nur PNG/JPEG (pdf-lib), je Praxis und Art höchstens eine Zeile.
 */
export const organizationLogos = pgTable(
  "organization_logos",
  {
    id: id(),
    organizationId: orgId(),
    /** compact | full */
    kind: text("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("organization_logos_org_kind").on(t.organizationId, t.kind)],
);

/**
 * Support-Freigaben (Break-Glass): Plattform-Betreiber sehen Praxisdaten NUR mit zeitlich begrenzter,
 * von der Praxis erteilter Freigabe. Jede Nutzung wird im Audit-Log der Praxis protokolliert.
 */
export const supportGrants = pgTable("support_grants", {
  id: id(),
  organizationId: orgId(),
  grantedBy: uuid("granted_by")
    .notNull()
    .references(() => users.id),
  /** Plattform-Admin, der zugreifen darf (null = jeder Plattform-Admin) */
  granteeUserId: uuid("grantee_user_id").references(() => users.id),
  reason: text("reason").notNull(),
  /** read | write */
  scope: text("scope").notNull().default("read"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** Abo-Ereignisse von Stripe (Idempotenz + Nachvollziehbarkeit), plattformweit */
export const billingEvents = pgTable(
  "billing_events",
  {
    id: id(),
    provider: text("provider").notNull().default("stripe"),
    externalId: text("external_id").notNull(),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    error: text("error"),
  },
  (t) => [uniqueIndex("billing_events_idem").on(t.provider, t.externalId)],
);

export const locations = pgTable("locations", {
  id: id(),
  organizationId: orgId(),
  name: text("name").notNull(),
  street: text("street"),
  zip: text("zip"),
  city: text("city"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("locations_org_id").on(t.organizationId, t.id)]);

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  /**
   * Konto hat noch das Startpasswort, das die einladende Praxis gesetzt hat und kennt (Migration 0074): kein Praxiszugriff
   * und keine Einladung annehmbar, bis die Person ein eigenes Passwort festgelegt hat (/login/passwort-festlegen).
   */
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  /**
   * E-Mail-Adresse nachweislich bestätigt (Migration 0075) – null = nicht bestätigt: Einladungen anderer Praxen lassen
   * sich nicht annehmen (src/server/invites.ts, src/server/email-verification.ts).
   */
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  totpSecretEnc: text("totp_secret_enc"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  /** zuletzt akzeptierter TOTP-Zeitschritt – verhindert Wiederverwendung (Replay) */
  totpLastStep: integer("totp_last_step"),
  /** Betreiber der SaaS – hat KEINEN Datenzugriff ohne Freigabe (Break-Glass) */
  isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
  /** Hauptadmin der Plattform: darf als Einziger Plattform-Admins ernennen/entfernen; immer auch isPlatformAdmin (CHECK, Migration 0084) */
  isPlatformOwner: boolean("is_platform_owner").notNull().default(false),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  /** Fehlversuche der Passwortabfrage in den Einstellungen und Ende des Zeitfensters (src/lib/auth/password-check.ts) */
  passwordCheckFailures: integer("password_check_failures").notNull().default(0),
  passwordCheckUntil: timestamp("password_check_until", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  /** Entsperr-PIN für den Übergabe-Modus (Hash wie Passwörter), null = Entsperren nur mit Passwort */
  unlockPinHash: text("unlock_pin_hash"),
  /**
   * Zufallskomponente des Kalender-Abo-Links (ausgehender iCal-Feed, src/lib/calendar-token.ts): fließt in den HMAC
   * des Links ein. null = kein Feed; neu erzeugen macht den alten Link ungültig (Migration 0074).
   */
  calendarFeedNonce: text("calendar_feed_nonce"),
  /** persönliche Einstellungen, z. B. zuletzt gesehene Neuigkeit (src/lib/changelog.ts) */
  prefs: jsonb("prefs").$type<UserPrefs>().notNull().default({}),
  createdAt: createdAt(),
});

export type UserPrefs = {
  /** Neuigkeiten: zuletzt angezeigter Eintrag (seenId) bzw. „bis zur nächsten Neuerung nicht mehr anzeigen“ (mutedId) */
  changelog?: { seenId?: string; mutedId?: string };
  /** Kalender: gewählte Ansicht („simple“ = einfache Liste, Standard; „full“ = Tag/Woche/Monat mit Zeitachse) */
  calendar?: {
    mode?: "simple" | "full";
    /** Anzeige-Optionen (nur Abweichungen vom Standard; Prüfung/Auflösung in src/lib/calendar-options.ts) */
    options?: {
      holidays?: boolean;
      schoolHolidays?: boolean;
      absences?: boolean;
      blocks?: boolean;
      cancelledSimple?: boolean;
      cancelledFull?: boolean;
      weekend?: "auto" | "alle" | "keine";
      workHours?: boolean;
      weekNumbers?: boolean;
      startHour?: number;
      endHour?: number;
      /** Hausbesuche anzeigen (fehlt = ja) */
      homeVisits?: boolean;
      /** ausgeblendete Behandler:innen (User-IDs; nur Anzeige) */
      hiddenTherapists?: string[];
    };
    /** Raster der Zeitachse in Minuten (60/30/15/10/5; fehlt = 15) – Einstellungen → Kalender */
    slotMin?: 60 | 30 | 15 | 10 | 5;
  };
  /** Ansicht für Navigation und Startseite (fehlt = „komplex“, src/lib/view-level.ts) */
  view?: "einfach" | "kompakt" | "komplex";
  /** Darstellung der Kataloge (Einstellungen → Leistungen, Produkte): Kacheln, Liste oder Kompakt (src/lib/catalog.ts) */
  catalog?: { services?: "kacheln" | "liste" | "kompakt"; products?: "kacheln" | "liste" | "kompakt" };
};

export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    organizationId: orgId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
    active: boolean("active").notNull().default(true),
    /**
     * Einladung noch nicht bestätigt (Migration 0074): dann immer `active = false` (CHECK). Bestehende Konten bestätigen
     * nach der Anmeldung (/login/einladungen); für die Einladung neu angelegte Konten (`inviteAuto`), sobald die
     * Person nach der ersten Anmeldung ein eigenes Passwort festgelegt hat (`users.mustChangePassword`).
     */
    invitePending: boolean("invite_pending").notNull().default(false),
    inviteAuto: boolean("invite_auto").notNull().default(false),
    color: text("color"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("memberships_org_user").on(t.organizationId, t.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    /** sha256 des Session-Tokens – das Token selbst steht nur im Cookie */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
    /** false bis 2FA bestätigt ist */
    verified: boolean("verified").notNull().default(true),
    totpFailures: integer("totp_failures").notNull().default(0),
    /** Neuigkeiten-Popup in dieser Sitzung bereits gezeigt (einmal je Anmeldung) */
    changelogShownAt: timestamp("changelog_shown_at", { withTimezone: true }),
    /** Übergabe-Modus: Gerät an Patient:in übergeben – Sitzung gesperrt bis PIN/Passwort (src/lib/auth/handover.ts) */
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    /** Rücksprung nach dem Entsperren (nur interne Pfade) */
    lockReturn: text("lock_return"),
    unlockFailures: integer("unlock_failures").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    userAgent: text("user_agent"),
    ip: text("ip"),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user").on(t.userId)],
);

/**
 * „Passwort vergessen“: nur der sha256 des Tokens steht hier (Token selbst nur im Link der E-Mail),
 * 30 Minuten gültig, einmalig. Keine RLS (plattformweit wie sessions), nur die App-Rolle hat Rechte.
 */
export const passwordResets = pgTable(
  "password_resets",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdIp: text("created_ip"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("password_resets_token").on(t.tokenHash), index("password_resets_user").on(t.userId)],
);

/** E-Mail-Adresse bestätigen: Einmal-Links wie password_resets (nur sha256, 30 Minuten, keine RLS). */
export const emailVerifications = pgTable(
  "email_verifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdIp: text("created_ip"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("email_verifications_token").on(t.tokenHash), index("email_verifications_user").on(t.userId)],
);

// ───────────────────────── Patienten ─────────────────────────
/** Befreiungsbescheinigung (Zuzahlung) – Gültig-von/-bis, Kasse; Typ wie CopaymentExemption in src/lib/rules/prescription.ts */
export type CopaymentExemptionRow = { id: string; validFrom: string; validTo: string; insurerName?: string | null; insurerIk?: string | null; note?: string | null; createdAt?: string };

export type RiskFlags = {
  diabetes?: boolean;
  diabetesType?: string;
  anticoagulation?: boolean;
  pavk?: boolean;
  neuropathy?: boolean;
  allergies?: string;
  mrsa?: boolean;
  other?: string;
};

export const billingContacts = pgTable("billing_contacts", {
  id: id(),
  organizationId: orgId(),
  kind: billingContactKindEnum("kind").notNull(),
  name: text("name").notNull(),
  street: text("street"),
  zip: text("zip"),
  city: text("city"),
  email: text("email"),
  phone: text("phone"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("billing_contacts_org_id").on(t.organizationId, t.id)]);

export const patients = pgTable(
  "patients",
  {
    id: id(),
    organizationId: orgId(),
    number: integer("number").notNull(),
    salutation: text("salutation"),
    title: text("title"),
    lastName: text("last_name").notNull(),
    firstName: text("first_name"),
    birthDate: date("birth_date"),
    street: text("street"),
    zip: text("zip"),
    city: text("city"),
    phoneMobile: text("phone_mobile"),
    phoneLandline: text("phone_landline"),
    email: text("email"),
    preferredChannel: channelEnum("preferred_channel").notNull().default("none"),
    insuranceType: insuranceTypeEnum("insurance_type").notNull().default("self"),
    insurerName: text("insurer_name"),
    insuranceNumber: text("insurance_number"),
    /** IK der Krankenkasse (Kostenträgerkennung, 9 Ziffern) – früher extra.payerIk (Migration 0061) */
    insurerIk: text("insurer_ik"),
    /** Versichertenstatus/Versichertenart: 1 Mitglied, 3 Familienversichert, 5 Rentner (src/lib/rules/gkv-ids.ts) */
    insuredStatus: text("insured_status"),
    /** Befreiungsbescheinigungen der Krankenkasse (Zuzahlung), je Kalenderjahr – src/lib/rules/prescription.ts */
    copaymentExemptions: jsonb("copayment_exemptions").$type<CopaymentExemptionRow[]>().notNull().default([]),
    gpName: text("gp_name"),
    notes: text("notes"),
    riskFlags: jsonb("risk_flags").$type<RiskFlags>().notNull().default({}),
    /** Wunsch-Intervall in Wochen (für „überfällig“-Status und Rückholung) */
    visitIntervalWeeks: integer("visit_interval_weeks"),
    homeVisit: boolean("home_visit").notNull().default(false),
    /** Dauerpatient:in (GKV): nach Ende einer Verordnung Hinweis „Folgeverordnung anfordern“ (Migration 0065) */
    followUpExpected: boolean("follow_up_expected").notNull().default(false),
    careHomeId: uuid("care_home_id").references(() => billingContacts.id),
    billingContactId: uuid("billing_contact_id").references(() => billingContacts.id),
    householdKey: text("household_key"),
    /** Tour/Route für Hausbesuche */
    route: text("route"),
    /** Zusatzangaben aus Importen (Doctolib: maiden_name, occupation, referrer, gp_city, crucial_info, no_reminders) */
    extra: jsonb("extra").$type<Record<string, unknown>>().notNull().default({}),
    /** z. B. { doctolib: "123", legacyExcel: 17 } */
    externalIds: jsonb("external_ids").$type<Record<string, string | number | undefined>>().notNull().default({}),
    source: text("source"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Kontaktdaten/Marketing gelöscht (Art. 17 DSGVO), Akte bleibt bis Fristende (§ 630f BGB, § 147 AO) – Gesamt-Review H3 */
    contactErasedAt: timestamp("contact_erased_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("patients_org_id").on(t.organizationId, t.id),
    uniqueIndex("patients_org_number").on(t.organizationId, t.number),
    index("patients_org_name").on(t.organizationId, t.lastName, t.firstName),
  ],
);

export const consents = pgTable("consents", {
  id: id(),
  organizationId: orgId(),
  patientId: uuid("patient_id")
    .notNull()
    .references(() => patients.id, { onDelete: "cascade" }),
  type: consentTypeEnum("type").notNull(),
  granted: boolean("granted").notNull(),
  version: text("version").notNull().default("1"),
  via: text("via"),
  recordedBy: uuid("recorded_by").references(() => users.id),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
});

export const anamneses = pgTable("anamneses", {
  id: id(),
  organizationId: orgId(),
  patientId: uuid("patient_id")
    .notNull()
    .references(() => patients.id, { onDelete: "cascade" }),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  authorId: uuid("author_id").references(() => users.id),
  createdAt: createdAt(),
});

// ───────────────────────── Leistungen & Termine ─────────────────────────
/**
 * Kategorien der Leistungen je Praxis (anlegen, umbenennen, sortieren, löschen in Einstellungen → Leistungen).
 * `kind` ist die fachliche Art (treatment | brace | cosmetic | travel | product, siehe src/lib/catalog.ts) – an ihr
 * hängen Buchbarkeit, Website, Wegegeld usw.; sie wird beim Anlegen gewählt und in services.category gespiegelt.
 */
export const serviceCategories = pgTable(
  "service_categories",
  {
    id: id(),
    organizationId: orgId(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("treatment"),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("service_categories_org_name").on(t.organizationId, t.name), index("service_categories_org").on(t.organizationId, t.sort)],
);

export const services = pgTable(
  "services",
  {
    id: id(),
    organizationId: orgId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    priceCents: integer("price_cents").notNull(),
    /** 0 = steuerfreie Heilbehandlung § 4 Nr. 14 UStG (nur mit therapeutischem Ziel!), 19 = kosmetisch/Verkauf */
    vatRate: integer("vat_rate").notNull().default(0),
    durationMin: integer("duration_min").notNull().default(30),
    /** fachliche Art (= kind der Kategorie, s. serviceCategories) – Logik (Buchbarkeit, Wegegeld …) hängt daran */
    category: text("category").notNull().default("treatment"),
    /** Kategorie der Praxis (Anzeige/Gruppierung); neu angelegte Leistungen ohne Angabe bekommt ein DB-Trigger zugeordnet */
    categoryId: uuid("category_id").references(() => serviceCategories.id),
    gkvPosition: text("gkv_position"),
    requiresTherapeuticPurpose: boolean("requires_therapeutic_purpose").notNull().default(true),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("services_org_code").on(t.organizationId, t.code), index("services_category_id").on(t.categoryId), uniqueIndex("services_org_id").on(t.organizationId, t.id)],
);

export const appointments = pgTable(
  "appointments",
  {
    id: id(),
    organizationId: orgId(),
    locationId: uuid("location_id").references(() => locations.id),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    therapistId: uuid("therapist_id").references(() => users.id),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: appointmentStatusEnum("status").notNull().default("planned"),
    source: appointmentSourceEnum("source").notNull().default("manual"),
    externalId: text("external_id"),
    title: text("title"),
    notes: text("notes"),
    homeVisit: boolean("home_visit").notNull().default(false),
    /** geplante Behandlung auf diese Verordnung (gleiche Praxis: Trigger appointments_fk_same_org, Migration 0062) */
    prescriptionId: uuid("prescription_id").references(() => prescriptions.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("appointments_org_id").on(t.organizationId, t.id),
    index("appointments_org_time").on(t.organizationId, t.startsAt),
    /** erster Termin je Person (Auswertung: neue vs. wiederkehrende Patient:innen) */
    index("appointments_org_patient").on(t.organizationId, t.patientId, t.startsAt),
    uniqueIndex("appointments_external").on(t.organizationId, t.source, t.externalId),
    /** Termine je Verordnung (Planung, ON DELETE SET NULL) – Migration 0062 */
    index("appointments_prescription_id").on(t.prescriptionId).where(sql`${t.prescriptionId} is not null`),
  ],
);

export const appointmentServices = pgTable("appointment_services", {
  id: id(),
  organizationId: orgId(),
  appointmentId: uuid("appointment_id")
    .notNull()
    .references(() => appointments.id, { onDelete: "cascade" }),
  serviceId: uuid("service_id")
    .notNull()
    .references(() => services.id),
  quantity: numeric("quantity", { precision: 6, scale: 2 }).notNull().default("1"),
}, (t) => [index("appointment_services_appointment").on(t.organizationId, t.appointmentId)]);

export const waitlist = pgTable("waitlist", {
  id: id(),
  organizationId: orgId(),
  patientId: uuid("patient_id")
    .notNull()
    .references(() => patients.id, { onDelete: "cascade" }),
  /** Altbestand: Freitext-Wunsch (wird heuristisch gelesen). Neue Einträge nutzen die strukturierten Spalten. */
  wishes: text("wishes"),
  /** gewünschte Leistungen (leer = egal) */
  serviceIds: uuid("service_ids").array().notNull().default(sql`'{}'::uuid[]`),
  /** ISO-Wochentage 1 = Mo … 7 = So (leer = egal) */
  weekdays: smallint("weekdays").array().notNull().default(sql`'{}'::smallint[]`),
  /** morning | afternoon | evening (leer = egal) */
  dayparts: text("dayparts").array().notNull().default(sql`'{}'::text[]`),
  note: text("note"),
  /** Person hat beim Eintragen um eine Nachricht bei freiem Termin gebeten; null = Altbestand, nicht festgehalten (0076) */
  notifyWanted: boolean("notify_wanted"),
  createdAt: createdAt(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
});

// ───────────────────────── Verordnungen (GKV, B-light) ─────────────────────────
export const prescriptions = pgTable("prescriptions", {
  id: id(),
  organizationId: orgId(),
  patientId: uuid("patient_id")
    .notNull()
    .references(() => patients.id, { onDelete: "cascade" }),
  issuedAt: date("issued_at").notNull(),
  doctorName: text("doctor_name"),
  doctorLanr: text("doctor_lanr"),
  /** Diagnosegruppe nach HeilM-RL, z. B. DF, NF, QF, UI1, UI2 */
  diagnosisGroup: text("diagnosis_group").notNull(),
  icd10: text("icd10"),
  /** zweiter ICD-10-Schlüssel (Muster 13: bis zu zwei) */
  icd10Second: text("icd10_second"),
  /** Diagnose im Klartext (ergänzt/ersetzt den ICD-Klartext, Anlage 3 Buchst. k) */
  diagnosisText: text("diagnosis_text"),
  /** Leitsymptomatik: a | b | c | x (patientenindividuell, Freitext in leitsymptomatik_text) */
  leitsymptomatik: text("leitsymptomatik"),
  leitsymptomatikText: text("leitsymptomatik_text"),
  /** Personalienfeld der VO: Kostenträgerkennung, Versicherten-Nr., Status (Anlage 3 Buchst. a) */
  insurerIk: text("insurer_ik"),
  insuranceNumber: text("insurance_number"),
  insuredStatus: text("insured_status"),
  /** Unfallfolgen / BVG (Anlage 3 Buchst. a2) */
  accident: boolean("accident").notNull().default(false),
  bvg: boolean("bvg").notNull().default(false),
  /** Arztstempel + Unterschrift vorhanden (Anlage 3 Buchst. n); null = nicht erfasst (Altbestand, Import) */
  doctorSigned: boolean("doctor_signed"),
  /** warum „Frist überschritten“ (status expired): start_missed | interrupted | manual */
  expiredReason: text("expired_reason"),
  /** Wiederaufnahme aus „Frist überschritten“ (Tag + Pflichtbegründung, s. canTransition) – Fristen ab diesem Tag */
  reopenedAt: date("reopened_at"),
  reopenNote: text("reopen_note"),
  /** Heilmittelkosten laut Preis-Snapshot (bei Abrechnungsreife) */
  remedyCostCents: integer("remedy_cost_cents"),
  /** Preis-Snapshot je Verordnung bei Abrechnungsreife (Positionen, Preise, Tabellenstand, Zuzahlung je Tag) */
  priceSnapshot: jsonb("price_snapshot").$type<Record<string, unknown>>(),
  remedy: text("remedy"),
  units: integer("units").notNull(),
  frequencyPerWeek: text("frequency_per_week"),
  homeVisit: boolean("home_visit").notNull().default(false),
  urgent: boolean("urgent").notNull().default(false),
  copaymentExempt: boolean("copayment_exempt").notNull().default(false),
  /** spätester Behandlungsbeginn (Regelwerk, versioniert in src/lib/rules) */
  startBy: date("start_by"),
  /** open | active | completed | billing_ready | billed | expired | cancelled */
  status: text("status").notNull().default("open"),
  doctorBsnr: text("doctor_bsnr"),
  /** Behandlungseinheiten je Position (Anlage 2), z. B. [{ position: "78020", label: "Podologische Behandlung (groß)", units: 6 }] */
  positions: jsonb("positions").$type<{ position?: string; label: string; units: number }[]>().notNull().default([]),
  therapyReportRequested: boolean("therapy_report_requested").notNull().default(false),
  /** Zuzahlung der Verordnung in Cent (10 % + Pauschale je Verordnung: 10 €, ab erstem Behandlungstag 01.01.2027 15 €) */
  copaymentCents: integer("copayment_cents"),
  copaymentPaidAt: timestamp("copayment_paid_at", { withTimezone: true }),
  /** erhaltener Betrag und Zahlungsart (cash | card | transfer | other) – Vorbereitung Zuzahlungsquittung (Paket B) */
  copaymentPaidCents: integer("copayment_paid_cents"),
  copaymentPaidMethod: text("copayment_paid_method"),
  interruptionNote: text("interruption_note"),
  scanMediaId: uuid("scan_media_id"),
  /** Herkunft: paper (Muster 13), ocr (Foto + KI-Auslesung, bestätigt), everordnung (TI/FHIR) */
  source: text("source").notNull().default("paper"),
  /** eVerordnung: Task-/Verordnungs-ID bzw. Token aus der TI (eindeutig je Praxis) */
  externalRef: text("external_ref"),
  /** Rohdaten der Auslesung (OCR-Vorschlag bzw. FHIR-Bundle-Zusammenfassung) – nur zur Nachvollziehbarkeit */
  importData: jsonb("import_data"),
  rulesVersion: text("rules_version"),
  billedAt: timestamp("billed_at", { withTimezone: true }),
  billingBatchId: uuid("billing_batch_id"),
  /**
   * Kennzeichen Verordnungsart (Anlage 3 zu § 302 V21, 8.1.12): „03“ orientierende Behandlungsmenge, „04“ besonderer
   * Verordnungsbedarf/langfristiger Heilmittelbedarf. Nur von Nutzer:innen bestätigt (nie geraten); NULL = nicht
   * bestätigt (Bestand) → keine Abrechnungsreife, kein § 302-Export. „05“ (Blankoverordnung) gibt es für Podologie nicht.
   */
  prescriptionKind: text("prescription_kind"),
  prescriptionKindConfirmedAt: timestamp("prescription_kind_confirmed_at", { withTimezone: true }),
  prescriptionKindConfirmedBy: uuid("prescription_kind_confirmed_by").references(() => users.id),
  /** Kennzeichen Verordnungsbesonderheiten (Anlage 3 V21, 8.1.11), z. B. „4“ Entlassmanagement; NULL = keine */
  prescriptionSpecial: text("prescription_special"),
  /** Genehmigung eines langfristigen Heilmittelbedarfs (SKZ, Art der Genehmigung B2, Anlage 3 V21 8.1.17) */
  approvalRef: text("approval_ref"),
  approvalDate: date("approval_date"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("prescriptions_org_id").on(t.organizationId, t.id),
  // Summenprüfung des Abrechnungslaufs beim Commit und Export eines Laufs (Migration 0067)
  index("prescriptions_billing_batch_id").on(t.billingBatchId).where(sql`${t.billingBatchId} is not null`),
]);

/**
 * Therapiebericht je Verordnung (Position 78530, auf Anforderung der Ärztin/des Arztes; GKV Paket B Teil 2). Zählt mit
 * dem Berichtsdatum als erbrachte Einheit 78530 im Preis-Snapshot. Änderbar bis „abrechnungsreif“, nie löschbar (außer
 * mit der Person, podo_delete_patient); Trigger in Migration 0065.
 */
export const therapyReports = pgTable(
  "therapy_reports",
  {
    id: id(),
    organizationId: orgId(),
    prescriptionId: uuid("prescription_id")
      .notNull()
      .references(() => prescriptions.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    reportDate: date("report_date").notNull(),
    findings: text("findings"),
    course: text("course"),
    result: text("result"),
    recommendation: text("recommendation"),
    notes: text("notes"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("therapy_reports_prescription").on(t.prescriptionId), index("therapy_reports_org_patient").on(t.organizationId, t.patientId)],
);

/** Vermerk „Folgeverordnung angefordert am“ (GKV Paket B Teil 2) – append-only, Migration 0065 */
export const followUpRequests = pgTable(
  "follow_up_requests",
  {
    id: id(),
    organizationId: orgId(),
    prescriptionId: uuid("prescription_id")
      .notNull()
      .references(() => prescriptions.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    requestedOn: date("requested_on").notNull(),
    note: text("note"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("follow_up_requests_org_prescription").on(t.organizationId, t.prescriptionId)],
);

/** Abrechnungslauf für GKV-Verordnungen (Übergabe an ein Abrechnungszentrum, § 302 SGB V) */
export const billingBatches = pgTable("billing_batches", {
  id: id(),
  organizationId: orgId(),
  createdAt: createdAt(),
  createdBy: uuid("created_by").references(() => users.id),
  /** z. B. opta-data, azh, rzh, manual */
  partner: text("partner").notNull().default("manual"),
  status: text("status").notNull().default("draft"),
  prescriptionCount: integer("prescription_count").notNull().default(0),
  /** Summe der Zuzahlungen (Bestand; = copayment_total_cents) */
  totalCents: integer("total_cents").notNull().default(0),
  /** Summe der Heilmittelkosten (Preis-Snapshots) */
  remedyTotalCents: integer("remedy_total_cents"),
  copaymentTotalCents: integer("copayment_total_cents"),
  exportedAt: timestamp("exported_at", { withTimezone: true }),
  note: text("note"),
}, (t) => [uniqueIndex("billing_batches_org_id").on(t.organizationId, t.id)]);

/**
 * Archiv des Übergabepakets eines Abrechnungslaufs (GKV Paket E, Migration 0068): beim ersten Export erzeugt, verschlüsselt
 * in der Dateiablage (storeEncrypted) mit SHA-256 des Klartexts. Ein erneuter Download liefert genau diese Datei
 * („Nachdruck“). Append-only (Trigger, App-Rolle ohne UPDATE/DELETE), je Lauf und Art höchstens ein Eintrag.
 */
export const billingBatchExports = pgTable(
  "billing_batch_exports",
  {
    id: id(),
    organizationId: orgId(),
    billingBatchId: uuid("billing_batch_id")
      .notNull()
      .references(() => billingBatches.id),
    /** handover_zip = neutrales Übergabepaket (ZIP) */
    kind: text("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    sha256: text("sha256").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    filename: text("filename").notNull(),
    /** Format-Version des Pakets (z. B. podohero-abrechnung/1) */
    schemaVersion: text("schema_version").notNull(),
    prescriptionCount: integer("prescription_count").notNull(),
    /** vom Trigger gesetzt: Lauf war beim Archivieren schon übergeben (Export vor Paket E) – Archiv ist nicht die Erstübergabe */
    afterFirstHandover: boolean("after_first_handover").notNull().default(false),
    /** Dokumente, die fachlich fehlen (z. B. Leistungsnachweis ohne Behandlungseintrag) – im Paket im LIESMICH gelistet */
    missingDocuments: integer("missing_documents").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("billing_batch_exports_batch_kind").on(t.billingBatchId, t.kind)],
);

/**
 * Auszahlung des Abrechnungszentrums zu einem Abrechnungslauf (GKV Paket E, Migration 0068): aus einer eingelesenen
 * Rückmeldung (source = import; Datei verschlüsselt als Beleg, Prüfsumme, je Lauf nur einmal aktiv) oder von Hand erfasst
 * (manual). Append-only; Korrektur nur als Storno (source = reversal, reverses_payout_id, exakt negative Beträge,
 * Pflichtbegründung, höchstens ein Storno je Auszahlung – Trigger).
 */
export const billingBatchPayouts = pgTable(
  "billing_batch_payouts",
  {
    id: id(),
    organizationId: orgId(),
    billingBatchId: uuid("billing_batch_id")
      .notNull()
      .references(() => billingBatches.id),
    /** ausgezahlter Kassenbetrag (Cent) */
    amountCents: integer("amount_cents").notNull(),
    /** Summe der mit dieser Rückmeldung gemeldeten Absetzungen (Cent, nur zur Information) */
    deductionCents: integer("deduction_cents").notNull().default(0),
    /** vom Abrechnungszentrum einbehaltene Gebühr (Cent, optional) */
    feeCents: integer("fee_cents").notNull().default(0),
    paidAt: date("paid_at").notNull(),
    /** Sammelrechnungs-/Avisnummer des Abrechnungszentrums */
    reference: text("reference"),
    /** import | manual | reversal (Storno) */
    source: text("source").notNull(),
    /** SHA-256 der eingelesenen Datei (nur import) */
    sourceSha256: text("source_sha256"),
    /** laufende Nummer je (Lauf, Datei) – vom Trigger gesetzt; erneutes Einlesen nur nach Storno */
    importSeq: integer("import_seq"),
    /** eingelesene Datei als Beleg (verschlüsselt, nur import) */
    storageKey: text("storage_key"),
    sourceFilename: text("source_filename"),
    /** Storno: stornierte Auszahlung */
    reversesPayoutId: uuid("reverses_payout_id").references((): AnyPgColumn => billingBatchPayouts.id),
    /** Begründung (Pflicht beim Storno) */
    reason: text("reason"),
    lineCount: integer("line_count").notNull().default(0),
    /** je Verordnung: { prescriptionId, paidCents, deductionCents, feeCents } – keine Namen/Diagnosen */
    details: jsonb("details").$type<{ prescriptionId: string; paidCents: number; deductionCents: number; feeCents?: number }[]>().notNull().default([]),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_batch_payouts_org_id").on(t.organizationId, t.id),
    index("billing_batch_payouts_org_batch").on(t.organizationId, t.billingBatchId),
    index("billing_batch_payouts_org_paid").on(t.organizationId, t.paidAt),
    uniqueIndex("billing_batch_payouts_source").on(t.billingBatchId, t.sourceSha256, t.importSeq).where(sql`${t.sourceSha256} is not null`),
    uniqueIndex("billing_batch_payouts_reverses").on(t.reversesPayoutId).where(sql`${t.reversesPayoutId} is not null`),
  ],
);

/**
 * Absetzung/Retaxe einer Krankenkasse zu einer abgerechneten Verordnung (GKV Paket C, Migration 0066). Betrag, Grund
 * und Datum nur änderbar, solange „offen“; Bezug unveränderlich; nie löschbar (außer mit der Person über
 * podo_delete_patient – die verweigert das aber, solange eine Absetzung existiert: Aufbewahrung).
 */
export const gkvDeductions = pgTable(
  "gkv_deductions",
  {
    id: id(),
    organizationId: orgId(),
    prescriptionId: uuid("prescription_id")
      .notNull()
      .references(() => prescriptions.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    /** Abrechnungslauf, in dem die Verordnung abgerechnet war (beim Erfassen aus der Verordnung übernommen) */
    billingBatchId: uuid("billing_batch_id").references(() => billingBatches.id),
    amountCents: integer("amount_cents").notNull(),
    /** Absetzungs-/Retaxcode der Kasse bzw. des Abrechnungszentrums (frei, z. B. „R12“) */
    reasonCode: text("reason_code"),
    reason: text("reason").notNull(),
    /** Datum der Absetzung (Mitteilung der Kasse/des Abrechnungszentrums) */
    deductedOn: date("deducted_on").notNull(),
    /** open | accepted | objected | done */
    status: text("status").notNull().default("open"),
    note: text("note"),
    /** Aktenzeichen des Kassenschreibens bzw. der Mitteilung (optional) */
    letterRef: text("letter_ref"),
    /** Datum des Kassenschreibens (optional) */
    letterDate: date("letter_date"),
    /** Ausgang bei „erledigt“ (Pflicht, DB-CHECK): upheld = Absetzung bleibt | reversed = Widerspruch erfolgreich */
    outcome: text("outcome"),
    /** Absetzung aus einer eingelesenen Rückmeldung (GKV Paket E): zugehörige Auszahlung, unveränderlich */
    payoutId: uuid("payout_id").references(() => billingBatchPayouts.id),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("gkv_deductions_org_id").on(t.organizationId, t.id),
    index("gkv_deductions_org_status").on(t.organizationId, t.status),
    index("gkv_deductions_org_prescription").on(t.organizationId, t.prescriptionId),
  ],
);

/**
 * Korrektur einer abgerechneten Verordnung (GKV Paket C, Migration 0066): hält den Stand der Erstabrechnung fest
 * (Lauf, Zeitpunkt, Preis-Snapshot, Beträge) und begründet den Statuswechsel „abgerechnet“ → „Korrektur nötig“. Erledigt
 * durch erneute Abrechnung in einem späteren Lauf oder „ohne Neuabrechnung“. Nie löschbar (außer mit der Person).
 */
export const prescriptionCorrections = pgTable(
  "prescription_corrections",
  {
    id: id(),
    organizationId: orgId(),
    prescriptionId: uuid("prescription_id")
      .notNull()
      .references(() => prescriptions.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    deductionId: uuid("deduction_id").references(() => gkvDeductions.id),
    reason: text("reason").notNull(),
    originalBatchId: uuid("original_batch_id").references(() => billingBatches.id),
    originalBilledAt: timestamp("original_billed_at", { withTimezone: true }),
    originalRemedyCostCents: integer("original_remedy_cost_cents"),
    originalCopaymentCents: integer("original_copayment_cents"),
    originalPriceSnapshot: jsonb("original_price_snapshot").$type<Record<string, unknown>>(),
    /** vollständige Verordnungszeile beim Anlegen (to_jsonb, vom Trigger gesetzt, unveränderlich) – Export des alten Laufs, Prüfung „ohne Neuabrechnung“ */
    originalRow: jsonb("original_row").$type<Record<string, unknown>>(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    /** rebilled (in einem neuen Lauf erneut abgerechnet) | no_rebill (ohne Neuabrechnung abgeschlossen) */
    resolution: text("resolution"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id),
    resolvedBatchId: uuid("resolved_batch_id").references(() => billingBatches.id),
    resolutionNote: text("resolution_note"),
  },
  (t) => [
    index("prescription_corrections_org_prescription").on(t.organizationId, t.prescriptionId),
    uniqueIndex("prescription_corrections_open").on(t.prescriptionId).where(sql`${t.resolvedAt} is null`),
  ],
);

/** Einmal-Links für die Online-Anamnese / das Patientenportal (nur Hash des Tokens gespeichert) */
export const patientLinks = pgTable(
  "patient_links",
  {
    id: id(),
    organizationId: orgId(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    /** anamnesis | portal */
    purpose: text("purpose").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** Wartelisten-Angebot: der freie (abgesagte) Termin, der angeboten wird */
    appointmentId: uuid("appointment_id").references((): AnyPgColumn => appointments.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("patient_links_token").on(t.tokenHash),
    index("patient_links_org_appointment").on(t.organizationId, t.appointmentId),
    // höchstens EIN aktiver (nicht widerrufener, nicht benutzter) Link je Patient und Zweck
    uniqueIndex("patient_links_one_active")
      .on(t.organizationId, t.patientId, t.purpose)
      .where(sql`${t.revokedAt} is null and ${t.usedAt} is null`),
  ],
);

/** Versandprotokoll für Erinnerungen und Rückholungen (verhindert Doppelversand) */
export const reminderLog = pgTable(
  "reminder_log",
  {
    id: id(),
    organizationId: orgId(),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "cascade" }),
    /** reminder_24h | recall | brace_check | birthday */
    kind: text("kind").notNull(),
    channel: channelEnum("channel").notNull(),
    /** pending | sent | skipped | failed | deferred (Mail-Kontingent erreicht, wird erneut versucht) | unclear (an den Anbieter übergeben, Ergebnis unbekannt – nie wiederholen) */
    status: text("status").notNull(),
    detail: text("detail"),
    dedupeKey: text("dedupe_key").notNull(),
    /** Zeitpunkt des letzten Versuchs */
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** Anzahl der Versandversuche: ein Fehlversuch wird begrenzt wiederholt (src/server/reminders.ts claimReminder, Migration 0073) */
    attempts: integer("attempts").notNull().default(1),
    /**
     * Wartelisten-Angebote: Zeitpunkt, zu dem das Angebot durch „Rückgängig“ (Absage zurückgenommen) widerrufen wurde.
     * Eigenes Feld statt status = 'revoked', damit der Versandnachweis (status/detail, z. B. „sent“) erhalten bleibt.
     */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("reminder_log_dedupe").on(t.organizationId, t.dedupeKey)],
);

// ───────────────────────── Dokumentation (append-only) ─────────────────────────
export const sterileBatches = pgTable(
  "sterile_batches",
  {
    id: id(),
    organizationId: orgId(),
    code: text("code").notNull(),
    sterilizer: text("sterilizer"),
    cycleNo: text("cycle_no"),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
    releasedBy: uuid("released_by").references(() => users.id),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    expiresAt: date("expires_at"),
    deviceId: uuid("device_id"),
    /** pending | released | rejected */
    result: text("result").notNull().default("pending"),
    indicatorOk: boolean("indicator_ok"),
    note: text("note"),
  },
  (t) => [uniqueIndex("sterile_batches_org_code").on(t.organizationId, t.code)],
);

/** Medizinprodukte/Geräte (MPBetreibV): Sterilisator, Thermodesinfektor, Fräse, Ultraschallbad … */
export const devices = pgTable("devices", {
  id: id(),
  organizationId: orgId(),
  name: text("name").notNull(),
  /** sterilizer | thermo_disinfector | drill | ultrasonic | sealer | other */
  kind: text("kind").notNull().default("other"),
  manufacturer: text("manufacturer"),
  serialNumber: text("serial_number"),
  location: text("location"),
  /** Fristen: Wartung, Validierung (Aufbereitung), elektrische Prüfung (DGUV V3) */
  nextMaintenanceAt: date("next_maintenance_at"),
  nextValidationAt: date("next_validation_at"),
  nextElectricalCheckAt: date("next_electrical_check_at"),
  active: boolean("active").notNull().default(true),
  notes: text("notes"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("devices_org_id").on(t.organizationId, t.id)]);

/** Gerätebuch (append-only): Wartung, Validierung, Prüfung, Störung, Einweisung */
export const deviceEvents = pgTable("device_events", {
  id: id(),
  organizationId: orgId(),
  deviceId: uuid("device_id")
    .notNull()
    .references(() => devices.id, { onDelete: "restrict" }),
  kind: text("kind").notNull(),
  occurredAt: date("occurred_at").notNull(),
  performedBy: text("performed_by"),
  note: text("note"),
  mediaId: uuid("media_id"),
  authorId: uuid("author_id").references(() => users.id),
  createdAt: createdAt(),
});

/** Verbrauchsmaterial mit Mindestbestand */
export const materials = pgTable("materials", {
  id: id(),
  organizationId: orgId(),
  name: text("name").notNull(),
  unit: text("unit").notNull().default("Stück"),
  stock: integer("stock").notNull().default(0),
  minStock: integer("min_stock").notNull().default(0),
  supplier: text("supplier"),
  orderUrl: text("order_url"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

/** Arbeitszeiten je Behandler:in und Wochentag (1 = Montag … 7 = Sonntag) */
export const workingHours = pgTable("working_hours", {
  id: id(),
  organizationId: orgId(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  weekday: integer("weekday").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
});

/** Urlaub, Krankheit, Fortbildung */
export const absences = pgTable("absences", {
  id: id(),
  organizationId: orgId(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  startsOn: date("starts_on").notNull(),
  endsOn: date("ends_on").notNull(),
  /** vacation | sick | training | other */
  kind: text("kind").notNull().default("vacation"),
  note: text("note"),
  createdAt: createdAt(),
});

/**
 * Sperrzeiten im Kalender (Pause, Schulung, früher Feierabend, Wartung, Reinigung …): machen die Person
 * (user_id) bzw. die ganze Praxis (user_id NULL) in dieser Zeit „nicht verfügbar“. Zeiten in Berliner Ortszeit
 * (HH:MM, Ende bis 24:00); Wiederholung und Ausnahmen werden in src/lib/calendar-blocks.ts expandiert.
 */
export const calendarBlocks = pgTable(
  "calendar_blocks",
  {
    id: id(),
    organizationId: orgId(),
    /** NULL = ganze Praxis (alle Behandler:innen) */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** pause | schulung | feierabend | wartung | reinigung | sonstiges */
    kind: text("kind").notNull().default("pause"),
    title: text("title"),
    /** erstes Vorkommen (bzw. Datum bei „einmalig“) */
    startsOn: date("starts_on").notNull(),
    /** letztes mögliches Vorkommen (inklusive); NULL = ohne Ende */
    endsOn: date("ends_on"),
    allDay: boolean("all_day").notNull().default(false),
    startTime: text("start_time"),
    endTime: text("end_time"),
    /** none | daily (Mo–Fr) | weekly (an `weekdays`, alle `interval_weeks` Wochen) */
    repeat: text("repeat").notNull().default("none"),
    weekdays: smallint("weekdays").array().notNull().default(sql`'{}'::smallint[]`),
    intervalWeeks: smallint("interval_weeks").notNull().default(1),
    /** einzeln gelöschte Vorkommen einer Serie */
    exceptions: date("exceptions").array().notNull().default(sql`'{}'::date[]`),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("calendar_blocks_org_start").on(t.organizationId, t.startsOn)],
);

/** Markierung am Fuß. pos3d: optionale Position am 3D-Modell (Modellkoordinaten, normiert -1..1). */
export type FootPoint = { side: "left" | "right"; point: string; label?: string; note?: string; pos3d?: [number, number, number] };

export const treatmentRecords = pgTable(
  "treatment_records",
  {
    id: id(),
    organizationId: orgId(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id),
    prescriptionId: uuid("prescription_id").references(() => prescriptions.id),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    treatedAt: timestamp("treated_at", { withTimezone: true }).notNull(),
    findings: text("findings"),
    servicesText: text("services_text"),
    material: text("material"),
    sterileBatchCode: text("sterile_batch_code"),
    reaction: text("reaction"),
    recommendation: text("recommendation"),
    footPoints: jsonb("foot_points").$type<FootPoint[]>().notNull().default([]),
    structured: jsonb("structured").$type<Record<string, unknown>>().notNull().default({}),
    /** „Pflichtfoto fehlt“ – Begründung statt Blockade */
    missingPhotoReason: text("missing_photo_reason"),
    aiAssisted: boolean("ai_assisted").notNull().default(false),
    countersignRequired: boolean("countersign_required").notNull().default(false),
    prevHash: text("prev_hash"),
    hash: text("hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("treatment_records_patient").on(t.organizationId, t.patientId, t.treatedAt),
    uniqueIndex("treatment_records_org_id").on(t.organizationId, t.id),
    // Abrechnungsstand je Termin (Doku-Eintrag zum Termin, src/server/appointment-invoiced.ts)
    index("treatment_records_appointment").on(t.organizationId, t.appointmentId),
  ],
);

/**
 * Bestätigung der versicherten Person je Behandlung (Leistungsnachweis, Vertrag § 125 SGB V Podologie / Anlage 3
 * Buchst. o): Unterschrift auf dem Gerät (PNG, verschlüsselt in der Dateiablage src/lib/storage.ts – nie als Blob in
 * der DB) mit Name und Rolle der unterschreibenden Person, oder bewusst gesetzter Vermerk „Unterschrift auf der
 * Papier-Verordnung (Rückseite) erfasst“. Je Behandlungseintrag höchstens einmal; append-only (Trigger, Migration 0064).
 */
export const treatmentSignatures = pgTable(
  "treatment_signatures",
  {
    id: id(),
    organizationId: orgId(),
    recordId: uuid("record_id")
      .notNull()
      .references(() => treatmentRecords.id, { onDelete: "restrict" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    prescriptionId: uuid("prescription_id").references(() => prescriptions.id),
    /** device = auf dem Gerät unterschrieben, paper = Unterschrift auf der Papier-Verordnung (Rückseite) */
    kind: text("kind").$type<"device" | "paper">().notNull(),
    signerName: text("signer_name"),
    /** insured = Versicherte:r, guardian = rechtliche Betreuung/Bevollmächtigte:r, relative = Angehörige:r, care_staff = Pflegekraft */
    signerRole: text("signer_role").$type<"insured" | "guardian" | "relative" | "care_staff">(),
    storageKey: text("storage_key"),
    mime: text("mime"),
    sizeBytes: integer("size_bytes"),
    sha256: text("sha256"),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("treatment_signatures_record").on(t.recordId),
    index("treatment_signatures_org_prescription").on(t.organizationId, t.prescriptionId),
  ],
);

/** Nachträgliche Zuordnung einer ohne Verordnung gespeicherten Behandlung (append-only, Migration 0079); lesen über src/server/record-prescription-sql.ts */
export const recordPrescriptionLinks = pgTable(
  "record_prescription_links",
  {
    id: id(),
    organizationId: orgId(),
    recordId: uuid("record_id")
      .notNull()
      .references(() => treatmentRecords.id, { onDelete: "restrict" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    prescriptionId: uuid("prescription_id")
      .notNull()
      .references(() => prescriptions.id, { onDelete: "restrict" }),
    note: text("note").notNull(),
    /** Abweichung von der Frequenz mit Begründung (wie structured.frequencyDeviation am Eintrag) */
    frequencyDeviation: jsonb("frequency_deviation").$type<Record<string, unknown>>(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("record_prescription_links_record").on(t.recordId), index("record_prescription_links_org_prescription").on(t.organizationId, t.prescriptionId)],
);

/** Berichtigung, Storno und Rücknahme einer Verordnung mit altem und neuem Wert (append-only, Migration 0079) – src/server/prescription-changes.ts */
export const prescriptionChanges = pgTable(
  "prescription_changes",
  {
    id: id(),
    organizationId: orgId(),
    prescriptionId: uuid("prescription_id")
      .notNull()
      .references(() => prescriptions.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    /** correction | billing_details | cancel | restore | reopen (0081) */
    kind: text("kind").notNull(),
    note: text("note"),
    values: jsonb("values").$type<{ key: string; label: string; old: unknown; new: unknown }[]>().notNull().default([]),
    doctorChangedOn: date("doctor_changed_on"),
    typo: boolean("typo").notNull().default(false),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("prescription_changes_org_prescription").on(t.organizationId, t.prescriptionId)],
);

export const recordAddenda = pgTable("record_addenda", {
  id: id(),
  organizationId: orgId(),
  recordId: uuid("record_id")
    .notNull()
    .references(() => treatmentRecords.id, { onDelete: "restrict" }),
  authorId: uuid("author_id")
    .notNull()
    .references(() => users.id),
  kind: text("kind").notNull().default("addendum"),
  text: text("text").notNull(),
  prevHash: text("prev_hash"),
  hash: text("hash").notNull(),
  createdAt: createdAt(),
});

export const braceEpisodes = pgTable("brace_episodes", {
  id: id(),
  organizationId: orgId(),
  patientId: uuid("patient_id")
    .notNull()
    .references(() => patients.id, { onDelete: "cascade" }),
  side: footSideEnum("side").notNull(),
  toe: integer("toe").notNull(),
  stage: text("stage"),
  braceType: text("brace_type"),
  startedAt: date("started_at").notNull(),
  endedAt: date("ended_at"),
  status: text("status").notNull().default("active"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("brace_episodes_org_id").on(t.organizationId, t.id)]);

export const media = pgTable(
  "media",
  {
    id: id(),
    organizationId: orgId(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    recordId: uuid("record_id").references(() => treatmentRecords.id),
    braceEpisodeId: uuid("brace_episode_id").references(() => braceEpisodes.id),
    kind: mediaKindEnum("kind").notNull(),
    purpose: mediaPurposeEnum("purpose").notNull(),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    footSide: footSideEnum("foot_side"),
    toe: integer("toe"),
    view: text("view"),
    caption: text("caption"),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull().defaultNow(),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("media_patient").on(t.organizationId, t.patientId)],
);

// ───────────────────────── Rechnungen, Kasse, Gutscheine ─────────────────────────
export const numberSequences = pgTable(
  "number_sequences",
  {
    id: id(),
    organizationId: orgId(),
    key: text("key").notNull(),
    year: integer("year").notNull(),
    next: integer("next").notNull().default(1),
  },
  (t) => [uniqueIndex("number_sequences_key").on(t.organizationId, t.key, t.year)],
);

export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    organizationId: orgId(),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "restrict" }),
    billingContactId: uuid("billing_contact_id").references(() => billingContacts.id),
    number: text("number"),
    kind: invoiceKindEnum("kind").notNull().default("invoice"),
    status: invoiceStatusEnum("status").notNull().default("draft"),
    issuedAt: date("issued_at"),
    dueAt: date("due_at"),
    /**
     * Leistungsdatum bzw. erster Tag des Leistungszeitraums (§ 14 Abs. 4 Nr. 6 UStG, § 31 Abs. 4 UStDV) – beim Ausstellen
     * aus verknüpften Terminen/Doku-Einträgen und dem Formular-Datum festgeschrieben (danach per Trigger unveränderbar,
     * spätere Terminverschiebungen ändern den Beleg nicht). Anzahlung: Tag der verknüpften Behandlung. NULL = Altbeleg.
     */
    serviceDate: date("service_date"),
    /** letzter Tag des Leistungszeitraums; NULL = ein einzelner Tag */
    serviceDateTo: date("service_date_to"),
    /**
     * Leistungsangabe beim Ausstellen festgeschrieben (true für alle Belege ab Einführung, auch ohne Datum wie eine
     * Anzahlung ohne Terminbezug). false = Altbeleg (Bestand vor Migration 0037) → Neudruck exakt wie früher.
     */
    serviceDateFixed: boolean("service_date_fixed").notNull().default(true),
    netCents: integer("net_cents").notNull().default(0),
    vatCents: integer("vat_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull().default(0),
    paidCents: integer("paid_cents").notNull().default(0),
    cancelsInvoiceId: uuid("cancels_invoice_id"),
    /** Anzahlung (kind = deposit): Sammelrechnung/Rechnung, auf die sie angerechnet wurde (null = noch offen) */
    collectiveInvoiceId: uuid("collective_invoice_id"),
    /** Zuzahlungsquittung (kind = copayment): Verordnung, deren Zuzahlung quittiert wird (Migration 0064) */
    prescriptionId: uuid("prescription_id").references(() => prescriptions.id),
    /** crm | excel-import | … */
    source: text("source").notNull().default("crm"),
    externalRef: text("external_ref"),
    externalSyncedAt: timestamp("external_synced_at", { withTimezone: true }),
    /** Übertragung an die Buchhaltung: sending = läuft, unknown = Ausgang unklar (nie still erneut senden) – Migration 0077 */
    accountingState: text("accounting_state").$type<"sending" | "unknown">(),
    accountingStartedAt: timestamp("accounting_started_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sentTo: text("sent_to"),
    paymentLinkUrl: text("payment_link_url"),
    checkoutRef: text("checkout_ref"),
    /** Starts der Kartenzahlung am Terminal (client_transaction_id bzw. „start-…“ ohne Antwort von SumUp), neuester zuletzt */
    terminalRefs: text("terminal_refs").array().notNull().default(sql`'{}'::text[]`),
    /** Zahlungslinks, die bei SumUp noch abzuschalten sind: Storno oder ersetzter Link (src/server/checkout-off.ts) – Migration 0083 */
    checkoutOffRefs: text("checkout_off_refs").array().notNull().default(sql`'{}'::text[]`),
    notes: text("notes"),
    /**
     * Momentaufnahme der Belegangaben beim Ausstellen (Praxis/Briefkopf, Bankverbindung, Steuernummer, Empfänger:in mit
     * Anschrift, Buchungshinweis) – Druckansicht und Neudruck entsprechen dem ausgestellten Beleg, auch wenn sich
     * Praxis- oder Patientendaten später ändern (§ 14 UStG, § 147 AO; wie der eingefrorene Briefkopf bei Mahnungen).
     * Nur beim Ausstellen gesetzt, danach per Trigger unveränderbar. NULL = Altbeleg (vor Migration 0049).
     * Aufbau: src/lib/invoice-snapshot.ts
     */
    issuedSnapshot: jsonb("issued_snapshot").$type<Record<string, unknown>>(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invoices_org_id").on(t.organizationId, t.id),
    index("invoices_checkout_off").on(t.organizationId).where(sql`cardinality(${t.checkoutOffRefs}) > 0`),
    uniqueIndex("invoices_org_number").on(t.organizationId, t.number),
    index("invoices_org_status").on(t.organizationId, t.status),
    index("invoices_org_collective").on(t.organizationId, t.collectiveInvoiceId),
    /** Auswertung nach Rechnungsdatum */
    index("invoices_org_issued").on(t.organizationId, t.issuedAt),
    // nur Zuzahlungsquittungen (teilweise Index): sonst wählt der Planer ihn für die (organization_id, id)-Lookups der
    // Fremdschlüssel-Trigger statt invoices_org_id (Excel-Import, fk-praxis-Test)
    index("invoices_org_prescription").on(t.organizationId, t.prescriptionId).where(sql`${t.prescriptionId} is not null`),
  ],
);

export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: id(),
    organizationId: orgId(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id").references(() => services.id),
    description: text("description").notNull(),
    quantity: numeric("quantity", { precision: 8, scale: 2 }).notNull().default("1"),
    factor: numeric("factor", { precision: 5, scale: 2 }).notNull().default("1"),
    unitPriceCents: integer("unit_price_cents").notNull(),
    vatRate: integer("vat_rate").notNull().default(0),
    totalCents: integer("total_cents").notNull(),
    /** Bezug zur Behandlung (Sammelrechnung Pflegeheim: verhindert Doppelabrechnung) */
    treatmentRecordId: uuid("treatment_record_id").references(() => treatmentRecords.id),
    /** Bezug zum Termin (Rechnung aus dem Termin ohne Doku-Eintrag): verhindert Doppelabrechnung, Jahresend-Erinnerung */
    appointmentId: uuid("appointment_id").references(() => appointments.id),
    /** Art der Position: „service“ (Leistung oder Freitext, Altbestand) | „product“ (Produktverkauf, product_id gesetzt) */
    lineKind: text("line_kind").notNull().default("service"),
    productId: uuid("product_id").references(() => products.id),
    /** Produkt in der Behandlung angewendet/verbraucht → Nebenleistung der Heilbehandlung (0 %), siehe src/lib/product-vat.ts */
    inTreatment: boolean("in_treatment").notNull().default(false),
    /** angewendetes Produkt: Position (invoice_lines.position) der zugehörigen Behandlung auf demselben Beleg */
    treatmentPosition: integer("treatment_position"),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    index("invoice_lines_appointment").on(t.organizationId, t.appointmentId),
    index("invoice_lines_invoice").on(t.invoiceId),
    // Doppelabrechnungs-Prüfung und Abrechnungsstand über den Doku-Eintrag (assertNotInvoiced, appointment-invoiced.ts)
    index("invoice_lines_treatment_record").on(t.organizationId, t.treatmentRecordId),
  ],
);

// ───────────────────────── Produkte & Warenwirtschaft ─────────────────────────
/** Lieferanten für Produkte (nur Geschäftsdaten) */
export const suppliers = pgTable(
  "suppliers",
  {
    id: id(),
    organizationId: orgId(),
    name: text("name").notNull(),
    /** unsere Kundennummer beim Lieferanten */
    customerNumber: text("customer_number"),
    email: text("email"),
    website: text("website"),
    phone: text("phone"),
    note: text("note"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("suppliers_org").on(t.organizationId)],
);

/**
 * Verkaufsprodukte (Salben, Cremes, Pflegeprodukte, Hilfsmittel). Preise brutto in Cent.
 * Bestand = Summe der Lagerbewegungen (stock_movements), kein eigenes Bestandsfeld.
 * Verbrauchsmaterial der Praxis (Hygiene) bleibt in `materials`.
 */
export const products = pgTable(
  "products",
  {
    id: id(),
    organizationId: orgId(),
    name: text("name").notNull(),
    /** Kürzel für die Schnelleingabe in Rechnungspositionen (optional) */
    code: text("code"),
    /** Artikelnummer (optional) */
    sku: text("sku"),
    ean: text("ean"),
    /** salbe | creme | pflege | hilfsmittel | sonstiges */
    category: text("category").notNull().default("sonstiges"),
    priceCents: integer("price_cents").notNull(),
    purchasePriceCents: integer("purchase_price_cents"),
    /** regulärer Steuersatz beim Verkauf (19 %, ggf. 7 %); 0 % nur als Nebenleistung in der Behandlung */
    vatRate: integer("vat_rate").notNull().default(19),
    unit: text("unit").notNull().default("Stück"),
    trackStock: boolean("track_stock").notNull().default(false),
    minStock: integer("min_stock").notNull().default(0),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("products_org_code").on(t.organizationId, t.code), index("products_org").on(t.organizationId)],
);

/**
 * Lagerbewegungen (append-only): Wareneingang, Verkauf, Storno, Inventur, Bruch, Eigenverbrauch.
 * Menge mit Vorzeichen (+ Zugang, − Abgang). Unveränderbar per DB-Trigger; Korrekturen als neue Bewegung.
 */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: id(),
    organizationId: orgId(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    /** receipt | sale | storno | inventory | breakage | own_use */
    kind: text("kind").notNull(),
    quantity: integer("quantity").notNull(),
    occurredOn: date("occurred_on").notNull(),
    /** Einkaufspreis je Einheit (Wareneingang, optional) */
    unitCostCents: integer("unit_cost_cents"),
    /** Lieferscheinnummer (Wareneingang, optional) */
    deliveryNote: text("delivery_note"),
    /** Lieferant beim Wareneingang (Lieferanten werden nur archiviert, nie gelöscht) */
    supplierId: uuid("supplier_id").references(() => suppliers.id),
    /** Verkauf/Storno: zugehöriger Beleg */
    invoiceId: uuid("invoice_id").references(() => invoices.id),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("stock_movements_product").on(t.organizationId, t.productId), index("stock_movements_invoice").on(t.organizationId, t.invoiceId)],
);

/**
 * Mahnwesen: Zahlungserinnerung / 1. Mahnung / 2. Mahnung zu einer Rechnung (src/lib/dunning.ts).
 * Unveränderbar (Trigger, drizzle/0034): nur der Versandvermerk (sent_*) darf genau einmal gesetzt werden.
 * Die Mahngebühr gehört NICHT zur Rechnung (GoBD) – sie steht nur hier und im Schreiben.
 * Das PDF wird bei Bedarf aus den gespeicherten Werten erzeugt (Text, Beträge, Fristen, Briefkopf sind eingefroren;
 * nur die Logos werden aktuell geladen).
 */
export const invoiceDunnings = pgTable(
  "invoice_dunnings",
  {
    id: id(),
    organizationId: orgId(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    /** reminder | dunning1 | dunning2 */
    stage: text("stage").notNull(),
    letterDate: date("letter_date").notNull(),
    /** neue Zahlungsfrist laut Schreiben */
    payBy: date("pay_by").notNull(),
    /** offener Rechnungsbetrag beim Erstellen (Gesamt − Zahlungen) */
    openCents: integer("open_cents").notNull(),
    /** Gebühr dieser Stufe (konkrete Kosten) */
    feeCents: integer("fee_cents").notNull().default(0),
    /** Summe aller Mahngebühren zu dieser Rechnung einschließlich dieser */
    feesTotalCents: integer("fees_total_cents").notNull().default(0),
    /** Brieftext mit ersetzten Platzhaltern – außer {frist}: die wird erst beim Erzeugen von PDF/E-Mail aus pay_by eingesetzt */
    body: text("body").notNull(),
    /** Briefkopf/Anschrift beim Erstellen (Praxis, Bankverbindung, Empfänger) – Nachdrucke entsprechen dem versendeten Schreiben (§ 147 AO) */
    letterhead: jsonb("letterhead").$type<Record<string, unknown>>().notNull(),
    /** email | post */
    sentVia: text("sent_via"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sentTo: text("sent_to"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invoice_dunnings_invoice_stage").on(t.invoiceId, t.stage),
    index("invoice_dunnings_org_invoice").on(t.organizationId, t.invoiceId),
  ],
);

/**
 * Anrechnung von Anzahlungen und Quittungen (Teilrechnungen) auf eine Rechnung/Sammelrechnung – festgeschrieben beim
 * Ausstellen (§ 14 Abs. 5 S. 2 UStG: Teilentgelte und die darauf entfallende Steuer stehen auf der Endrechnung).
 * invoices.collective_invoice_id ist der aktuelle (freigebbare) Zustand: Beim Storno der Endrechnung wird er geleert,
 * damit die Teilbelege neu angerechnet werden können – diese Zeilen bleiben, damit der Neudruck der stornierten
 * Rechnung die Anrechnungszeilen weiter zeigt. Append-only (Trigger), je Rechnung und Teilbeleg einmal.
 */
export const invoiceCredits = pgTable(
  "invoice_credits",
  {
    id: id(),
    organizationId: orgId(),
    /** Rechnung/Sammelrechnung, auf die angerechnet wurde */
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    /** angerechnete Anzahlung (deposit) bzw. Quittung (receipt) */
    creditedInvoiceId: uuid("credited_invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    /** angerechneter Betrag (= Gesamtbetrag des Teilbelegs) */
    amountCents: integer("amount_cents").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invoice_credits_pair").on(t.invoiceId, t.creditedInvoiceId),
    index("invoice_credits_org_invoice").on(t.organizationId, t.invoiceId),
    index("invoice_credits_org_credited").on(t.organizationId, t.creditedInvoiceId),
  ],
);

/**
 * Beleg über einen Zahlungseingang nach Ausstellung (§ 146a Abs. 2 AO, § 6 KassenSichV): „Zahlung erfassen“ (bar,
 * Karte, Gutschein) und SumUp-Terminalzahlung zu einer bereits ausgestellten Rechnung. Eigener lückenloser
 * Nummernkreis („ZB“), Verweis auf die Rechnung (kein neuer USt-Ausweis), TSE-Angaben aus fiscal_transactions.
 * `data` hält alle gedruckten Angaben fest (Praxis, Rechnung, Zahlung, TSE) – Aufbau: src/lib/payment-receipt.ts.
 * Append-only (Trigger), je Zahlung höchstens ein Beleg.
 */
export const paymentReceipts = pgTable(
  "payment_receipts",
  {
    id: id(),
    organizationId: orgId(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "restrict" }),
    number: text("number").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    amountCents: integer("amount_cents").notNull(),
    method: text("method").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("payment_receipts_payment").on(t.paymentId),
    uniqueIndex("payment_receipts_org_number").on(t.organizationId, t.number),
    index("payment_receipts_org_invoice").on(t.organizationId, t.invoiceId),
  ],
);

/**
 * Beleg-Archiv (GoBD, § 14b UStG, § 147 AO): das beim Ausstellen erzeugte PDF jeder Rechnung/Quittung/Anzahlung/
 * Stornorechnung/Sammelrechnung („invoice“) und jedes Zahlungsbelegs („payment_receipt“), verschlüsselt in der
 * Dateiablage (src/lib/storage.ts) mit SHA-256 des Klartexts. Download, E-Mail-Anhang und Patientenportal liefern
 * genau diese Bytes aus. Append-only (Trigger gegen UPDATE/DELETE/TRUNCATE), RLS je Praxis.
 * Die Aufbewahrungsfrist wird bewusst nicht gespeichert, sondern zur Laufzeit berechnet (src/lib/retention.ts:
 * Buchungsbelege 8 Jahre ab Ende des Ausstellungsjahres, vorbehaltlich Ablaufhemmung § 147 Abs. 3 S. 5 AO).
 * `storage_key` beginnt immer mit „<organization_id>/“ (Trigger/Constraint; beim Lesen erneut geprüft).
 */
export const documentArchive = pgTable(
  "document_archive",
  {
    id: id(),
    organizationId: orgId(),
    /** invoice | payment_receipt */
    kind: text("kind").notNull(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    paymentReceiptId: uuid("payment_receipt_id").references(() => paymentReceipts.id, { onDelete: "restrict" }),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull().default("application/pdf"),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    filename: text("filename").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("document_archive_invoice").on(t.invoiceId).where(sql`${t.kind} = 'invoice'`),
    uniqueIndex("document_archive_payment_receipt").on(t.paymentReceiptId).where(sql`${t.kind} = 'payment_receipt'`),
    index("document_archive_org_invoice").on(t.organizationId, t.invoiceId),
  ],
);

/**
 * Nachhol-Versuche des Beleg-Archivs (Cron): je fehlendem Archiv-PDF (Beleg bzw. Zahlungsbeleg) Zähler und Zeitpunkt
 * des letzten Fehlversuchs – für Backoff und „ältester Versuch zuerst“. Wird nach erfolgreichem Nachholen gelöscht.
 * Reine Betriebsdaten (keine Belegdaten), daher veränderbar.
 */
export const archiveCatchupAttempts = pgTable(
  "archive_catchup_attempts",
  {
    id: id(),
    organizationId: orgId(),
    /** invoice | payment_receipt | sumup_checkout (Zahlungslink nach Storno abschalten, target_id = Rechnung) */
    targetKind: text("target_kind").notNull(),
    targetId: uuid("target_id").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    /** gekürzte Fehlermeldung (ohne Personendaten) */
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("archive_catchup_attempts_target").on(t.organizationId, t.targetKind, t.targetId)],
);

export const vouchers = pgTable(
  "vouchers",
  {
    id: id(),
    organizationId: orgId(),
    code: text("code").notNull(),
    issuedAt: date("issued_at").notNull(),
    validUntil: date("valid_until").notNull(),
    amountCents: integer("amount_cents").notNull(),
    /** Einzweck (single) / Mehrzweck (multi) – § 3 Abs. 13–15 UStG */
    purpose: text("purpose").notNull().default("multi"),
    /** bereits vor dem Import eingelöster Betrag (Altdaten) */
    openingRedeemedCents: integer("opening_redeemed_cents").notNull().default(0),
    note: text("note"),
    /** Verkaufsbeleg (kind = voucher_sale); nur bei origin „sold“ (Migration 0077) */
    soldInvoiceId: uuid("sold_invoice_id").references(() => invoices.id, { onDelete: "restrict" }),
    /** sold = in PodoHero verkauft · gift = verschenkt · legacy = Altbestand, Verkauf nicht in PodoHero gebucht */
    origin: text("origin").$type<"sold" | "gift" | "legacy">().notNull().default("legacy"),
    /** Einzweckgutschein: Steuersatz der Leistung (USt schon beim Verkauf); NULL bei Mehrzweck und Altbestand */
    vatRate: integer("vat_rate"),
    /** Verkauf storniert – nicht mehr einlösbar */
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("vouchers_sold_invoice").on(t.organizationId, t.soldInvoiceId).where(sql`${t.soldInvoiceId} is not null`), uniqueIndex("vouchers_org_code").on(t.organizationId, t.code), uniqueIndex("vouchers_org_id").on(t.organizationId, t.id)],
);

export const payments = pgTable("payments", {
  id: id(),
  organizationId: orgId(),
  invoiceId: uuid("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "restrict" }),
  method: paymentMethodEnum("method").notNull(),
  amountCents: integer("amount_cents").notNull(),
  paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
  voucherId: uuid("voucher_id").references(() => vouchers.id),
  externalRef: text("external_ref"),
  createdBy: uuid("created_by").references(() => users.id),
  /**
   * Kassenabschluss (Z-Bon), in dem die Zahlung erfasst ist. Wird genau einmal gesetzt (NULL → Abschluss);
   * danach – und für jede Zahlung eines abgeschlossenen Tages – verhindert ein DB-Trigger Änderung/Löschung.
   */
  cashClosingId: uuid("cash_closing_id").references((): AnyPgColumn => cashClosings.id),
  /**
   * Kassensystem, in dem der Kassenvorgang erfasst ist (Migration 0063): „podohero“ (PodoHero-Kasse mit TSE, Z-Bon,
   * Zahlungsbeleg) oder „external“ (eigene zertifizierte Praxiskasse – PodoHero vermerkt die Zahlung nur). Setzt
   * ausschließlich der Server beim Buchen anhand der Praxis-Einstellung; danach unveränderlich (DB-Trigger).
   */
  register: text("register").$type<"podohero" | "external">().notNull().default("podohero"),
  /** Aufteilung je Steuersatz, beim Buchen festgeschrieben (Cent-Rest in der letzten Teilzahlung); NULL = Bestand (Migration 0077) */
  vatParts: jsonb("vat_parts").$type<{ rate: number; grossCents: number; vatCents: number }[]>(),
}, (t) => [
  index("payments_org_closing").on(t.organizationId, t.cashClosingId, t.paidAt),
  index("payments_org_paid").on(t.organizationId, t.paidAt),
  /** Zahlungen je Rechnung (Listensummen, Belegseite – Migration 0077) */
  index("payments_org_invoice").on(t.organizationId, t.invoiceId),
  /** SumUp-Zahlung je Transaktion höchstens einmal (Webhook-Idempotenz zusätzlich zur Sperre, Migration 0048) */
  uniqueIndex("payments_org_sumup_ref").on(t.organizationId, t.externalRef).where(sql`${t.externalRef} like 'sumup:%'`),
]);

// ───────────────────────── Kasse (KassenSichV / GoBD, Phase 5) ─────────────────────────
/** Zählprotokoll: Stückzahl je Stückelung in Cent, z. B. { "5000": 2, "200": 3 } */
export type CashDenominations = Record<string, number>;

/** Summen eines Kassenabschlusses (in Cent) – Grundlage für Z-Bon und DSFinV-K */
export type CashClosingTotals = {
  /** alle Zahlungseingänge des Abschlusses je Zahlart (auch nicht kassenrelevante wie Überweisung) */
  byMethod: Record<string, number>;
  /** kassenrelevante Umsätze (Bar/Karte/Gutschein) je Steuersatz, brutto/netto/USt */
  byVat: { rate: number; grossCents: number; netCents: number; vatCents: number }[];
  /** Summe der Einlagen/Entnahmen je Art (vorzeichenbehaftet) */
  movements: Record<string, number>;
  /** Summen je DSFinV-K-Geschäftsvorfall und USt-Schlüssel */
  businessCases: { gvTyp: string; ustKey: number; grossCents: number; netCents: number; vatCents: number }[];
};

/** TSE-Angaben zum Abschluss (KassenSichV) – mode "none" = ohne TSE */
export type CashClosingTse = {
  mode: "fiskaly" | "none";
  /** true, wenn Zahlungen nur mit Test-Signaturen (Mock) versehen wurden */
  testSignatures?: boolean;
  tssSerial?: string | null;
  transactionNumber?: number | null;
  signatureCounter?: number | null;
  exportRef?: string | null;
  /** Meldung des Abschlusses an den TSE-/DSFinV-K-Dienst erfolgt nach dem Speichern (siehe cash_closing_registrations) */
  registration?: "pending";
  note?: string | null;
};

/**
 * Kassenabschlüsse (Z-Bon / Tagesabschluss). Append-only (DB-Trigger), je Praxis lückenlos nummeriert
 * (Advisory-Lock + Trigger-Prüfung) und per Hash-Kette verbunden (wie die Behandlungsdoku).
 */
export const cashClosings = pgTable(
  "cash_closings",
  {
    id: id(),
    organizationId: orgId(),
    /** Z-Nummer, je Praxis lückenlos ab 1 */
    number: integer("number").notNull(),
    /** Buchungstag (Europe/Berlin) */
    businessDate: date("business_date").notNull(),
    /** Stichzeitpunkt: alle bis dahin nicht abgeschlossenen Zahlungen/Bewegungen gehören zu diesem Abschluss */
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    openingCents: integer("opening_cents").notNull(),
    cashPaymentsCents: integer("cash_payments_cents").notNull(),
    movementsCents: integer("movements_cents").notNull(),
    expectedCashCents: integer("expected_cash_cents").notNull(),
    countedCashCents: integer("counted_cash_cents").notNull(),
    differenceCents: integer("difference_cents").notNull(),
    denominations: jsonb("denominations").$type<CashDenominations>().notNull(),
    totals: jsonb("totals").$type<CashClosingTotals>().notNull(),
    paymentCount: integer("payment_count").notNull(),
    movementCount: integer("movement_count").notNull(),
    /** fortlaufende Belegnummern (DSFinV-K BON_NR) der kassenrelevanten Vorgänge dieses Abschlusses */
    firstBonNr: integer("first_bon_nr").notNull(),
    lastBonNr: integer("last_bon_nr").notNull(),
    /** SHA-256 über die enthaltenen Zahlungen/Bewegungen (IDs, Beträge, Zeitpunkte) */
    itemsDigest: text("items_digest").notNull(),
    tse: jsonb("tse").$type<CashClosingTse>().notNull(),
    /**
     * Unveränderlicher Snapshot der Einzelaufzeichnungen (Bons inkl. Positionen, USt-Aufteilung, Gutscheine,
     * TSE-Daten) zum Abschlusszeitpunkt – Teil der Hash-Kette; DSFinV-K-Export und Z-Bon lesen nur daraus.
     * NULL nur bei Abschlüssen vor Migration 0016 (dort Rekonstruktion aus den Zahlungen).
     */
    bons: jsonb("bons").$type<unknown[]>(),
    differenceReason: text("difference_reason"),
    note: text("note"),
    prevHash: text("prev_hash"),
    hash: text("hash").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("cash_closings_org_number").on(t.organizationId, t.number),
    uniqueIndex("cash_closings_org_date").on(t.organizationId, t.businessDate),
  ],
);

/**
 * Kassenbuch: Einlagen/Entnahmen (Bargeld ohne Rechnung), vorzeichenbehaftet (+ in die Kasse, − aus der Kasse).
 * Append-only; Korrektur nur durch Gegenbuchung. cash_closing_id wird beim Abschluss einmalig gesetzt.
 */
export const cashMovements = pgTable(
  "cash_movements",
  {
    id: id(),
    organizationId: orgId(),
    /** private_deposit | private_withdrawal | transit_in | transit_out | payout | payin */
    kind: text("kind").notNull(),
    amountCents: integer("amount_cents").notNull(),
    reason: text("reason").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    cashClosingId: uuid("cash_closing_id").references(() => cashClosings.id),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("cash_movements_org_closing").on(t.organizationId, t.cashClosingId, t.occurredAt)],
);

/**
 * TSE-Signaturen je Kassenvorgang (KassenSichV): Bar, Karte und Gutschein. Append-only (DB-Trigger), nur vom Server
 * geschrieben – payments.external_ref ist für TSE-Daten nicht maßgeblich (frei eingebbar, z. B. Belegnummer des Terminals).
 */
export const fiscalTransactions = pgTable(
  "fiscal_transactions",
  {
    id: id(),
    organizationId: orgId(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "restrict" }),
    vendor: text("vendor").notNull(),
    tssSerial: text("tss_serial").notNull(),
    txNumber: integer("tx_number").notNull(),
    signatureCounter: integer("signature_counter").notNull(),
    signature: text("signature").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
    /** DSFinV-K TSE_TA_VORGANGSART */
    processType: text("process_type").notNull().default("Kassenbeleg-V1"),
    /** true = Test-/Mock-Signatur (keine gültige TSE) */
    isTest: boolean("is_test").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("fiscal_transactions_payment").on(t.paymentId), index("fiscal_transactions_org").on(t.organizationId, t.createdAt)],
);

/**
 * Meldung eines Kassenabschlusses an den TSE-/DSFinV-K-Dienst (z. B. fiskaly). Erst NACH dem Speichern des Abschlusses
 * (externer Dienst ist nicht Teil der DB-Transaktion), idempotent über die Abschluss-ID; append-only, je Abschluss einmal.
 */
export const cashClosingRegistrations = pgTable(
  "cash_closing_registrations",
  {
    id: id(),
    organizationId: orgId(),
    cashClosingId: uuid("cash_closing_id")
      .notNull()
      .references(() => cashClosings.id, { onDelete: "restrict" }),
    vendor: text("vendor").notNull(),
    closingRef: text("closing_ref").notNull(),
    tssSerial: text("tss_serial"),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("cash_closing_registrations_closing").on(t.cashClosingId)],
);

// ───────────────────────── Kommunikation ─────────────────────────
/** messages.meta – Online-Anfrage: Name der anfragenden Person (strukturiert) */
export type MessageMeta = { onlineRequest?: { firstName: string; lastName: string } };

export const messages = pgTable(
  "messages",
  {
    id: id(),
    organizationId: orgId(),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    channel: channelEnum("channel").notNull(),
    direction: messageDirectionEnum("direction").notNull(),
    fromAddress: text("from_address"),
    toAddress: text("to_address"),
    subject: text("subject"),
    body: text("body").notNull(),
    status: messageStatusEnum("status").notNull().default("new"),
    aiSuggestion: text("ai_suggestion"),
    externalId: text("external_id"),
    threadKey: text("thread_key"),
    /**
     * Strukturierte Zusatzangaben zur Nachricht (nie an Dritte): bei Online-Anfragen (/buchen) Vor- und Nachname,
     * damit sie vor einem KI-Antwortvorschlag zuverlässig entfernt werden (src/lib/online-request.ts).
     */
    meta: jsonb("meta").$type<MessageMeta>(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("messages_org_time").on(t.organizationId, t.receivedAt)],
);

export const reviews = pgTable("reviews", {
  id: id(),
  organizationId: orgId(),
  provider: text("provider").notNull().default("google"),
  externalId: text("external_id").notNull(),
  author: text("author"),
  rating: integer("rating"),
  text: text("text"),
  reply: text("reply"),
  aiSuggestion: text("ai_suggestion"),
  createdAtExternal: timestamp("created_at_external", { withTimezone: true }),
  repliedAt: timestamp("replied_at", { withTimezone: true }),
});

// ───────────────────────── Integrationen ─────────────────────────
export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: id(),
    organizationId: orgId(),
    provider: integrationProviderEnum("provider").notNull(),
    status: integrationStatusEnum("status").notNull().default("disconnected"),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** AES-256-GCM verschlüsselt (src/lib/crypto.ts) */
    secretEnc: text("secret_enc"),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastError: text("last_error"),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("integration_org_provider").on(t.organizationId, t.provider)],
);

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: id(),
    provider: integrationProviderEnum("provider").notNull(),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    /** Rohdaten nur bis zur erfolgreichen Verarbeitung (danach NULL), höchstens 30 Tage – Gesamt-Review H4 */
    payload: jsonb("payload"),
    /** sha256 des Roh-Bodys (Nachweis/Duplikaterkennung ohne Inhalt) */
    payloadHash: text("payload_hash"),
    /** pending → processing → done | failed (Wiederholung mit Backoff) → dead (nach max. Versuchen) – Gesamt-Review H7 */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    error: text("error"),
  },
  // je Praxis eindeutig (gleiche Provider-Event-ID bei zwei Praxen darf nicht kollidieren)
  (t) => [uniqueIndex("webhook_events_idem_org").on(t.provider, t.organizationId, t.externalId), index("webhook_events_due").on(t.status, t.nextAttemptAt)],
);

export const syncLog = pgTable("sync_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  organizationId: orgId(),
  provider: integrationProviderEnum("provider").notNull(),
  direction: text("direction").notNull(),
  entity: text("entity"),
  entityId: text("entity_id"),
  ok: boolean("ok").notNull(),
  message: text("message"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

// ───────────────────────── Praxis-Finanzen, Aufgaben, News ─────────────────────────
export const fixedCosts = pgTable("fixed_costs", {
  id: id(),
  organizationId: orgId(),
  category: text("category").notNull(),
  amountCents: integer("amount_cents").notNull(),
  /** monthly | quarterly | yearly */
  interval: text("interval").notNull().default("monthly"),
  startDate: date("start_date").notNull(),
  note: text("note"),
  active: boolean("active").notNull().default(true),
});

/** Aufgaben der Praxis (Karte „Aufgaben“ auf „Heute“, src/server/tasks.ts). Titel ohne Gesundheitsangaben. */
export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    organizationId: orgId(),
    title: text("title").notNull(),
    kind: text("kind").notNull().default("manual"),
    /** optionaler Link zur Akte */
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "cascade" }),
    assigneeId: uuid("assignee_id").references(() => users.id),
    dueAt: date("due_at"),
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("tasks_org_open").on(t.organizationId, t.dueAt).where(sql`${t.doneAt} is null`)],
);

/**
 * Eigene Textbausteine der Praxis für die Behandlungsdokumentation (Migration 0071). PodoHero liefert keine
 * medizinischen Texte mit. `field`: bevorzugtes Zielfeld der Doku (null = jedes Feld), siehe src/lib/doc-snippets.ts.
 */
export const docSnippets = pgTable(
  "doc_snippets",
  {
    id: id(),
    organizationId: orgId(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    field: text("field"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("doc_snippets_org_title").on(t.organizationId, t.title)],
);

/** Tageskontingent auf dem Plattform-Mailserver (Migration 0075, src/server/mail-quota.ts) – nur Anzahlen, keine Empfänger */
export const mailRelayCounters = pgTable(
  "mail_relay_counters",
  {
    id: id(),
    organizationId: orgId(),
    /** Berliner Kalendertag */
    day: date("day").notNull(),
    quota: text("quota").notNull(),
    sent: integer("sent").notNull().default(0),
  },
  (t) => [uniqueIndex("mail_relay_counters_day").on(t.organizationId, t.day, t.quota)],
);

export const newsItems = pgTable(
  "news_items",
  {
    id: id(),
    source: text("source").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    summary: text("summary"),
    category: text("category").notNull().default("allgemein"),
    sponsored: boolean("sponsored").notNull().default(false),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("news_items_url").on(t.url)],
);

// ───────────────────────── Audit ─────────────────────────
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    organizationId: uuid("organization_id"),
    userId: uuid("user_id"),
    action: text("action").notNull(),
    entity: text("entity"),
    entityId: text("entity_id"),
    ip: text("ip"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_org_time").on(t.organizationId, t.at),
    // Suche nach der Formular-Kennung (src/server/form-request.ts), Migration 0081
    index("audit_org_request").on(t.organizationId, t.action, t.at).where(sql`(${t.meta} ->> 'requestId') is not null`),
  ],
);

/** KI-Telefonagent: Anrufe (Pilot). Transkript nur mit Einwilligung / nach Hinweis gespeichert. */
export const voiceCalls = pgTable(
  "voice_calls",
  {
    id: id(),
    organizationId: orgId(),
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    /** gekürzt/maskiert gespeichert, z. B. +49 151 ••• 23 */
    callerMasked: text("caller_masked"),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    durationSec: integer("duration_sec"),
    /** booked | rescheduled | cancelled | info | callback | handover | failed */
    outcome: text("outcome"),
    summary: text("summary"),
    transcript: text("transcript"),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("voice_calls_ext").on(t.organizationId, t.provider, t.externalId)],
);

// ───────────────────────── Kalender-Abo (iCal-Import) ─────────────────────────
/**
 * Abonnierte externe Kalender (z. B. Google-Kalender, in den Docal.io/CalMedi Doctolib-Termine spiegeln).
 * Die private iCal-Adresse ist ein Zugangsgeheimnis: AES-256-GCM verschlüsselt (AAD = Praxis + Feed-ID).
 */
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: id(),
    organizationId: orgId(),
    label: text("label").notNull(),
    /** verschlüsselte URL (src/lib/crypto.ts) */
    urlEnc: text("url_enc").notNull(),
    /** nicht geheimer Anzeigehinweis, z. B. „calendar.google.com/…/basic.ics“ */
    urlHint: text("url_hint").notNull(),
    therapistId: uuid("therapist_id").references(() => users.id, { onDelete: "set null" }),
    /** „doctolib“ oder „extern“ */
    source: appointmentSourceEnum("source").notNull().default("doctolib"),
    active: boolean("active").notNull().default(true),
    etag: text("etag"),
    lastModified: text("last_modified"),
    /** letzter ERFOLGREICHER Abruf */
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** Zähler des letzten Laufs (keine Personendaten) */
    lastResult: jsonb("last_result").$type<Record<string, number>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("calendar_feeds_org").on(t.organizationId)],
);

/** Zuordnung Kalender-Ereignis (UID + Vorkommen) → Termin; Grundlage für idempotente Abgleiche. */
export const calendarFeedEvents = pgTable(
  "calendar_feed_events",
  {
    id: id(),
    organizationId: orgId(),
    feedId: uuid("feed_id")
      .notNull()
      .references(() => calendarFeeds.id, { onDelete: "cascade" }),
    /** UID bzw. UID#Vorkommen (Serien) */
    eventKey: text("event_key").notNull(),
    /** null = Termin wurde in PodoHero gelöscht (wird nicht neu angelegt) */
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    /** sha256 der Kalenderdaten des Ereignisses beim letzten Abruf */
    hash: text("hash").notNull(),
    /** sha256 der vom Abgleich gesetzten Terminfelder – weicht der Termin ab, wurde er in PodoHero geändert */
    appliedHash: text("applied_hash").notNull(),
    /** null | local_change (in PodoHero geändert, Kalender-Änderung nicht übernommen) | overlap (Überschneidung) | deleted_locally */
    conflict: text("conflict"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("calendar_feed_events_key").on(t.feedId, t.eventKey),
    index("calendar_feed_events_appointment").on(t.organizationId, t.appointmentId),
  ],
);

// ───────────────────────── Fahrten & Hausbesuchs-Touren ─────────────────────────
/**
 * Startorte für Fahrten zu Hausbesuchen (Praxis, Zuhause, Lager …). Gespeichert werden Adresse und die
 * geokodierten Koordinaten NUR dieser Startorte. Fahrzeug, km-Satz und Hin-/Rückweg-Regel stehen in
 * organizations.settings.trips.
 */
export const tripStartLocations = pgTable(
  "trip_start_locations",
  {
    id: id(),
    organizationId: orgId(),
    name: text("name").notNull(),
    street: text("street"),
    zip: text("zip"),
    city: text("city"),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    isDefault: boolean("is_default").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("trip_start_locations_org").on(t.organizationId),
    // höchstens EIN Standard-Startort je Praxis
    uniqueIndex("trip_start_locations_one_default").on(t.organizationId).where(sql`${t.isDefault} and ${t.active}`),
  ],
);

/**
 * Fahrtenbuch-Hilfe (append-only, DB-Trigger): eine Zeile je Fahrt. Ziel ist IMMER pseudonymisiert
 * („Hausbesuch K-<Nummer>“), nie der Name. Korrekturen (Ankunft, km, Storno) nur als trip_corrections.
 * appointment_id bewusst ohne Fremdschlüssel: das Löschen eines Termins darf den Eintrag nicht ändern.
 */
export const trips = pgTable(
  "trips",
  {
    id: id(),
    organizationId: orgId(),
    driverId: uuid("driver_id").references(() => users.id),
    /** Tag der Fahrt (Europe/Berlin) */
    tripDate: date("trip_date").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    fromLabel: text("from_label").notNull(),
    toLabel: text("to_label").notNull(),
    purpose: text("purpose").notNull().default("Hausbesuch"),
    distanceM: integer("distance_m").notNull(),
    durationSec: integer("duration_sec"),
    /** route (Routing-Dienst) | estimate (Luftlinie × 1,3) | manual | open (nicht berechnet, km offen; distance_m = 0) */
    distanceSource: text("distance_source").notNull(),
    provider: text("provider"),
    appointmentId: uuid("appointment_id"),
    vehicleLabel: text("vehicle_label"),
    plate: text("plate"),
    odometerStart: integer("odometer_start"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("trips_org_date").on(t.organizationId, t.tripDate), index("trips_org_appointment").on(t.organizationId, t.appointmentId)],
);

/** Nachträge zu Fahrten (append-only): Ankunft, Korrektur, Storno – mit Person und Zeitpunkt. */
export const tripCorrections = pgTable(
  "trip_corrections",
  {
    id: id(),
    organizationId: orgId(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "restrict" }),
    /** arrival | correction | void */
    kind: text("kind").notNull(),
    distanceM: integer("distance_m"),
    durationSec: integer("duration_sec"),
    purpose: text("purpose"),
    odometerStart: integer("odometer_start"),
    odometerEnd: integer("odometer_end"),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }),
    voided: boolean("voided").notNull().default(false),
    reason: text("reason"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("trip_corrections_trip").on(t.organizationId, t.tripId)],
);

/**
 * Zwischenspeicher für Routing-Ergebnisse (30 Tage) je Praxis. Schlüssel = sha256 über Anbieter und gerundete
 * Koordinaten – keine Adressen/Koordinaten im Klartext. Fahrten ab „aktuellem Standort“ werden nie gespeichert.
 */
export const routeCache = pgTable(
  "route_cache",
  {
    id: id(),
    organizationId: orgId(),
    keyHash: text("key_hash").notNull(),
    provider: text("provider").notNull(),
    distanceM: integer("distance_m").notNull(),
    durationSec: integer("duration_sec").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("route_cache_org_key").on(t.organizationId, t.keyHash)],
);

/** Geokodierung (nur eigene Photon-Instanz) je Praxis: sha256 der normalisierten Adresse → Koordinaten (4 Nachkommastellen), 90 Tage. */
export const geocodeCache = pgTable(
  "geocode_cache",
  {
    id: id(),
    organizationId: orgId(),
    addressHash: text("address_hash").notNull(),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("geocode_cache_org_address").on(t.organizationId, t.addressHash)],
);

// ───────────────────────── Vertrieb (Plattform-Betreiber, keine Praxisdaten) ─────────────────────────
/**
 * Vertrieb: Praxen, die der Plattform-Betreiber anschreibt (B2B-Kontakte, keine Mandantendaten).
 * Kein organization_id, keine RLS (plattformweit wie sessions/password_resets); Zugriff nur serverseitig über
 * src/server/vertrieb.ts mit Prüfung Plattform-Admin + 2FA. Status/Schritt per CHECK abgesichert (0028).
 * `step` = Anzahl erfolgreich versendeter Mails der Sequenz (0–3).
 */
export const salesLeads = pgTable(
  "sales_leads",
  {
    id: id(),
    name: text("name").notNull(),
    contactPerson: text("contact_person"),
    email: text("email"),
    phone: text("phone"),
    website: text("website"),
    street: text("street"),
    zip: text("zip"),
    city: text("city"),
    distanceKm: doublePrecision("distance_km"),
    /** Herkunft (Art. 14 DSGVO): Quelle der Daten, z. B. „OpenStreetMap“, „Impressum praxis.example“ – Pflicht für neue Einträge */
    source: text("source"),
    /** Abrufdatum der Quelle (YYYY-MM-DD); Altbestand ohne Angabe = null („fehlt“) */
    sourceRetrievedAt: date("source_retrieved_at"),
    notes: text("notes"),
    status: text("status").notNull().default("neu"),
    step: smallint("step").notNull().default(0),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    /** Kampagne (höchstens eine je Lead): Vorlagen-Variante und Aktionscode für {{code}}/{{link}} */
    campaignId: uuid("campaign_id").references((): AnyPgColumn => salesCampaigns.id, { onDelete: "set null" }),
    /** Zeitpunkt der zuletzt manuell erfassten Antwort („Antwort erhalten“) */
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    /**
     * Einwilligung in Werbe-E-Mails (§ 7 Abs. 2 Nr. 2 UWG, auch B2B): ohne gültige E-Mail-Einwilligung (Datum gesetzt,
     * nicht widerrufen) wird NIE gesendet. DB-Spalten heißen weiter consent_at/consent_note (seit 0041, Deploy-sicher);
     * Wortlaut/Nachweis Pflicht (CHECK in 0041). Wird beim Ändern der E-Mail-Adresse entfernt.
     */
    consentEmailAt: timestamp("consent_at", { withTimezone: true }),
    consentEmailNote: text("consent_note"),
    /** Erteilungsweg (CONSENT_KINDS in src/lib/vertrieb/dsgvo.ts); Altbestand ohne Angabe (CHECK in 0070) */
    consentEmailKind: text("consent_email_kind"),
    /** Widerruf der E-Mail-Einwilligung (Nachweis bleibt erhalten) */
    consentEmailRevokedAt: timestamp("consent_email_revoked_at", { withTimezone: true }),
    /** Einwilligung in Werbeanrufe (§ 7 Abs. 2 Nr. 1 UWG): Datum, Erteilungsweg, Wortlaut/Nachweis, Widerruf (CHECK in 0070) */
    consentPhoneAt: timestamp("consent_phone_at", { withTimezone: true }),
    consentPhoneKind: text("consent_phone_kind"),
    consentPhoneNote: text("consent_phone_note"),
    consentPhoneRevokedAt: timestamp("consent_phone_revoked_at", { withTimezone: true }),
    /**
     * Löschfrist: Erhebung + 6–12 Monate (Standard 12, CHECK in 0070). Danach löscht der nächtliche Lauf
     * (purgeStaleLeads) den Eintrag, außer bei gültiger Einwilligung oder Bestandskunden (isExistingCustomerForRetention).
     */
    deleteAfter: timestamp("delete_after", { withTimezone: true }).notNull().default(sql`(now() + interval '12 months')`),
    /** Altbestand aus 0070 mit Schonfrist (delete_after mindestens Migration + 30 Tage) – nur hier gilt die 12-Monats-Obergrenze nicht */
    deleteAfterLegacy: boolean("delete_after_legacy").notNull().default(false),
    /** Datenschutzhinweis nach Art. 14 DSGVO (Erstbrief) versendet am – Frist: Abrufdatum + 1 Monat */
    art14NoticeAt: date("art14_notice_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("sales_leads_delete_after").on(t.deleteAfter),
    uniqueIndex("sales_leads_email").on(sql`lower(${t.email})`).where(sql`${t.email} is not null`),
    index("sales_leads_status").on(t.status),
    index("sales_leads_campaign").on(t.campaignId),
  ],
);

/**
 * Kampagnen des Vertriebs: gruppieren Leads, optional eigene Vorlagen-Variante (3 Mails; null = Standardvorlagen
 * aus sales_settings) und einen Aktionscode (promo_codes.campaign_id). Versand bleibt manuell (Vertriebsseite).
 */
export const salesCampaigns = pgTable("sales_campaigns", {
  id: id(),
  name: text("name").notNull(),
  notes: text("notes"),
  templates: jsonb("templates").$type<SalesTemplate[]>(),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Verlauf eines Leads (Notizen, Statuswechsel, „Antwort erhalten“, Kampagne) – Versand steht in sales_sends. */
export const salesLeadEvents = pgTable(
  "sales_lead_events",
  {
    id: id(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => salesLeads.id, { onDelete: "cascade" }),
    /** note | status | reply | campaign | consent | letter | inquiry (Anfrage über das Kontaktformular, CHECK in 0072) */
    kind: text("kind").notNull(),
    text: text("text"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("sales_lead_events_lead").on(t.leadId, t.createdAt)],
);

/** Versandprotokoll der Sequenz (je Mail eine Zeile). Lead gelöscht → lead_id NULL (Tageslimit bleibt korrekt). */
export const salesSends = pgTable(
  "sales_sends",
  {
    id: id(),
    leadId: uuid("lead_id").references(() => salesLeads.id, { onDelete: "set null" }),
    step: smallint("step").notNull(),
    ok: boolean("ok").notNull(),
    mock: boolean("mock").notNull().default(false),
    messageId: text("message_id"),
    error: text("error"),
    sentBy: uuid("sent_by").references(() => users.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sales_sends_lead").on(t.leadId), index("sales_sends_sent_at").on(t.sentAt)],
);

/**
 * Sperrliste (Abmeldung/Widerspruch) als Prüfwert: HMAC der kleingeschriebenen Adresse (src/lib/vertrieb/blocklist.ts),
 * keine Klartext-Adressen. An gesperrte Adressen geht nie wieder eine Vertriebsmail – auch nach Löschen/Neu-Import.
 */
export const salesBlocklist = pgTable("sales_blocklist", {
  hash: text("hash").primaryKey(),
  /** email | host | namezip */
  kind: text("kind").notNull().default("email"),
  reason: text("reason").notNull(),
  createdAt: createdAt(),
});

/** ALTBESTAND (bis 0042): Klartext-Sperrliste – wird beim ersten Zugriff in sales_blocklist überführt und geleert (src/server/blocklist.ts). */
export const salesSuppressions = pgTable("sales_suppressions", {
  email: text("email").primaryKey(),
  reason: text("reason").notNull(),
  createdAt: createdAt(),
});

export type SalesTemplate = { subject: string; body: string };

/**
 * Nächtliche Praxissuche (OpenStreetMap, Ring um den Startort): Einstellungen + Fortschritt in einer jsonb-Spalte.
 * Struktur und Prüfung in src/lib/vertrieb/lead-search.ts (normalizeLeadSearch). Enthält nur Einstellungen, Zähler und Lead-IDs (Anreicherung), keine Lead-Inhalte.
 */
export type SalesLeadSearch = Record<string, unknown>;

/** Einstellungen des Vertriebs (genau eine Zeile, id = 1): Absender, Impressum, Vorlagen, Abstände. */
export const salesSettings = pgTable("sales_settings", {
  id: smallint("id").primaryKey().default(1),
  senderName: text("sender_name").notNull().default(""),
  senderEmail: text("sender_email").notNull().default(""),
  replyTo: text("reply_to").notNull().default(""),
  impressum: text("impressum").notNull().default(""),
  delay2Days: smallint("delay2_days").notNull().default(5),
  delay3Days: smallint("delay3_days").notNull().default(10),
  templates: jsonb("templates").$type<SalesTemplate[]>(),
  leadSearch: jsonb("lead_search").$type<SalesLeadSearch>(),
  /** Betreiber bestätigt: E-Mail-Versanddienstleister mit AVV ist in den Unterauftragnehmern eingetragen – sonst kein Versand */
  mailProcessorConfirmed: boolean("mail_processor_confirmed").notNull().default(false),
  /** Kanarienwert des Sperrlisten-Schlüssels (src/lib/vertrieb/blocklist.ts blocklistKeyCheck) – fail-closed bei Abweichung */
  blocklistKeyCheck: text("blocklist_key_check"),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

// ───────────────────────── Aktionscodes (SaaS-Testphase, Plattform-Betreiber) ─────────────────────────
/**
 * Aktionscodes für eine verlängerte Testphase (z. B. 90 Tage) – NICHT die Gutscheine der Praxis (/gutscheine).
 * Plattformweit wie sales_*: keine RLS, Zugriff nur über src/server/promo-codes.ts (Konsole: Plattform-Admin + 2FA;
 * Einlösen: Registrierung bzw. Inhaber:in auf der Abo-Seite). Code normalisiert (A–Z, 0–9, „-“), per CHECK erzwungen (0040).
 * grant_plan: null = Testphase mit allen Funktionen, sonst Tarif-Umfang während der Testphase (starter|praxis|plus).
 */
export const promoCodes = pgTable(
  "promo_codes",
  {
    id: id(),
    code: text("code").notNull(),
    label: text("label").notNull(),
    trialDays: smallint("trial_days").notNull(),
    grantPlan: text("grant_plan"),
    maxRedemptions: integer("max_redemptions"),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    active: boolean("active").notNull().default(true),
    campaignId: uuid("campaign_id").references(() => salesCampaigns.id, { onDelete: "set null" }),
    leadId: uuid("lead_id").references(() => salesLeads.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("promo_codes_code").on(t.code), index("promo_codes_campaign").on(t.campaignId)],
);

/** Einlösungen: je Praxis höchstens EINE (unique), unveränderbar (Trigger, 0040); Obergrenze je Code per Trigger. */
export const promoRedemptions = pgTable(
  "promo_redemptions",
  {
    id: id(),
    codeId: uuid("code_id")
      .notNull()
      .references(() => promoCodes.id, { onDelete: "restrict" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    redeemedBy: uuid("redeemed_by").references(() => users.id, { onDelete: "set null" }),
    /** signup | abo */
    via: text("via").notNull(),
    /** Tarif vor dem Einlösen (z. B. „free“: nach Ablauf automatisch zurück in den kostenlosen Tarif) */
    previousPlan: text("previous_plan"),
    trialEndsBefore: timestamp("trial_ends_before", { withTimezone: true }),
    trialEndsAfter: timestamp("trial_ends_after", { withTimezone: true }).notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("promo_redemptions_org").on(t.organizationId), index("promo_redemptions_code").on(t.codeId)],
);
