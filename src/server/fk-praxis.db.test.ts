/**
 * Fremdschlüssel nur innerhalb derselben Praxis (Migration *_fk_praxis_abgleich, Trigger podo_fk_same_org; AppSec-Befund
 * „fremde patientId“) gegen eine echte DB (App-Rolle, RLS aktiv, erfundene Daten): Trigger je abgesicherter Spalte
 * (fremd abgelehnt, eigen erlaubt), Vollständigkeit gegenüber allen Fremdschlüsseln zwischen Praxis-Tabellen,
 * UPDATE-Verhalten/Altbestand (auch ON DELETE SET NULL über die Praxisgrenze), Index-Nutzung des Lookups (Excel-Import),
 * App-Prüfung in Terminanlage und Einwilligung, Migration mit Nicht-Superuser-Owner (zweimal, idempotent).
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { persistImport } from "@/lib/import/excel/persist";
import type { ImportResult } from "@/lib/import/excel/types";
import { fixtures, TEST_DB } from "./__tests__/db-fixtures";

const ownerUrlFrom = (url: string) => url.replace(/\/\/[^:@/]+(:[^@/]*)?@/, "//podo_owner:podo_owner@");
const DRIZZLE = path.join(__dirname, "../../drizzle");
/** Migration dieses Triggers – über den Namen gefunden, nicht über die Nummer (die ändert sich beim Einsortieren) */
const MIGRATION_SUFFIX = "_fk_praxis_abgleich";
const FOREIGN = /gehört nicht zu dieser Praxis/;

type World = Record<string, string>;
/** `key`: Schlüssel der World für den getesteten Verweis, falls nicht der Standard der Zieltabelle (KEY) – z. B. eine abgerechnete Verordnung */
type Case = { table: string; col: string; target: string; key?: string; insert: (w: World, ref: string) => [string, unknown[]] };

