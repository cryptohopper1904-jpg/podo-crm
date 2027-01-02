"use server";

import { errorForLog, safeWarnings } from "@/lib/import/uebernahme/preview-safety";
import { stripControl } from "@/lib/import/uebernahme/text";
import { assertPatientCapacity, PatientLimitError } from "@/server/patient-limit";
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { eq, max, sql } from "drizzle-orm";
import { withOrg, type Tx } from "@/db";
import { patients } from "@/db/schema";
import { parseDoctolibPatientsCsv } from "@/integrations/doctolib/csv";
import { doctolibPatientValues } from "@/integrations/doctolib/patient-values";
import { audit } from "@/lib/audit";
import { signPreviewToken, verifyPreviewToken } from "@/lib/preview-token";
import { requireAuth } from "@/lib/auth/session";
import { selectNewDoctolibPatients, type KnownPatient } from "@/lib/import/doctolib-dedupe";
import { parseWorkbook } from "@/lib/import/excel/parse";
import { xlsxPrecheck } from "@/lib/import/uebernahme/detect";
import { persistImport } from "@/lib/import/excel/persist";
import type { ImportReport } from "@/lib/import/excel/types";

/**
 * Die hochgeladene Datei wird ausschließlich im Arbeitsspeicher verarbeitet und NIE auf die Platte geschrieben.
 * Ablauf: „Prüfen“ (Vorschau + Prüfsumme) → „Import ausführen“ mit derselben Datei (Prüfsumme muss passen).
 */
export type ExcelImportState =
  | {
      error?: string;
      ok?: string;
      /** server-signiert (HMAC), an Datei/Praxis/Benutzer/Art gebunden, 15 Min. gültig */
      previewToken?: string;
      fileName?: string;
      preview?: {
        counts: ImportReport["counts"];
        warnings: ImportReport["warnings"];
        warningsTotal: number;
        duplicates: ImportReport["duplicates"];
        collectiveParts: number;
        creditedReceipts: number;
        invoicesTotalCents: number;
      };
      result?: { patients: number; services: number; vouchers: number; invoices: number; payments: number; appointments: number; fixedCosts: number; renumbered: number; sequences: string[]; warnings: string[] };
    }
  | undefined;

const MAX_BYTES = 20 * 1024 * 1024;

async function readUpload(form: FormData, exts: string[]): Promise<{ data: Uint8Array; name: string; hash: string } | { error: string }> {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Bitte eine Datei auswählen." };
  if (file.size > MAX_BYTES) return { error: "Datei ist größer als 20 MB." };
  if (!exts.some((e) => file.name.toLowerCase().endsWith(e))) return { error: `Bitte eine ${exts.join("/")}-Datei hochladen.` };
  const data = new Uint8Array(await file.arrayBuffer());
  return { data, name: file.name, hash: createHash("sha256").update(data).digest("hex") };
}

export async function excelImportAction(_: ExcelImportState, form: FormData): Promise<ExcelImportState> {
  const auth = await requireAuth("import.run");
  const org = auth.organization.id;
  const up = await readUpload(form, [".xlsx"]);
  if ("error" in up) return { error: up.error };
  // vor exceljs mit dem eigenen, begrenzten Entpacker prüfen (ZIP-Bombe, Makros) – wie im Übernahme-Assistenten
  const rejected = xlsxPrecheck(up.data);
  if (rejected) return { error: rejected };
  const result = await parseWorkbook(up.data);
  const intent = form.get("intent");

  if (intent !== "run") {
    await audit({ organizationId: org, userId: auth.user.id, action: "import.excel.preview", meta: { sha256: up.hash } });
    return {
      previewToken: signPreviewToken({ hash: up.hash, organizationId: org, userId: auth.user.id, type: "excel" }),
      fileName: up.name,
      preview: {
        counts: result.report.counts,
        // gekürzt und maskiert wie im Übernahme-Assistenten (R3-9)
        warnings: safeWarnings(result.report.warnings),
        warningsTotal: result.report.warnings.length,
        duplicates: result.report.duplicates,
        collectiveParts: result.report.collectiveParts,
        creditedReceipts: result.report.creditedReceipts ?? 0,
        // Sammelrechnungen mit angerechneten Quittungen enthalten deren Betrag noch einmal
        invoicesTotalCents: result.invoices.reduce((a, i) => a + (i.creditedNumbers?.length ? 0 : i.totalCents), 0),
      },
    };
  }

  if (!verifyPreviewToken(String(form.get("previewToken") ?? ""), { hash: up.hash, organizationId: org, userId: auth.user.id, type: "excel" })) {
    return { error: "Bitte zuerst genau diese Datei prüfen (Vorschau, max. 15 Minuten gültig), dann importieren." };
  }
  if (result.patients.length + result.services.length + result.invoices.length === 0) return { error: "Keine importierbaren Daten gefunden." };
  try {
    const s = await withOrg(org, (tx) => persistImport(tx, org, result, auth.user.id));
    await audit({
      organizationId: org,
      userId: auth.user.id,
      action: "import.excel.run",
      meta: { sha256: up.hash, patients: s.patients, invoices: s.invoices, services: s.services, vouchers: s.vouchers },
    });
    revalidatePath("/kunden");
    revalidatePath("/kalender");
    revalidatePath("/rechnungen");
    return {
      ok: "Import abgeschlossen.",
      result: {
        patients: s.patients,
        services: s.services,
        vouchers: s.vouchers,
        invoices: s.invoices,
        payments: s.payments,
        appointments: s.appointments,
        fixedCosts: s.fixedCosts,
        renumbered: s.renumberedPatients.length,
        sequences: s.sequences.map((q) => `${q.key} ${q.year}: weiter ab ${q.next}`),
        warnings: safeWarnings(s.warnings.slice(0, 100)).map((w) => `${w.sheet}${w.row ? ` Zeile ${w.row}` : ""}: ${w.message}`),
      },
    };
  } catch (e) {
    await audit({ organizationId: org, userId: auth.user.id, action: "import.excel.failed", meta: { sha256: up.hash, error: e instanceof Error ? e.name : "Error" } });
    if (e instanceof PatientLimitError) return { error: `${e.message} Es wurde nichts importiert.` };
    // nur Fehlerart + Code: DB-Fehlermeldungen enthalten die Abfrage samt Klardaten (AppSec A-B2)
    console.error("[import.excel]", errorForLog(e));
    return { error: "Import abgebrochen, es wurde nichts gespeichert. Bitte Datei prüfen oder den Support kontaktieren." };
  }
}