/** Je abgesicherter Spalte: minimale Zeile, die getestete Spalte zeigt auf `ref`, alle übrigen Verweise auf die eigene Praxis. */
const CASES: Case[] = [
  ...(["patient_id", "location_id", "prescription_id"] as const).map((col) => ({
    table: "appointments",
    col,
    target: col === "patient_id" ? "patients" : col === "location_id" ? "locations" : "prescriptions",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into appointments (organization_id, patient_id, location_id, prescription_id, starts_at, ends_at) values ($1,$2,$3,$4, now(), now() + interval '30 minutes')",
      [w.org, col === "patient_id" ? ref : w.patient, col === "location_id" ? ref : w.location, col === "prescription_id" ? ref : w.prescription],
    ],
  })),
  ...(["appointment_id", "service_id"] as const).map((col) => ({
    table: "appointment_services",
    col,
    target: col === "appointment_id" ? "appointments" : "services",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into appointment_services (organization_id, appointment_id, service_id) values ($1,$2,$3)",
      [w.org, col === "appointment_id" ? ref : w.appointment, col === "service_id" ? ref : w.service],
    ],
  })),
  { table: "consents", col: "patient_id", target: "patients", insert: (w, ref) => ["insert into consents (organization_id, patient_id, type, granted) values ($1,$2,'privacy_notice',true)", [w.org, ref]] },
  { table: "anamneses", col: "patient_id", target: "patients", insert: (w, ref) => ["insert into anamneses (organization_id, patient_id, data) values ($1,$2,'{}')", [w.org, ref]] },
  {
    table: "brace_episodes",
    col: "patient_id",
    target: "patients",
    insert: (w, ref) => ["insert into brace_episodes (organization_id, patient_id, side, toe, started_at) values ($1,$2,'left',1,'2026-01-05')", [w.org, ref]],
  },
  {
    table: "messages",
    col: "patient_id",
    target: "patients",
    insert: (w, ref) => ["insert into messages (organization_id, patient_id, channel, direction, body) values ($1,$2,'email','inbound','Hallo')", [w.org, ref]],
  },
  {
    table: "prescriptions",
    col: "patient_id",
    target: "patients",
    insert: (w, ref) => ["insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units) values ($1,$2,'2026-01-05','DF',6)", [w.org, ref]],
  },
  { table: "tasks", col: "patient_id", target: "patients", insert: (w, ref) => ["insert into tasks (organization_id, patient_id, title) values ($1,$2,'Rückruf')", [w.org, ref]] },
  { table: "waitlist", col: "patient_id", target: "patients", insert: (w, ref) => ["insert into waitlist (organization_id, patient_id) values ($1,$2)", [w.org, ref]] },
  ...(["patient_id", "appointment_id"] as const).map((col) => ({
    table: "patient_links",
    col,
    target: col === "patient_id" ? "patients" : "appointments",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into patient_links (organization_id, patient_id, appointment_id, purpose, token_hash, expires_at) values ($1,$2,$3,'portal',md5(random()::text), now() + interval '1 day')",
      [w.org, col === "patient_id" ? ref : w.patient, col === "appointment_id" ? ref : w.appointment],
    ],
  })),
  ...(["patient_id", "appointment_id"] as const).map((col) => ({
    table: "reminder_log",
    col,
    target: col === "patient_id" ? "patients" : "appointments",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into reminder_log (organization_id, patient_id, appointment_id, kind, channel, status, dedupe_key) values ($1,$2,$3,'reminder','email','sent',md5(random()::text))",
      [w.org, col === "patient_id" ? ref : w.patient, col === "appointment_id" ? ref : w.appointment],
    ],
  })),
  ...(["patient_id", "appointment_id"] as const).map((col) => ({
    table: "voice_calls",
    col,
    target: col === "patient_id" ? "patients" : "appointments",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into voice_calls (organization_id, patient_id, appointment_id, provider, external_id, started_at) values ($1,$2,$3,'mock',md5(random()::text), now())",
      [w.org, col === "patient_id" ? ref : w.patient, col === "appointment_id" ? ref : w.appointment],
    ],
  })),
  {
    table: "calendar_feed_events",
    col: "appointment_id",
    target: "appointments",
    insert: (w, ref) => [
      "insert into calendar_feed_events (organization_id, feed_id, appointment_id, event_key, hash, applied_hash) values ($1,$2,$3,md5(random()::text),'h','h')",
      [w.org, w.feed, ref],
    ],
  },
  ...(["patient_id", "appointment_id", "prescription_id"] as const).map((col) => ({
    table: "treatment_records",
    col,
    target: { patient_id: "patients", appointment_id: "appointments", prescription_id: "prescriptions" }[col],
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into treatment_records (organization_id, patient_id, appointment_id, prescription_id, author_id, treated_at, hash, prev_hash) values ($1,$2,$3,$4,$5, now(), md5(random()::text), md5(random()::text))",
      [w.org, col === "patient_id" ? ref : w.patient, col === "appointment_id" ? ref : w.appointment, col === "prescription_id" ? ref : w.prescription, w.user],
    ],
  })),
  {
    table: "record_addenda",
    col: "record_id",
    target: "treatment_records",
    insert: (w, ref) => ["insert into record_addenda (organization_id, record_id, author_id, text, hash) values ($1,$2,$3,'Nachtrag',md5(random()::text))", [w.org, ref, w.user]],
  },
  ...(["patient_id", "record_id", "brace_episode_id"] as const).map((col) => ({
    table: "media",
    col,
    target: { patient_id: "patients", record_id: "treatment_records", brace_episode_id: "brace_episodes" }[col],
    insert: (w: World, ref: string): [string, unknown[]] => [
      `insert into media (organization_id, patient_id, record_id, brace_episode_id, kind, purpose, storage_key, mime, size_bytes, sha256, uploaded_by)
       values ($1,$2,$3,$4,'photo','finding',$6,'image/jpeg',4,repeat('a',64),$5)`,
      [w.org, col === "patient_id" ? ref : w.patient, col === "record_id" ? ref : w.record, col === "brace_episode_id" ? ref : w.brace, w.user, `${w.org}/${randomUUID()}.bin`],
    ],
  })),
  ...(["patient_id", "billing_contact_id"] as const).map((col) => ({
    table: "invoices",
    col,
    target: col === "patient_id" ? "patients" : "billing_contacts",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into invoices (organization_id, patient_id, billing_contact_id, status) values ($1,$2,$3,'draft')",
      [w.org, col === "patient_id" ? ref : w.patient, col === "billing_contact_id" ? ref : w.contact],
    ],
  })),
  // Zuzahlungsquittung (GKV Paket B): Verordnung nur aus derselben Praxis
  {
    table: "invoices",
    col: "prescription_id",
    target: "prescriptions",
    insert: (w, ref) => ["insert into invoices (organization_id, patient_id, kind, prescription_id, status) values ($1,$2,'copayment',$3,'draft')", [w.org, w.patient, ref]],
  },
  // Therapiebericht und Vermerk „Folgeverordnung angefordert“ (GKV Paket B Teil 2)
  ...(["prescription_id", "patient_id"] as const).flatMap((col) => [
    {
      table: "therapy_reports",
      col,
      target: col === "prescription_id" ? "prescriptions" : "patients",
      insert: (w: World, ref: string): [string, unknown[]] => [
        "insert into therapy_reports (organization_id, prescription_id, patient_id, report_date, findings, created_by) values ($1,$2,$3,'2026-01-20','Befund',$4)",
        [w.org, col === "prescription_id" ? ref : w.prescription, col === "patient_id" ? ref : w.patient, w.user],
      ],
    },
    {
      table: "follow_up_requests",
      col,
      target: col === "prescription_id" ? "prescriptions" : "patients",
      insert: (w: World, ref: string): [string, unknown[]] => [
        "insert into follow_up_requests (organization_id, prescription_id, patient_id, requested_on, created_by) values ($1,$2,$3,'2026-01-20',$4)",
        [w.org, col === "prescription_id" ? ref : w.prescription, col === "patient_id" ? ref : w.patient, w.user],
      ],
    },
  ]),
  // Absetzung und Korrekturvermerk (GKV Paket C): nur zu abgerechneten Verordnungen (World: „billed“)
  ...(["prescription_id", "patient_id", "billing_batch_id"] as const).map((col) => ({
    table: "gkv_deductions",
    col,
    target: { prescription_id: "prescriptions", patient_id: "patients", billing_batch_id: "billing_batches" }[col],
    key: col === "prescription_id" ? "billed" : undefined,
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into gkv_deductions (organization_id, prescription_id, patient_id, billing_batch_id, amount_cents, reason, deducted_on, created_by) values ($1,$2,$3,$4,500,'Unterschrift fehlt','2026-02-01',$5)",
      [w.org, col === "prescription_id" ? ref : w.billed, col === "patient_id" ? ref : w.patient, col === "billing_batch_id" ? ref : w.batch, w.user],
    ],
  })),
  // Absetzung aus einer Rückmeldung (GKV Paket E): Auszahlung desselben Laufs
  {
    table: "gkv_deductions",
    col: "payout_id",
    target: "billing_batch_payouts",
    // nur eingelesene Rückmeldungen tragen Absetzungen (source = import, AppSec N1)
    key: "importPayout",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into gkv_deductions (organization_id, prescription_id, patient_id, billing_batch_id, amount_cents, reason, deducted_on, created_by, payout_id) values ($1,$2,$3,$4,500,'Rückmeldung','2026-02-01',$5,$6)",
      [w.org, w.billed, w.patient, w.batch, w.user, ref],
    ],
  },
  // Archiv des Übergabepakets und Auszahlungen (GKV Paket E): nur zu Läufen der Praxis (World-Lauf ist übergeben)
  {
    table: "billing_batch_exports",
    col: "billing_batch_id",
    target: "billing_batches",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into billing_batch_exports (organization_id, billing_batch_id, kind, storage_key, sha256, size_bytes, filename, schema_version, prescription_count, created_by) values ($1,$2,'handover_zip',$3,repeat('a',64),1,'x.zip','podohero-abrechnung/1',1,$4)",
      [w.org, ref, `${w.org}/2026/01/x.bin`, w.user],
    ],
  },
  {
    table: "billing_batch_payouts",
    col: "reverses_payout_id",
    target: "billing_batch_payouts",
    // Storno (Gegenbuchung) der World-Auszahlung (100 Cent, von Hand)
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into billing_batch_payouts (organization_id, billing_batch_id, amount_cents, paid_at, source, reverses_payout_id, reason, created_by) values ($1,$2,-100,'2026-02-02','reversal',$3,'Fehleingabe',$4)",
      [w.org, w.batch, ref, w.user],
    ],
  },
  {
    table: "billing_batch_payouts",
    col: "billing_batch_id",
    target: "billing_batches",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into billing_batch_payouts (organization_id, billing_batch_id, amount_cents, paid_at, source, created_by) values ($1,$2,100,'2026-02-01','manual',$3)",
      [w.org, ref, w.user],
    ],
  },
  ...(["prescription_id", "patient_id", "deduction_id", "original_batch_id", "resolved_batch_id"] as const).map((col) => ({
    table: "prescription_corrections",
    col,
    target: { prescription_id: "prescriptions", patient_id: "patients", deduction_id: "gkv_deductions", original_batch_id: "billing_batches", resolved_batch_id: "billing_batches" }[col],
    key: col === "prescription_id" ? "billed" : undefined,
    // resolved_batch_id setzt die App nur beim Abschließen; der Verweis wird hier beim INSERT (offener Vermerk) geprüft
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into prescription_corrections (organization_id, prescription_id, patient_id, deduction_id, original_batch_id, resolved_batch_id, reason, created_by) values ($1,$2,$3,$4,$5,$6,'ICD korrigieren',$7)",
      [
        w.org,
        col === "prescription_id" ? ref : w.billed,
        col === "patient_id" ? ref : w.patient,
        col === "deduction_id" ? ref : w.deduction,
        col === "original_batch_id" ? ref : w.batch,
        col === "resolved_batch_id" ? ref : null,
        w.user,
      ],
    ],
  })),
  // Nachträgliche Zuordnung Behandlung → Verordnung (0079)
  ...(["record_id", "patient_id", "prescription_id"] as const).map((col) => ({
    table: "record_prescription_links",
    col,
    ...(col === "record_id" ? { key: "openRecord" } : {}),
    target: { record_id: "treatment_records", patient_id: "patients", prescription_id: "prescriptions" }[col],
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into record_prescription_links (organization_id, record_id, patient_id, prescription_id, note, created_by) values ($1,$2,$3,$4,'vergessen',$5)",
      [w.org, col === "record_id" ? ref : w.openRecord, col === "patient_id" ? ref : w.patient, col === "prescription_id" ? ref : w.prescription, w.user],
    ],
  })),
  // Änderungsvermerk der Verordnung (0079)
  ...(["prescription_id", "patient_id"] as const).map((col) => ({
    table: "prescription_changes",
    col,
    target: { prescription_id: "prescriptions", patient_id: "patients" }[col],
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into prescription_changes (organization_id, prescription_id, patient_id, kind, note, created_by) values ($1,$2,$3,'cancel','doppelt erfasst',$4)",
      [w.org, col === "prescription_id" ? ref : w.prescription, col === "patient_id" ? ref : w.patient, w.user],
    ],
  })),
  // Unterschrift je Behandlung (GKV Paket B)
  ...(["record_id", "patient_id", "prescription_id"] as const).map((col) => ({
    table: "treatment_signatures",
    col,
    target: { record_id: "treatment_records", patient_id: "patients", prescription_id: "prescriptions" }[col],
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into treatment_signatures (organization_id, record_id, patient_id, prescription_id, kind, created_by) values ($1,$2,$3,$4,'paper',$5)",
      [w.org, col === "record_id" ? ref : w.record, col === "patient_id" ? ref : w.patient, col === "prescription_id" ? ref : w.prescription, w.user],
    ],
  })),
  ...(["invoice_id", "service_id", "treatment_record_id"] as const).map((col) => ({
    table: "invoice_lines",
    col,
    target: { invoice_id: "invoices", service_id: "services", treatment_record_id: "treatment_records" }[col],
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into invoice_lines (organization_id, invoice_id, service_id, treatment_record_id, description, unit_price_cents, total_cents, vat_rate, position) values ($1,$2,$3,$4,'Behandlung',6500,6500,0,1)",
      [w.org, col === "invoice_id" ? ref : w.invoice, col === "service_id" ? ref : w.service, col === "treatment_record_id" ? ref : w.record],
    ],
  })),
  ...(["care_home_id", "billing_contact_id"] as const).map((col) => ({
    table: "patients",
    col,
    target: "billing_contacts",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into patients (organization_id, number, last_name, care_home_id, billing_contact_id) values ($1,(select coalesce(max(number),0)+1 from patients where organization_id = $1),'Muster',$2,$3)",
      [w.org, col === "care_home_id" ? ref : w.contact, col === "billing_contact_id" ? ref : w.contact],
    ],
  })),
  // Gutscheinverkauf: Beleg des Verkaufs (Migration 0077)
  {
    table: "vouchers",
    col: "sold_invoice_id",
    target: "invoices",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into vouchers (organization_id, code, issued_at, valid_until, amount_cents, origin, sold_invoice_id) values ($1, md5(random()::text), '2026-01-05', '2030-01-05', 5000, 'sold', $2)",
      [w.org, ref],
    ],
  },
  ...(["invoice_id", "voucher_id"] as const).map((col) => ({
    table: "payments",
    col,
    target: col === "invoice_id" ? "invoices" : "vouchers",
    insert: (w: World, ref: string): [string, unknown[]] => [
      "insert into payments (organization_id, invoice_id, voucher_id, method, amount_cents) values ($1,$2,$3,'voucher',100)",
      [w.org, col === "invoice_id" ? ref : w.invoice, col === "voucher_id" ? ref : w.voucher],
    ],
  })),
  {
    table: "device_events",
    col: "device_id",
    target: "devices",
    insert: (w, ref) => ["insert into device_events (organization_id, device_id, kind, occurred_at) values ($1,$2,'wartung','2026-01-05')", [w.org, ref]],
  },
];

/**
 * Fremdschlüssel zwischen Praxis-Tabellen, die schon vor podo_fk_same_org ein eigener Trigger auf dieselbe Praxis prüft
 * (Migrationen 0015/0017/0022/0024/0026/0036/0034/0049). Neue Fremdschlüssel müssen hier oder in einen
 * podo_fk_same_org-Trigger (neue Migration) – sonst schlägt der Vollständigkeitstest fehl.
 */
const OTHER_GUARDS = [
  "calendar_feed_events.feed_id",
  "cash_closing_registrations.cash_closing_id",
  "cash_movements.cash_closing_id",
  "document_archive.invoice_id",
  "document_archive.payment_receipt_id",
  "fiscal_transactions.payment_id",
  "invoice_credits.credited_invoice_id",
  "invoice_credits.invoice_id",
  "invoice_dunnings.invoice_id",
  "invoice_lines.appointment_id",
  "invoice_lines.product_id",
  "payment_receipts.invoice_id",
  "payment_receipts.payment_id",
  "payments.cash_closing_id",
  "products.supplier_id",
  // Trigger services_default_category (Migration *_leistungs_kategorien): Kategorie muss zur Praxis der Leistung gehören
  "services.category_id",
  "stock_movements.invoice_id",
  "stock_movements.product_id",
  "stock_movements.supplier_id",
  "trip_corrections.trip_id",
];

async function pgCode(p: Promise<unknown>): Promise<{ code?: string; message: string } | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as { code?: string; message: string };
  }
}