// ───────────── Doctolib-CSV (Patienten) ─────────────
export type DoctolibImportState =
  | {
      error?: string;
      ok?: string;
      previewToken?: string;
      preview?: { total: number; existing: number; issues: { row: number; message: string }[]; sample: string[] };
    }
  | undefined;

function decodeCsv(data: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8").decode(data);
  // Steuerzeichen (NUL …) entfernen – Postgres lehnt NUL ab (AppSec A-B2)
  return stripControl(utf8.includes("�") ? new TextDecoder("windows-1252").decode(data) : utf8);
}

/** Bestand für den Abgleich: Doctolib-ID, Name, Geburtsdatum, „Kontaktdaten gelöscht“ (src/lib/import/doctolib-dedupe.ts) */
function knownPatients(tx: Tx, org: string): Promise<KnownPatient[]> {
  return tx
    .select({
      doctolibId: sql<string | null>`${patients.externalIds}->>'doctolib'`,
      firstName: patients.firstName,
      lastName: patients.lastName,
      birthDate: patients.birthDate,
      erased: sql<boolean>`${patients.contactErasedAt} is not null`,
    })
    .from(patients)
    .where(eq(patients.organizationId, org));
}

export async function doctolibImportAction(_: DoctolibImportState, form: FormData): Promise<DoctolibImportState> {
  const auth = await requireAuth("import.run");
  const org = auth.organization.id;
  const up = await readUpload(form, [".csv", ".txt"]);
  if ("error" in up) return { error: up.error };
  const { patients: drafts, issues } = parseDoctolibPatientsCsv(decodeCsv(up.data));
  // Abgleich mit dem Bestand: Doctolib-ID, sonst Name + Geburtsdatum wie im Excel-Weg (Logik-Review L-5)
  const { fresh } = selectNewDoctolibPatients(drafts, await withOrg(org, (tx) => knownPatients(tx, org)));

  if (form.get("intent") !== "run") {
    await audit({ organizationId: org, userId: auth.user.id, action: "import.doctolib.preview", meta: { sha256: up.hash, total: drafts.length } });
    return {
      previewToken: signPreviewToken({ hash: up.hash, organizationId: org, userId: auth.user.id, type: "doctolib" }),
      preview: {
        total: drafts.length,
        existing: drafts.length - fresh.length,
        issues: safeWarnings(issues),
        sample: fresh.slice(0, 8).map((d) => [d.firstName, d.lastName].filter(Boolean).join(" ")),
      },
    };
  }
  if (!verifyPreviewToken(String(form.get("previewToken") ?? ""), { hash: up.hash, organizationId: org, userId: auth.user.id, type: "doctolib" })) {
    return { error: "Bitte zuerst genau diese Datei prüfen (Vorschau, max. 15 Minuten gültig), dann importieren." };
  }
  if (fresh.length === 0) return { ok: "Keine neuen Patient:innen in der Datei." };
  let created = 0;
  try {
    created = await withOrg(org, async (tx) => {
      // Patientennummern konkurrenzsicher vergeben (gleicher Lock wie bei Neuanlage/Online-Buchung)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"pnum:" + org}))`);
      // Unter dem Lock erneut gegen den Bestand prüfen (Doctolib-ID, Name + Geburtsdatum)
      const todo = selectNewDoctolibPatients(drafts, await knownPatients(tx, org)).fresh;
      await assertPatientCapacity(tx, org, todo.length);
      const [r] = await tx.select({ n: max(patients.number) }).from(patients).where(eq(patients.organizationId, org));
      let next = (r?.n ?? 0) + 1;
      for (let i = 0; i < todo.length; i += 500) {
        await tx.insert(patients).values(todo.slice(i, i + 500).map((d) => ({ ...doctolibPatientValues(d), organizationId: org, number: next++ })));
      }
      return todo.length;
    });
  } catch (e) {
    if (e instanceof PatientLimitError) return { error: `${e.message} Es wurde nichts importiert.` };
    // nur Fehlerart + Code: DB-Fehlermeldungen enthalten die Abfrage samt Klardaten (AppSec A-B2)
    console.error("[import.doctolib]", errorForLog(e));
    return { error: "Import abgebrochen, es wurde nichts gespeichert." };
  }
  await audit({ organizationId: org, userId: auth.user.id, action: "import.doctolib.run", meta: { sha256: up.hash, created } });
  revalidatePath("/kunden");
  return { ok: `${created} Patient:innen importiert${drafts.length - created ? `, ${drafts.length - created} bereits vorhanden übersprungen` : ""}.` };
}