(TEST_DB ? describe : describe.skip)("Fremdschlüssel nur innerhalb der Praxis (DB, Trigger podo_fk_same_org)", () => {
  const f = fixtures(TEST_DB!);
  const ownerUrl = process.env.TEST_OWNER_DATABASE_URL ?? ownerUrlFrom(TEST_DB ?? "");
  const owner = new Pool({ connectionString: ownerUrl, max: 1 });
  let ap: typeof import("./appointments");
  let cons: typeof import("./consents");
  let route: typeof import("./patient-route");

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    ap = await import("./appointments");
    cons = await import("./consents");
    route = await import("./patient-route");
  });
  afterAll(async () => {
    await f.end();
    await owner.end();
    const { db } = await import("@/db");
    await (db.$client as { end: () => Promise<void> }).end();
  });

  /** Praxis mit je einem Datensatz jeder Zieltabelle */
  async function world(): Promise<World> {
    const org = await f.org();
    const user = await f.user();
    await f.pool.query("insert into memberships (organization_id, user_id, role) values ($1,$2,'owner')", [org, user]);
    const patient = await f.patient(org);
    return f.asOrg(org, async (c) => {
      const id = async (sql: string, params: unknown[]) => (await c.query(sql, params)).rows[0].id as string;
      const location = await id("insert into locations (organization_id, name) values ($1,'Praxis') returning id", [org]);
      const service = await id("insert into services (organization_id, code, name, price_cents) values ($1,'PB','Podologische Behandlung',6500) returning id", [org]);
      const contact = await id("insert into billing_contacts (organization_id, kind, name) values ($1,'care_home','Haus am See') returning id", [org]);
      const appointment = await id("insert into appointments (organization_id, patient_id, starts_at, ends_at) values ($1,$2, now(), now() + interval '30 minutes') returning id", [
        org,
        patient,
      ]);
      const invoice = await id("insert into invoices (organization_id, patient_id, status) values ($1,$2,'draft') returning id", [org, patient]);
      const prescription = await id(
        "insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units) values ($1,$2,'2026-01-05','DF',6) returning id",
        [org, patient],
      );
      // Behandlung auf Verordnung (Unterschrift je Behandlung, Migration *_gkv_paket_b: Eintrag und Verordnung passen zusammen)
      const record = await id(
        "insert into treatment_records (organization_id, patient_id, author_id, treated_at, hash, prescription_id) values ($1,$2,$3, now(), md5(random()::text), $4) returning id",
        [org, patient, user, prescription],
      );
      // ohne Verordnung gespeicherte Behandlung (nachträgliche Zuordnung, 0079)
      const openRecord = await id("insert into treatment_records (organization_id, patient_id, author_id, treated_at, hash, prev_hash) values ($1,$2,$3, now(), md5(random()::text), md5(random()::text)) returning id", [org, patient, user]);
      const brace = await id("insert into brace_episodes (organization_id, patient_id, side, toe, started_at) values ($1,$2,'left',1,'2026-01-05') returning id", [org, patient]);
      const voucher = await id(
        "insert into vouchers (organization_id, code, issued_at, valid_until, amount_cents) values ($1, md5(random()::text), '2026-01-05', '2030-01-05', 5000) returning id",
        [org],
      );
      const device = await id("insert into devices (organization_id, name) values ($1,'Autoklav') returning id", [org]);
      const feed = await id(
        "insert into calendar_feeds (organization_id, label, url_enc, url_hint, therapist_id, source) values ($1,'Doctolib','x','calendar.example.org/…',$2,'doctolib') returning id",
        [org, user],
      );
      // GKV Paket C: Abrechnungslauf, abgerechnete Verordnung, Absetzung (Lauf = Summe seiner Verordnungen, Prüfung beim
      // Commit seit 0067: eine Verordnung ohne Beträge → Summen 0)
      const batch = await id("insert into billing_batches (organization_id, prescription_count, total_cents, copayment_total_cents, remedy_total_cents) values ($1, 1, 0, 0, 0) returning id", [org]);
      const billed = await id(
        "insert into prescriptions (organization_id, patient_id, issued_at, diagnosis_group, units, status, billed_at, billing_batch_id) values ($1,$2,'2026-01-05','DF',6,'billed',now(),$3) returning id",
        [org, patient, batch],
      );
      const deduction = await id(
        "insert into gkv_deductions (organization_id, prescription_id, patient_id, billing_batch_id, amount_cents, reason, deducted_on, created_by) values ($1,$2,$3,$4,500,'Unterschrift fehlt','2026-02-01',$5) returning id",
        [org, billed, patient, batch, user],
      );
      // GKV Paket E: Lauf übergeben (Auszahlungen nur zu übergebenen Läufen), eine Auszahlung
      await c.query("update billing_batches set exported_at = now(), status = 'exported' where id = $1", [batch]);
      const payout = await id("insert into billing_batch_payouts (organization_id, billing_batch_id, amount_cents, paid_at, source, created_by) values ($1,$2,100,'2026-02-01','manual',$3) returning id", [
        org,
        batch,
        user,
      ]);
      const importPayout = await id(
        "insert into billing_batch_payouts (organization_id, billing_batch_id, amount_cents, paid_at, source, source_sha256, storage_key, created_by) values ($1,$2,100,'2026-02-01','import',md5(random()::text) || md5(random()::text),$3,$4) returning id",
        [org, batch, `${org}/2026/02/r.bin`, user],
      );
      return { org, user, patient, location, service, contact, appointment, invoice, prescription, record, openRecord, brace, voucher, device, feed, batch, billed, deduction, payout, importPayout };
    });
  }
  /** Einfügen im Praxis-Kontext und immer zurückrollen (keine Nebenwirkungen wie eindeutige aktive Links) – Fehler oder null */
  async function tryInsert(org: string, sql: string, params: unknown[]) {
    const c = await f.pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.org_id', $1, true)", [org]);
      return await pgCode(c.query(sql, params));
    } finally {
      await c.query("rollback");
      c.release();
    }
  }
  /** Schlüssel der World je Zieltabelle */
  const KEY: Record<string, string> = {
    patients: "patient",
    locations: "location",
    services: "service",
    billing_contacts: "contact",
    appointments: "appointment",
    invoices: "invoice",
    prescriptions: "prescription",
    treatment_records: "record",
    brace_episodes: "brace",
    vouchers: "voucher",
    devices: "device",
    billing_batches: "batch",
    billing_batch_payouts: "payout",
    gkv_deductions: "deduction",
  };

  it("jede abgesicherte Spalte: Verweis in eine fremde Praxis abgelehnt (23503), eigener erlaubt", async () => {
    const a = await world();
    const b = await world();
    for (const c of CASES) {
      const label = `${c.table}.${c.col}`;
      const foreign = b[c.key ?? KEY[c.target]];
      expect(foreign, label).toBeTruthy();
      const err = await tryInsert(a.org, ...c.insert(a, foreign));
      expect(err?.code, `${label}: fremd`).toBe("23503");
      expect(err?.message, label).toMatch(FOREIGN);
      // eigener Verweis funktioniert (gleiche Zeile, nur die getestete Spalte auf die eigene Praxis)
      const ok = await tryInsert(a.org, ...c.insert(a, a[c.key ?? KEY[c.target]]));
      expect(ok, `${label}: eigen`).toBeNull();
    }
  }, 60_000);

  it("Vollständigkeit: Testfälle = Trigger-Argumente; jeder Fremdschlüssel zwischen Praxis-Tabellen ist abgesichert", async () => {
    const trig = await owner.query(`select tgrelid::regclass::text as src, encode(tgargs, 'escape') as raw
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid where p.proname = 'podo_fk_same_org' and not t.tgisinternal`);
    const covered: string[] = [];
    for (const r of trig.rows as { src: string; raw: string }[]) {
      const args = r.raw.replace(/\\000$/, "").split("\\000");
      for (let i = 0; i + 1 < args.length; i += 2) covered.push(`${r.src}.${args[i]}→${args[i + 1]}`);
    }
    expect(covered.sort()).toEqual(CASES.map((c) => `${c.table}.${c.col}→${c.target}`).sort());

    const fks = await owner.query(`select c.conrelid::regclass::text as src, a.attname as col
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace and a.attname <> 'organization_id'
        and exists (select 1 from pg_attribute x where x.attrelid = c.conrelid and x.attname = 'organization_id')
        and exists (select 1 from pg_attribute x where x.attrelid = c.confrelid and x.attname = 'organization_id')`);
    const mine = new Set(CASES.map((c) => `${c.table}.${c.col}`));
    const missing = (fks.rows as { src: string; col: string }[]).map((r) => `${r.src}.${r.col}`).filter((k) => !mine.has(k) && !OTHER_GUARDS.includes(k));
    expect(missing).toEqual([]);
  });

  it("UPDATE: Wechsel auf fremde Patient:in abgelehnt; Kontext app.org_id des Aufrufers bleibt erhalten", async () => {
    const a = await world();
    const b = await world();
    const err = await pgCode(f.asOrg(a.org, (c) => c.query("update appointments set patient_id = $2 where id = $1", [a.appointment, b.patient])));
    expect(err?.code).toBe("23503");
    expect(err?.message).toMatch(/Patient:in gehört nicht zu dieser Praxis/);
    // eigene Person: erlaubt; danach steht app.org_id weiter auf der eigenen Praxis
    const setting = await f.asOrg(a.org, async (c) => {
      await c.query("update appointments set patient_id = $2 where id = $1", [a.appointment, a.patient]);
      await c.query("insert into consents (organization_id, patient_id, type, granted) values ($1,$2,'marketing',true)", [a.org, a.patient]);
      return (await c.query("select current_setting('app.org_id', true) as v")).rows[0].v as string;
    });
    expect(setting).toBe(a.org);
    // ohne Org-Kontext (z. B. Owner-Wartung als Superuser): Prüfung trotzdem anhand der Praxis der Zeile
    const owners = await owner.query("select rolsuper from pg_roles where rolname = current_user");
    if (owners.rows[0]?.rolsuper) {
      const e2 = await pgCode(owner.query("update appointments set patient_id = $2 where id = $1", [a.appointment, b.patient]));
      expect(e2?.code).toBe("23503");
      await owner.query("update appointments set patient_id = null where id = $1", [a.appointment]);
    }
  });

  it("kein Orakel: Zeile für eine fremde Praxis im eigenen Kontext immer gleich abgelehnt (vor jedem Lookup)", async () => {
    const a = await world();
    const b = await world();
    const sql = "insert into consents (organization_id, patient_id, type, granted) values ($1,$2,'privacy_notice',true)";
    // B-Zeile mit B-Person und B-Zeile mit unbekannter Person: dieselbe Antwort – verrät nicht, wem die Person gehört
    const e1 = await tryInsert(a.org, sql, [b.org, b.patient]);
    const e2 = await tryInsert(a.org, sql, [b.org, randomUUID()]);
    expect(e1?.code).toBe("42501");
    expect(e2?.code).toBe("42501");
    // Je nach Reihenfolge/Stand meldet entweder der Trigger (Kontext-Prüfung vor jedem Lookup) oder die RLS-Prüfung
    // (WITH CHECK) – beides ohne Lookup. Exakter Meldungsvergleich war in der CI unzuverlässig. Kernaussage bleibt:
    // kein Zugriff auf die fremde Praxis, und keine Antwort verrät, wem die Person gehört (keine Lookup-Meldung).
    const ohneLookup = /Zeile gehört nicht zur Praxis des aktuellen Kontexts|row-level security/;
    for (const e of [e1, e2]) {
      expect(e?.message).toMatch(ohneLookup);
      expect(e?.message).not.toMatch(/gehört nicht zu dieser Praxis/);
    }
    // Kernaussage „kein Orakel“: beide Wege liefern dieselbe Antwort (eigene Person vs. unbekannte Person)
    expect(e1?.message).toBe(e2?.message);
  });

  it("Altbestand: inkonsistente Zeile bleibt bearbeitbar, solange der Verweis nicht geändert wird", async (ctx) => {
    const su = await owner.query("select rolsuper from pg_roles where rolname = current_user");
    if (!su.rows[0]?.rolsuper) ctx.skip(); // Altbestand nachstellen braucht session_replication_role (Superuser)
    const a = await world();
    const b = await world();
    // Altzeile wie vor dem Trigger: Termin in A zeigt auf Person aus B (Trigger beim Nachstellen aus)
    const c: PoolClient = await owner.connect();
    let legacy: string;
    try {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      legacy = (
        await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at) values ($1,$2, now(), now() + interval '1 hour') returning id", [a.org, b.patient])
      ).rows[0].id;
      await c.query("commit");
    } finally {
      c.release();
    }
    // unabhängige Änderung (Status/Notiz, auch mit patient_id im SET ohne Wertänderung): erlaubt
    expect(await pgCode(f.asOrg(a.org, (cl) => cl.query("update appointments set notes = 'verschoben', status = 'cancelled' where id = $1", [legacy])))).toBeNull();
    expect(await pgCode(f.asOrg(a.org, (cl) => cl.query("update appointments set patient_id = patient_id, notes = 'x' where id = $1", [legacy])))).toBeNull();
    // Korrektur auf die eigene Person: erlaubt
    expect(await pgCode(f.asOrg(a.org, (cl) => cl.query("update appointments set patient_id = $2 where id = $1", [legacy, a.patient])))).toBeNull();
  });

  it("Altbestand: ON DELETE SET NULL über die Praxisgrenze funktioniert (B löscht Person, Alt-Termin in A zeigt darauf)", async (ctx) => {
    const su = await owner.query("select rolsuper from pg_roles where rolname = current_user");
    if (!su.rows[0]?.rolsuper) ctx.skip(); // Altbestand nachstellen braucht session_replication_role (Superuser)
    const a = await world();
    const b = await world();
    const gone = await f.patient(b.org);
    const c: PoolClient = await owner.connect();
    let legacy: string;
    try {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      legacy = (
        await c.query(
          "insert into appointments (organization_id, patient_id, location_id, starts_at, ends_at) values ($1,$2,$3, now(), now() + interval '1 hour') returning id",
          [a.org, gone, a.location],
        )
      ).rows[0].id;
      await c.query("commit");
    } finally {
      c.release();
    }
    // B löscht die eigene Person (über podo_delete_patient – die App-Rolle hat kein DELETE auf patients, 0067); die
    // FK-Aktion setzt patient_id im A-Termin auf NULL – ausgelöst im Kontext von B. Der Trigger braucht dafür keinen
    // Lookup (NULL, Standort unverändert) und lehnt deshalb auch nicht wegen des fremden Kontexts ab.
    expect(await pgCode(f.asOrg(b.org, (cl) => cl.query("select podo_delete_patient($1::uuid)", [gone])))).toBeNull();
    const row = await f.asOrg(a.org, async (cl) => (await cl.query("select patient_id, location_id from appointments where id = $1", [legacy])).rows[0]);
    expect(row).toEqual({ patient_id: null, location_id: a.location });
    // Orakel-Sperre bleibt: sobald ein Lookup nötig wäre, wird eine Zeile der anderen Praxis ohne Lookup abgelehnt
    const e1 = await tryInsert(a.org, "insert into appointments (organization_id, patient_id, starts_at, ends_at) values ($1,$2, now(), now())", [b.org, b.patient]);
    const e2 = await tryInsert(a.org, "insert into appointments (organization_id, patient_id, starts_at, ends_at) values ($1,$2, now(), now())", [b.org, randomUUID()]);
    expect([e1?.code, e2?.code]).toEqual(["42501", "42501"]);
    expect(e1?.message).toBe(e2?.message);
  });

  it("Leistung: Excel-Import – Trigger-Lookups auf Rechnungen laufen über den Index (organization_id, id) (auto_explain)", async (ctx) => {
    const su = await owner.query("select rolsuper from pg_roles where rolname = current_user");
    if (!su.rows[0]?.rolsuper) ctx.skip(); // LOAD 'auto_explain' braucht einen Superuser (TEST_OWNER_DATABASE_URL)
    const a = await world();
    const N = 1000;
    const result: ImportResult = {
      patients: [
        {
          row: 2,
          legacyId: 1,
          salutation: null,
          title: null,
          lastName: "Import",
          firstName: "Ida",
          street: null,
          zip: null,
          city: null,
          route: null,
          birthDate: null,
          phoneMobile: null,
          phoneLandline: null,
          email: null,
          preferredChannel: "none",
          notes: null,
          legacy: { openAmountCents: null, revenueCents: null, treatments: null, lastTreatment: null, status: null },
        },
      ],
      services: [{ row: 2, legacyId: 1, code: "IMP", name: "Behandlung (Import)", priceCents: 6500, vatRate: 0, durationMin: 45 }],
      vouchers: [{ row: 2, legacyId: 1, code: `GS2025-${randomUUID().slice(0, 6)}`, issuedAt: "2025-01-05", validUntil: "2029-01-05", amountCents: 100_000, remainingCents: null, note: null }],
      invoices: Array.from({ length: N }, (_, i) => ({
        row: i + 2,
        legacyId: i + 1,
        number: `R2025-${9000 + i}`,
        issuedAt: "2025-03-01",
        kind: "invoice" as const,
        typeRaw: null,
        patientLegacyId: 1,
        lastName: null,
        firstName: null,
        paymentRaw: null,
        status: "paid" as const,
        voucherLegacyId: null,
        payments: [i % 20 === 0 ? { method: "voucher" as const, amountCents: 100, voucherLegacyId: 1 } : { method: "cash" as const, amountCents: 100 }],
        totalCents: 100,
        netCents: 100,
        vatCents: 0,
        lines: [{ position: 1, serviceCode: "IMP", description: "Behandlung", quantity: 1, factor: 1, unitPriceCents: 100, vatRate: 0, totalCents: 100 }],
        statusReceipt: null,
        statusCollective: null,
        collectedLegacyIds: [],
        collectedNumbers: [],
      })),
      fixedCosts: [],
      report: { counts: {} as ImportResult["report"]["counts"], warnings: [], duplicates: [], skippedEmptyRows: 0, collectiveParts: 0 },
    };
    // eigene Verbindung: LOAD gilt für die ganze Sitzung, sie wird danach verworfen
    const pool = new Pool({ connectionString: ownerUrl, max: 1 });
    const client = await pool.connect();
    const lookups: string[] = [];
    client.on("notice", (n) => {
      // nur die Lookups von podo_fk_same_org (Alias „t“), nicht die von podo_user_in_org (memberships m)
      if (/SELECT t\.id FROM public\.\w+ t WHERE/.test(n.message ?? "")) lookups.push(n.message ?? "");
    });
    let ms = 0;
    try {
      await client.query("load 'auto_explain'");
      const db = drizzle(client, { schema });
      const t0 = performance.now();
      await db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.org_id', ${a.org}, true)`);
        await tx.execute(sql`set local auto_explain.log_min_duration = 0`);
        await tx.execute(sql`set local auto_explain.log_nested_statements = on`);
        await tx.execute(sql`set local auto_explain.log_level = notice`);
        const summary = await persistImport(tx as never, a.org, result, a.user);
        expect(summary).toMatchObject({ invoices: N, invoiceLines: N, payments: N });
        tx.rollback();
      }).catch((e: unknown) => {
        if (!(e instanceof Error && e.message === "Rollback")) throw e;
      });
      ms = performance.now() - t0;
    } finally {
      client.release(true);
      await pool.end();
    }
    console.info(`Excel-Import ${N} Rechnungen (mit auto_explain): ${Math.round(ms)} ms, ${lookups.length} Trigger-Lookups`);
    // je Rechnung mindestens: Patient:in (Rechnung), Rechnung + Leistung (Position), Rechnung (Zahlung)
    expect(lookups.length).toBeGreaterThanOrEqual(4 * N);
    const tableOf = (m: string) => /FROM public\.(\w+) t/.exec(m)?.[1] ?? "?";
    expect([...new Set(lookups.map(tableOf))].sort()).toEqual(["invoices", "patients", "services", "vouchers"]);
    // Formulierung wie der Index: Lookup filtert auf (organization_id, id)
    for (const m of lookups) expect(m).toMatch(/WHERE t\.organization_id = \$1 AND t\.id >= \$2 AND t\.id <= \$2 ORDER BY t\.id LIMIT 1/);
    // Die Rechnungstabelle wächst während des Imports: Sobald sie nicht mehr winzig ist, muss jeder Lookup über
    // invoices_org_id laufen. (Vorher Gleichstand möglich: Bei ein paar Zeilen schätzt der Planer jeden Index auf eine
    // Zeile.) Früher lief er über invoices_org_issued – nur organization_id, dann Filter auf id: je Zeile alle bisherigen
    // Rechnungen der Praxis, quadratisch im Import.
    const invoiceLookups = lookups.filter((m) => tableOf(m) === "invoices");
    const late = invoiceLookups.slice(Math.floor(invoiceLookups.length / 2));
    expect(late.length).toBeGreaterThanOrEqual(N);
    for (const m of late) expect(m).toMatch(/Index Only Scan using invoices_org_id on invoices t/);
  }, 120_000);

  it("Statistik passt nicht (viele kleine Praxen, eine stark gewachsene): Prüfung liest trotzdem nur den einen Beleg", async () => {
    const pool = new Pool({ connectionString: ownerUrl, max: 1 });
    const c = await pool.connect();
    const plans: string[] = [];
    c.on("notice", (n) => {
      if (/FROM public\.invoices t WHERE/.test(n.message ?? "")) plans.push(n.message ?? "");
    });
    try {
      await c.query("load 'auto_explain'");
      await c.query("begin");
      const add = "insert into invoices (organization_id, kind, status, issued_at) select $1::uuid, 'invoice', 'draft', current_date from generate_series(1, 3000)";
      await c.query("with o as (insert into organizations (name, slug) select 'Klein', 'klein-' || gen_random_uuid() from generate_series(1, 3000) returning id) insert into invoices (organization_id, kind, status, issued_at) select id, 'invoice', 'draft', current_date from o");
      await c.query("analyze invoices");
      const org = (await c.query("insert into organizations (name, slug) values ('Neu', 'neu-' || gen_random_uuid()) returning id")).rows[0].id;
      await c.query("select set_config('app.org_id', $1, true)", [org]);
      await c.query(add, [org]);
      const last = (await c.query("select id from invoices where organization_id = $1 order by ctid desc limit 1", [org])).rows[0].id;
      await c.query("set local auto_explain.log_min_duration = 0; set local auto_explain.log_analyze = on; set local auto_explain.log_nested_statements = on; set local auto_explain.log_level = notice");
      await c.query("insert into invoice_lines (organization_id, invoice_id, position, description, quantity, unit_price_cents, vat_rate, total_cents) values ($1,$2,1,'Test',1,100,0,100)", [org, last]);
      expect(plans).toHaveLength(1);
      expect(plans[0]).toMatch(/Index (Only )?Scan using invoices_(org_id|pkey) on invoices t/);
      expect(plans[0]).not.toMatch(/Rows Removed/);
    } finally {
      await c.query("rollback").catch(() => undefined);
      c.release(true);
      await pool.end();
    }
  });

  it("App: Terminanlage mit fremder Patient:in → verständliche Meldung, nichts angelegt; eigene funktioniert", async () => {
    const a = await world();
    const b = await world();
    const input = (patientId: string | null) => ({
      patientId,
      therapistId: a.user,
      occurrences: [new Date("2031-06-02T08:00:00Z")],
      durationMin: 30,
      source: "phone" as const,
      title: "Behandlung",
      notes: null,
      homeVisit: false,
      serviceIds: [],
      allowConflict: true,
    });
    const before = await f.asOrg(a.org, async (c) => (await c.query("select count(*)::int as n from appointments")).rows[0].n as number);
    expect(await ap.createInternalAppointments(a.org, input(b.patient))).toEqual({ ok: false, error: route.PATIENT_NOT_IN_ORG_MSG });
    expect(await ap.createInternalAppointments(a.org, input("kein-uuid"))).toEqual({ ok: false, error: route.PATIENT_NOT_IN_ORG_MSG });
    expect(await f.asOrg(a.org, async (c) => (await c.query("select count(*)::int as n from appointments")).rows[0].n)).toBe(before);
    const ok = await ap.createInternalAppointments(a.org, input(a.patient));
    expect(ok).toMatchObject({ ok: true });
    expect(await ap.createInternalAppointments(a.org, input(null))).toMatchObject({ ok: true });
  });

  it("App: Einwilligung mit fremder Patient:in, unbekannter Art oder unbekanntem Erfassungsweg abgelehnt; eigene gespeichert", async () => {
    const a = await world();
    const b = await world();
    const base = { type: "photo_documentation", granted: true, via: "praxis", recordedBy: a.user };
    expect(await cons.recordConsent(a.org, { ...base, patientId: b.patient })).toEqual({ ok: false, error: route.PATIENT_NOT_IN_ORG_MSG });
    expect(await cons.recordConsent(a.org, { ...base, patientId: "x" })).toEqual({ ok: false, error: route.PATIENT_NOT_IN_ORG_MSG });
    expect(await cons.recordConsent(a.org, { ...base, patientId: a.patient, type: "gibt_es_nicht" })).toEqual({ ok: false, error: "Unbekannte Einwilligung." });
    // „online-anamnese“/„loeschung“ setzen nur die Server-Abläufe selbst – über das Formular nicht vorzutäuschen
    for (const via of ["online-anamnese", "loeschung", ""]) {
      expect(await cons.recordConsent(a.org, { ...base, patientId: a.patient, via })).toEqual({ ok: false, error: "Unbekannter Erfassungsweg." });
    }
    expect(await cons.recordConsent(a.org, { ...base, patientId: a.patient })).toEqual({ ok: true });
    const rows = await f.asOrg(b.org, async (c) => (await c.query("select count(*)::int as n from consents where patient_id = $1", [b.patient])).rows[0].n);
    expect(rows).toBe(0);
    const own = await f.asOrg(a.org, async (c) => (await c.query("select type, granted from consents where patient_id = $1", [a.patient])).rows);
    expect(own).toEqual([{ type: "photo_documentation", granted: true }]);
  });

  it("Migration mit Nicht-Superuser-Owner (FORCE RLS gilt für ihn): läuft, meldet Altbestand, Trigger greift", async (ctx) => {
    const su = await owner.query("select rolsuper from pg_roles where rolname = current_user");
    if (!su.rows[0]?.rolsuper) ctx.skip(); // Rolle/Datenbank anlegen braucht einen Superuser (TEST_OWNER_DATABASE_URL)
    const sfx = Math.random().toString(36).slice(2, 8);
    const role = `podo_ns_${sfx}`;
    const dbName = `podo_ns_${sfx}`;
    const tmp = mkdtempSync(path.join(os.tmpdir(), "podo-mig-"));
    await owner.query(`create role ${role} login password '${role}' nosuperuser nobypassrls`);
    await owner.query(`create database ${dbName} owner ${role}`);
    const u = new URL(ownerUrl);
    u.pathname = `/${dbName}`;
    const suDb = new Pool({ connectionString: u.toString(), max: 1 });
    u.username = role;
    u.password = role;
    const ns = new Pool({ connectionString: u.toString(), max: 1 });
    for (const p of [suDb, ns]) {
      p.on("error", () => {});
      p.on("connect", (c) => c.on("error", () => {}));
    }
    const notices: string[] = [];
    ns.on("connect", (c) => c.on("notice", (n) => notices.push(n.message ?? "")));
    try {
      await suDb.query("create extension if not exists pgcrypto");
      await suDb.query("create extension if not exists pg_trgm");
      await suDb.end();
      const { drizzle } = await import("drizzle-orm/node-postgres");
      const { migrate } = await import("drizzle-orm/node-postgres/migrator");
      // Stand vor dieser Migration: Ordner kopieren, Journal kürzen
      const before = path.join(tmp, "drizzle");
      cpSync(DRIZZLE, before, { recursive: true });
      const journalPath = path.join(before, "meta/_journal.json");
      const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
      const idx = journal.entries.findIndex((e) => e.tag.endsWith(MIGRATION_SUFFIX));
      expect(idx).toBeGreaterThan(0);
      const tag = journal.entries[idx].tag;
      journal.entries = journal.entries.slice(0, idx);
      writeFileSync(journalPath, JSON.stringify(journal));
      await migrate(drizzle(ns), { migrationsFolder: before });
      // Altbestand (vor dem Trigger möglich): Termin in A zeigt auf Person aus B – als Nicht-Superuser je Praxis-Kontext
      const c = await ns.connect();
      let orgA: string;
      let orgB: string;
      let pa: string;
      let pb: string;
      try {
        await c.query("begin");
        orgA = (await c.query("insert into organizations (name, slug) values ('A', $1) returning id", [`a-${sfx}`])).rows[0].id;
        orgB = (await c.query("insert into organizations (name, slug) values ('B', $1) returning id", [`b-${sfx}`])).rows[0].id;
        await c.query("select set_config('app.org_id', $1, true)", [orgB]);
        pb = (await c.query("insert into patients (organization_id, number, last_name) values ($1, 1, 'Fremd') returning id", [orgB])).rows[0].id;
        await c.query("select set_config('app.org_id', $1, true)", [orgA]);
        pa = (await c.query("insert into patients (organization_id, number, last_name) values ($1, 1, 'Eigen') returning id", [orgA])).rows[0].id;
        await c.query("insert into appointments (organization_id, patient_id, starts_at, ends_at) values ($1,$2, now(), now() + interval '1 hour')", [orgA, pb]);
        await c.query("commit");
      } finally {
        c.release();
      }
      notices.length = 0;
      await migrate(drizzle(ns), { migrationsFolder: DRIZZLE });
      expect(notices.join("\n")).toMatch(/1 Zeile\(n\) in appointments\.patient_id verweisen auf patients einer anderen Praxis/);
      // zweiter Lauf derselben Migration (z. B. nach Umnummerierung): idempotent, gleiche Meldung, gleicher Endzustand
      const stmts = readFileSync(path.join(DRIZZLE, `${tag}.sql`), "utf8").split("--> statement-breakpoint");
      notices.length = 0;
      const again = await ns.connect();
      try {
        await again.query("begin");
        for (const st of stmts) await again.query(st);
        await again.query("commit");
      } finally {
        again.release();
      }
      expect(notices.join("\n")).toMatch(/1 Zeile\(n\) in appointments\.patient_id verweisen auf patients einer anderen Praxis/);
      const triggers = (await ns.query("select count(*)::int as n from pg_trigger t join pg_proc p on p.oid = t.tgfoid where p.proname = 'podo_fk_same_org'")).rows[0].n;
      expect(triggers).toBe(new Set(CASES.map((c) => c.table)).size);
      const idxRows = (await ns.query("select tablename from pg_indexes where schemaname = 'public' and indexname like '%\\_org\\_id' and indexdef like 'CREATE UNIQUE INDEX%(organization_id, id)'")).rows;
      expect(idxRows.map((r: { tablename: string }) => r.tablename).sort()).toEqual(Object.keys(KEY).sort());
      const fn = (await ns.query("select pg_get_userbyid(proowner) as owner, prosecdef from pg_proc where proname = 'podo_fk_same_org'")).rows[0];
      expect(fn).toEqual({ owner: role, prosecdef: true });
      // Trigger greift auch hier (Owner unterliegt FORCE RLS; Funktion setzt den Kontext selbst)
      const tryInsert = async (patient: string) => {
        const cl = await ns.connect();
        try {
          await cl.query("begin");
          await cl.query("select set_config('app.org_id', $1, true)", [orgA]);
          await cl.query("insert into consents (organization_id, patient_id, type, granted) values ($1,$2,'privacy_notice',true)", [orgA, patient]);
          await cl.query("commit");
          return null;
        } catch (e) {
          await cl.query("rollback");
          return e as { code?: string; message: string };
        } finally {
          cl.release();
        }
      };
      const err = await tryInsert(pb);
      expect(err?.code).toBe("23503");
      expect(err?.message).toMatch(/Patient:in gehört nicht zu dieser Praxis/);
      expect(await tryInsert(pa)).toBeNull();
      // B löscht die Person aus dem Altbestand: ON DELETE SET NULL am A-Termin geht durch (kein Lookup nötig)
      const del = await ns.connect();
      try {
        await del.query("begin");
        await del.query("select set_config('app.org_id', $1, true)", [orgB]);
        await del.query("delete from patients where id = $1", [pb]);
        await del.query("commit");
      } finally {
        del.release();
      }
      const left = await ns.connect();
      try {
        await left.query("begin");
        await left.query("select set_config('app.org_id', $1, true)", [orgA]);
        expect((await left.query("select count(*)::int as n from appointments where patient_id is null")).rows[0].n).toBe(1);
        await left.query("commit");
      } finally {
        left.release();
      }
    } finally {
      await ns.end();
      rmSync(tmp, { recursive: true, force: true });
      await owner.query(`drop database if exists ${dbName} with (force)`);
      await owner.query(`drop role if exists ${role}`);
    }
  }, 180_000);
});
