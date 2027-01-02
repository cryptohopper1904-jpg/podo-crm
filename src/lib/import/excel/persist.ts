/**
 * Schreibt ein geprüftes ImportResult (parseWorkbook) in die Datenbank.
 *
 * Aufruf innerhalb von withOrg(organizationId, (tx) => persistImport(tx, organizationId, result, userId)),
 * damit RLS greift und alles in EINER Transaktion passiert (bei Fehler: kompletter Rollback).
 *
 * Regeln:
 *  - Patienten: Patientennummer = Legacy-ID aus Excel; bei Kollision (bestehend/doppelt) nächste freie Nummer.
 *  - Leistungen: Upsert über (organization_id, code).
 *  - Gutscheine: neu anlegen; vorhandene Nummern werden nicht überschrieben.
 *  - Rechnungen: mit Legacy-Nummer als „issued“/„partially_paid“/„paid“. Weil der DB-Trigger
 *    invoice_lines_guard Positionen nur bei Entwürfen erlaubt, wird jede Rechnung erst als „draft“
 *    angelegt, dann werden die Positionen eingefügt, danach wird der Status gesetzt.
 *  - Vorhandene Rechnungsnummern werden übersprungen (GoBD: ausgestellte Rechnungen unveränderbar).
 *  - Sammelrechnungs-Teile werden als Positionen in die SR übernommen (keine eigenen Rechnungen),
 *    dafür bleibt `collective_invoice_id` leer. Bezahlte Quittungen (creditedNumbers) bleiben eigene Belege und werden
 *    wie in PodoHero angerechnet (creditPartials): keine zweite Zahlung auf der Sammelrechnung.
 *  - Eine Sammelrechnung und ihre Quittungen kommen nur zusammen: Ist ein Teil schon vorhanden, wird die Gruppe übersprungen.
 *  - Behandlungstage (Rechnungsdatum) neu angelegter Belege werden erledigte Termine mit Platzhalter-Uhrzeit. `visits: false`:
 *    nicht, wenn der Übernahme-Assistent im selben Lauf Termine aus einer anderen Praxissoftware anlegt.
 *  - Nummernkreise werden hinter die höchste Altnummer im CRM-Format gesetzt (ensureSequenceAtLeast).
 *  - Zahlungszeilen nur mit Zahlungsdatum VOR dem Import-Tag (Berliner Datum): eine Altzahlung „heute“ oder in der
 *    Zukunft fiele in einen offenen Kassentag – sie bleibt nur an der Rechnung (paid_cents/Status) vermerkt, mit Hinweis.
 *
 * Mit `skipExisting` (Übernahme-Assistent, wiederholbar): Patient:innen mit bereits vorhandener Legacy-ID
 * (external_ids.legacyExcel) werden nicht erneut angelegt, sondern zugeordnet; Zeilen OHNE Legacy-ID werden über
 * Vorname + Nachname + Geburtsdatum (normalisiert) mit dem Bestand abgeglichen und bei einem Treffer nicht angelegt; vorhandene Leistungen (gleiches Kürzel)
 * bleiben unverändert; gleiche Fixkosten (Kategorie, Betrag, Intervall, Start) werden nicht doppelt angelegt.
 */
import { EXCEL_APPOINTMENT_PREFIX, EXCEL_IMPORT_SOURCE_PREFIX } from "@/lib/appointment-marks";
import { normName } from "../uebernahme/tinana";
import { assertPatientCapacity } from "@/server/patient-limit";
import { and, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { Tx } from "@/db";
import * as s from "@/db/schema";
import { ensureSequenceAtLeast } from "@/lib/numbering";
import type { ImportResult, ImportWarning, PatientImportDraft, VisitDraft } from "./types";
import { legacyPatientNumber } from "./parse";
import { berlinDateIso, berlinToUtc } from "@/lib/format";

export interface PersistSummary {
  patients: number;
  services: number;
  vouchers: number;
  fixedCosts: number;
  invoices: number;
  invoiceLines: number;
  payments: number;
  appointments: number;
  /** Legacy-Patienten-ID → neue Patienten-UUID */
  patientIdByLegacyId: Record<number, string>;
  /** Legacy-ID → vergebene Patientennummer (falls abweichend) */
  renumberedPatients: { legacyId: number | null; number: number }[];
  /** angepasste Nummernkreise (nächste freie Nummer) */
  sequences: { key: string; year: number; next: number }[];
  warnings: ImportWarning[];
}

const CHUNK = 500;
function chunks<T>(arr: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** beginnt mit EXCEL_IMPORT_SOURCE_PREFIX – daran erkennt die Kalender-Regel „N“ übernommene Personen */
const SOURCE = `${EXCEL_IMPORT_SOURCE_PREFIX}:rechnungsmanager-0.9.2`;

function patientNotes(p: PatientImportDraft): string | null {
  const parts: string[] = [];
  if (p.notes) parts.push(p.notes);
  if (p.legacy.status) parts.push(`Status (Altdaten): ${p.legacy.status}`);
  return parts.length ? parts.join("\n") : null;
}

const isInactive = (status: string | null) => !!status && /(inaktiv|archiv|verstorben|gelöscht)/i.test(status);

export async function persistImport(
  tx: Tx,
  organizationId: string,
  input: ImportResult,
  userId: string,
  opts: { skipExisting?: boolean; visits?: boolean; /** Import-Tag (Berliner Datum, YYYY-MM-DD); Standard heute – nur für Tests */ today?: string } = {},
): Promise<PersistSummary> {
  const today = opts.today ?? berlinDateIso();
  const warnings: ImportWarning[] = [];
  const summary: PersistSummary = {
    patients: 0,
    services: 0,
    vouchers: 0,
    fixedCosts: 0,
    invoices: 0,
    invoiceLines: 0,
    payments: 0,
    appointments: 0,
    patientIdByLegacyId: {},
    renumberedPatients: [],
    sequences: [],
    warnings,
  };

  // ───── Patienten ─────
  // Patientennummern konkurrenzsicher vergeben (gleicher Lock wie Doctolib-Import)
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"pnum:" + organizationId}))`);
  let result = input;
  if (opts.skipExisting) {
    const known = await tx
      .select({ id: s.patients.id, legacy: sql<string | null>`${s.patients.externalIds}->>'legacyExcel'` })
      .from(s.patients)
      .where(and(eq(s.patients.organizationId, organizationId), sql`${s.patients.externalIds} ? 'legacyExcel'`));
    const byLegacy = new Map(known.filter((k) => k.legacy !== null).map((k) => [String(k.legacy), k.id]));
    for (const p of input.patients) {
      const id = p.legacyId !== null ? byLegacy.get(String(p.legacyId)) : undefined;
      if (id && p.legacyId !== null && summary.patientIdByLegacyId[p.legacyId] === undefined) summary.patientIdByLegacyId[p.legacyId] = id;
    }
    // ohne Legacy-ID: Name + Geburtsdatum (sonst würde jede Wiederholung doppelt anlegen)
    const rows = await tx
      .select({ firstName: s.patients.firstName, lastName: s.patients.lastName, birthDate: s.patients.birthDate, erasedAt: s.patients.contactErasedAt })
      .from(s.patients)
      .where(and(eq(s.patients.organizationId, organizationId), sql`${s.patients.birthDate} is not null`));
    const key = (p: { firstName: string | null; lastName: string; birthDate: string | null }) => `${normName(p.firstName)}|${normName(p.lastName)}|${p.birthDate}`;
    const persons = new Set(rows.map(key));
    /** Kontaktdaten auf Wunsch gelöscht (Art. 17) – nie erneut anlegen, auch nicht mit Legacy-ID (AppSec A-H2) */
    const erased = new Set(rows.filter((r) => r.erasedAt).map(key));
    const knownPerson = (p: PatientImportDraft) => !!p.birthDate && persons.has(key(p));
    const erasedPerson = (p: PatientImportDraft) => !!p.birthDate && erased.has(key(p));
    result = {
      ...input,
      patients: input.patients.filter((p) => {
        if (erasedPerson(p)) {
          warnings.push({ sheet: "Patienten", row: p.row, message: "Kontaktdaten dieser Person wurden auf Wunsch gelöscht (Art. 17 DSGVO) – gelöscht, nicht übernommen." });
          return false;
        }
        return p.legacyId === null ? !knownPerson(p) : !byLegacy.has(String(p.legacyId));
      }),
    };
  }
  // Tarif-Grenze (Kostenlos: 20 Patient:innen) – auch archiviert importierte zählen mit
  await assertPatientCapacity(tx, organizationId, result.patients.length);
  const existingNumbers = new Set(
    (await tx.select({ number: s.patients.number }).from(s.patients).where(eq(s.patients.organizationId, organizationId))).map((r) => r.number),
  );
  const used = new Set(existingNumbers);
  // Schleife statt Math.max(...): bei sehr vielen Nummern sonst „Maximum call stack size exceeded“
  let next = 1;
  for (const n of existingNumbers) if (n >= next) next = n + 1;
  // Legacy-ID als Nummer nur bis MAX_LEGACY_PATIENT_ID (größere IDs bleiben Bezug, bekommen aber eine neue Nummer)
  for (const p of result.patients) if ((legacyPatientNumber(p.legacyId) ?? 0) >= next) next = legacyPatientNumber(p.legacyId)! + 1;
  const numbered = result.patients.map((p) => {
    let number: number;
    const wanted = legacyPatientNumber(p.legacyId);
    if (wanted !== null && !used.has(wanted)) number = wanted;
    else {
      number = next++;
      summary.renumberedPatients.push({ legacyId: p.legacyId, number });
    }
    used.add(number);
    return { draft: p, number };
  });
  const patientIdByNumber = new Map<number, string>();
  for (const part of chunks(numbered)) {
    const rows = await tx
      .insert(s.patients)
      .values(
        part.map(({ draft: p, number }) => ({
          organizationId,
          number,
          salutation: p.salutation,
          title: p.title,
          lastName: p.lastName,
          firstName: p.firstName,
          birthDate: p.birthDate,
          street: p.street,
          zip: p.zip,
          city: p.city,
          phoneMobile: p.phoneMobile,
          phoneLandline: p.phoneLandline,
          email: p.email,
          preferredChannel: p.preferredChannel,
          notes: patientNotes(p),
          route: p.route,
          homeVisit: !!p.route,
          // Fremd-ID bzw. ohne Alt-ID wenigstens die Quelle: übernommene Personen sind keine Neupatient:innen (Kalender „N“)
          externalIds: p.legacyId !== null ? { legacyExcel: p.legacyId } : { import: "excel" },
          extra: { legacyExcel: p.legacy },
          source: SOURCE,
          archivedAt: isInactive(p.legacy.status) ? new Date() : null,
        })),
      )
      .returning({ id: s.patients.id, number: s.patients.number });
    for (const r of rows) patientIdByNumber.set(r.number, r.id);
    summary.patients += rows.length;
  }
  for (const { draft, number } of numbered) {
    const id = patientIdByNumber.get(number);
    if (id && draft.legacyId !== null && summary.patientIdByLegacyId[draft.legacyId] === undefined) {
      summary.patientIdByLegacyId[draft.legacyId] = id;
    }
  }

  // ───── Leistungen (Upsert über Code) ─────
  // Nur aktive Leistungen: eine archivierte (Kürzel noch ohne „_archiv“-Zusatz, Altbestand) wird weder geändert noch
  // zugeordnet – die Positionen behalten Bezeichnung/Preis als Kopie, ohne Verweis.
  const serviceIdByCode = new Map<string, string>();
  for (const part of chunks(result.services)) {
    const serviceValues = part.map((sv) => ({
      organizationId,
      code: sv.code,
      name: sv.name,
      priceCents: sv.priceCents,
      vatRate: sv.vatRate,
      durationMin: sv.durationMin,
      requiresTherapeuticPurpose: sv.vatRate === 0,
    }));
    if (opts.skipExisting) {
      // nichts überschreiben: nur fehlende Kürzel anlegen, vorhandene (aktive) zuordnen
      const rows = await tx.insert(s.services).values(serviceValues).onConflictDoNothing({ target: [s.services.organizationId, s.services.code] }).returning({ id: s.services.id, code: s.services.code });
      for (const r of rows) serviceIdByCode.set(r.code.toUpperCase(), r.id);
      summary.services += rows.length;
      continue;
    }
    const rows = await tx
      .insert(s.services)
      .values(serviceValues)
      .onConflictDoUpdate({
        target: [s.services.organizationId, s.services.code],
        set: {
          name: sql`excluded.name`,
          priceCents: sql`excluded.price_cents`,
          vatRate: sql`excluded.vat_rate`,
          durationMin: sql`excluded.duration_min`,
        },
        setWhere: eq(s.services.active, true),
      })
      .returning({ id: s.services.id, code: s.services.code });
    for (const r of rows) serviceIdByCode.set(r.code.toUpperCase(), r.id);
    summary.services += rows.length;
  }
  // in Rechnungen verwendete, aber nicht im Blatt enthaltene Codes aus der DB nachschlagen
  const missingCodes = [...new Set(result.invoices.flatMap((i) => i.lines.map((l) => l.serviceCode)))].filter((c) => !serviceIdByCode.has(c.toUpperCase()));
  if (missingCodes.length) {
    const rows = await tx
      .select({ id: s.services.id, code: s.services.code })
      .from(s.services)
      .where(and(eq(s.services.organizationId, organizationId), eq(s.services.active, true), inArray(s.services.code, missingCodes)));
    for (const r of rows) serviceIdByCode.set(r.code.toUpperCase(), r.id);
  }

  // ───── Gutscheine ─────
  const voucherIdByLegacy = new Map<number, string>();
  const voucherIdByCode = new Map<string, string>();
  if (result.vouchers.length) {
    const existing = await tx
      .select({ id: s.vouchers.id, code: s.vouchers.code })
      .from(s.vouchers)
      .where(and(eq(s.vouchers.organizationId, organizationId), inArray(s.vouchers.code, result.vouchers.map((v) => v.code))));
    for (const e of existing) voucherIdByCode.set(e.code, e.id);
    const fresh = result.vouchers.filter((v) => {
      if (voucherIdByCode.has(v.code)) {
        warnings.push({ sheet: "Gutscheine", row: v.row, message: `Gutschein „${v.code}“ existiert bereits – nicht überschrieben.` });
        return false;
      }
      return true;
    });
    for (const part of chunks(fresh)) {
      const rows = await tx
        .insert(s.vouchers)
        .values(
          part.map((v) => ({
            organizationId,
            code: v.code,
            issuedAt: v.issuedAt,
            validUntil: v.validUntil,
            amountCents: v.amountCents,
            // bereits in der Altzeit eingelöst = Betrag − Restbetrag
            openingRedeemedCents: v.remainingCents === null ? 0 : Math.min(v.amountCents, Math.max(0, v.amountCents - v.remainingCents)),
            note: v.note,
          })),
        )
        .returning({ id: s.vouchers.id, code: s.vouchers.code });
      for (const r of rows) voucherIdByCode.set(r.code, r.id);
      summary.vouchers += rows.length;
    }
    for (const v of result.vouchers) {
      const id = voucherIdByCode.get(v.code);
      if (id && v.legacyId !== null) voucherIdByLegacy.set(v.legacyId, id);
    }
  }

  // ───── Fixkosten ─────
  let fixedCosts = result.fixedCosts;
  if (opts.skipExisting && fixedCosts.length) {
    const have = new Set(
      (await tx.select().from(s.fixedCosts).where(eq(s.fixedCosts.organizationId, organizationId))).map((f) => `${f.category}|${f.amountCents}|${f.interval}|${f.startDate}`),
    );
    fixedCosts = fixedCosts.filter((f) => !have.has(`${f.category}|${f.amountCents}|${f.interval}|${f.startDate}`));
  }
  for (const part of chunks(fixedCosts)) {
    if (!part.length) continue;
    await tx.insert(s.fixedCosts).values(
      part.map((f) => ({ organizationId, category: f.category, amountCents: f.amountCents, interval: f.interval, startDate: f.startDate, note: "Import aus Excel (Kalkulation)" })),
    );
    summary.fixedCosts += part.length;
  }

  // ───── Rechnungen ─────
  const createdIds = new Map<string, string>();
  if (result.invoices.length) {
    const existingNumbers = new Set(
      (
        await tx
          .select({ number: s.invoices.number })
          .from(s.invoices)
          .where(and(eq(s.invoices.organizationId, organizationId), inArray(s.invoices.number, result.invoices.flatMap((i) => [i.number, ...i.collectedNumbers]))))
      ).map((r) => r.number),
    );
    const blocked = new Set<string>();
    for (const sr of result.invoices) {
      const parts = [...(sr.creditedNumbers ?? []), ...sr.collectedNumbers];
      const group = [sr.number, ...parts];
      if (!parts.length || !group.some((n) => existingNumbers.has(n)) || (existingNumbers.has(sr.number) && parts.every((n) => existingNumbers.has(n) || sr.collectedNumbers.includes(n)))) continue;
      for (const n of group) if (!existingNumbers.has(n)) blocked.add(n);
      warnings.push({ sheet: "Rechnungen", row: sr.row, message: `Sammelrechnung „${sr.number}“ und ihre Quittungen sind nur teilweise vorhanden – fehlende Belege dieser Gruppe wurden nicht übernommen, bitte prüfen: ${group.filter((n) => !existingNumbers.has(n)).slice(0, 10).join(", ")}.` });
    }
    const toInsert = result.invoices.filter((inv) => {
      if (blocked.has(inv.number)) return false;
      if (existingNumbers.has(inv.number)) {
        warnings.push({ sheet: "Rechnungen", row: inv.row, message: `Rechnungsnummer „${inv.number}“ existiert bereits – übersprungen.` });
        return false;
      }
      return true;
    });

    for (const part of chunks(toInsert, 200)) {
      // 1) als Entwurf OHNE Nummer anlegen (eine vergebene Nummer gilt als ausgestellt → Positionen wären gesperrt)
      const created: { id: string; number: string | null }[] = [];
      for (const inv of part) {
        const [row] = await tx
        .insert(s.invoices)
        .values(
          [inv].map((inv) => {
            const patientId = inv.patientLegacyId !== null ? summary.patientIdByLegacyId[inv.patientLegacyId] ?? null : null;
            if (inv.patientLegacyId !== null && !patientId) {
              warnings.push({ sheet: "Rechnungen", row: inv.row, message: `Patient ${inv.patientLegacyId} nicht gefunden – Rechnung ohne Patientenbezug.` });
            }
            return {
              organizationId,
              patientId,
              number: null,
              kind: inv.kind,
              status: "draft" as const,
              issuedAt: inv.issuedAt,
              netCents: inv.netCents,
              vatCents: inv.vatCents,
              totalCents: inv.totalCents,
              paidCents: 0,
              source: "excel-import",
              notes: [
                `Import aus Excel (Zeile ${inv.row}${inv.legacyId !== null ? `, ID ${inv.legacyId}` : ""})`,
                inv.paymentRaw ? `Bezahlung: ${inv.paymentRaw}` : null,
                inv.collectedLegacyIds.length ? `Sammelrechnung aus Zeilen-IDs ${inv.collectedLegacyIds.join(", ")}` : null,
              ]
                .filter(Boolean)
                .join("\n"),
              createdBy: userId,
            };
          }),
        )
        .returning({ id: s.invoices.id });
        created.push({ id: row.id, number: inv.number });
      }
      const idByNumber = new Map(created.map((c) => [c.number, c.id]));
      for (const [number, id] of idByNumber) if (number) createdIds.set(number, id);
      summary.invoices += created.length;

      // 2) Positionen
      const lineRows = part.flatMap((inv) =>
        inv.lines.map((l) => ({
          organizationId,
          invoiceId: idByNumber.get(inv.number)!,
          serviceId: serviceIdByCode.get(l.serviceCode.toUpperCase()) ?? null,
          description: l.description,
          quantity: String(l.quantity),
          factor: String(l.factor),
          unitPriceCents: l.unitPriceCents,
          vatRate: l.vatRate,
          totalCents: l.totalCents,
          position: l.position,
        })),
      );
      for (const lp of chunks(lineRows)) {
        if (!lp.length) continue;
        await tx.insert(s.invoiceLines).values(lp);
        summary.invoiceLines += lp.length;
      }

      // 3) Status setzen, 4) Zahlungen
      const paymentRows: (typeof s.payments.$inferInsert)[] = [];
      for (const inv of part) {
        const invoiceId = idByNumber.get(inv.number)!;
        const paidCents = inv.creditedNumbers?.length ? inv.totalCents : Math.min(inv.totalCents, inv.payments.reduce((a, p) => a + p.amountCents, 0));
        await tx.update(s.invoices).set({ number: inv.number, status: inv.status, paidCents }).where(and(eq(s.invoices.id, invoiceId), eq(s.invoices.organizationId, organizationId)));
        // ohne Rechnungsdatum keine Zahlungszeile mit „heute“ – der Betrag steht nur an der Rechnung (paid_cents/Status),
        // sonst fiele eine Altzahlung in den heutigen Kassentag (Buchhaltung K2)
        if (!inv.issuedAt) {
          if (inv.payments.length) warnings.push({ sheet: "Rechnungen", row: inv.row, message: `Rechnung „${inv.number}“ ohne Rechnungsdatum – Zahlung nur an der Rechnung vermerkt, ohne Zahlungsbuchung.` });
          continue;
        }
        // Zahlungsdatum (= Rechnungsdatum) heute oder später: keine Zahlungszeile (AppSec Runde 4) – Betrag/Status bleiben
        if (inv.issuedAt >= today) {
          if (inv.payments.length) warnings.push({ sheet: "Rechnungen", row: inv.row, message: FUTURE_PAYMENT_WARNING });
          continue;
        }
        const paidAt = new Date(`${inv.issuedAt}T12:00:00Z`);
        for (const p of inv.payments) {
          const voucherId = p.method === "voucher" && p.voucherLegacyId != null ? voucherIdByLegacy.get(p.voucherLegacyId) ?? null : null;
          if (p.method === "voucher" && !voucherId) {
            warnings.push({ sheet: "Rechnungen", row: inv.row, message: "Gutscheinzahlung ohne zuordenbaren Gutschein importiert." });
          }
          paymentRows.push({ organizationId, invoiceId, method: p.method, amountCents: p.amountCents, paidAt, voucherId, externalRef: `excel:${inv.number}`, createdBy: userId });
        }
      }
      for (const pp of chunks(paymentRows)) {
        if (!pp.length) continue;
        await tx.insert(s.payments).values(pp);
        summary.payments += pp.length;
      }
    }

    // 5) bezahlte Quittungen auf ihre Sammelrechnung anrechnen
    const totals = new Map(toInsert.map((i) => [i.number, i.totalCents]));
    for (const inv of toInsert) {
      const invoiceId = createdIds.get(inv.number);
      for (const number of inv.creditedNumbers ?? []) {
        const receiptId = createdIds.get(number);
        if (!invoiceId || !receiptId) throw new Error("Excel-Import: Quittung oder Sammelrechnung der Gruppe fehlt");
        await tx.update(s.invoices).set({ collectiveInvoiceId: invoiceId }).where(and(eq(s.invoices.id, receiptId), eq(s.invoices.organizationId, organizationId)));
        await tx.insert(s.invoiceCredits).values({ organizationId, invoiceId, creditedInvoiceId: receiptId, amountCents: totals.get(number)! });
      }
    }
  }

  if (opts.visits !== false) {
    const visits = (result.visits ?? []).filter((v) => v.date < today && summary.patientIdByLegacyId[v.patientLegacyId] && v.numbers.some((n) => createdIds.has(n)));
    summary.appointments = await persistVisits(tx, organizationId, visits, summary.patientIdByLegacyId);
  }

  // ───── Nummernkreise hinter die höchsten Altnummern setzen ─────
  summary.sequences = await bumpSequences(tx, organizationId, [
    ...result.invoices.flatMap((i) => [i.number, ...i.collectedNumbers]),
    ...result.vouchers.map((v) => v.code),
  ]);

  return summary;
}

/** Behandlungstage als erledigte Termine; Tage, an denen die Person schon einen Termin hat, bleiben unverändert */
async function persistVisits(tx: Tx, org: string, list: VisitDraft[], patientIds: Record<number, string>): Promise<number> {
  if (!list.length) return 0;
  // gelöschte Kontaktdaten (Art. 17 DSGVO): keine neuen Termine an diese Personen
  const erased = new Set(
    (await tx.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.organizationId, org), isNotNull(s.patients.contactErasedAt)))).map((p) => p.id),
  );
  const visits = list.filter((v) => !erased.has(patientIds[v.patientLegacyId])).sort((a, b) => a.date.localeCompare(b.date));
  if (!visits.length) return 0;
  const have = new Set(
    (
      await tx
        .select({ patientId: s.appointments.patientId, startsAt: s.appointments.startsAt })
        .from(s.appointments)
        .where(and(eq(s.appointments.organizationId, org), ne(s.appointments.status, "cancelled"), gte(s.appointments.startsAt, berlinToUtc(visits[0].date, "00:00"))))
    ).map((a) => `${a.patientId}|${berlinDateIso(a.startsAt)}`),
  );
  const team = await tx
    .select({ userId: s.memberships.userId })
    .from(s.memberships)
    .where(and(eq(s.memberships.organizationId, org), eq(s.memberships.active, true), inArray(s.memberships.role, ["owner", "therapist"])));
  const places = await tx.select({ id: s.locations.id }).from(s.locations).where(eq(s.locations.organizationId, org));
  const perDay = new Map<string, number>();
  const rows = visits.flatMap((v) => {
    const patientId = patientIds[v.patientLegacyId];
    if (have.has(`${patientId}|${v.date}`)) return [];
    const n = perDay.get(v.date) ?? 0;
    perDay.set(v.date, n + 1);
    // Uhrzeit unbekannt: ab 8 Uhr halbstündlich, höchstens bis 20 Uhr
    const startsAt = new Date(berlinToUtc(v.date, "08:00").getTime() + (n % 24) * 30 * 60_000);
    return [{
      organizationId: org,
      patientId,
      therapistId: team.length === 1 ? team[0].userId : null,
      locationId: places.length === 1 ? places[0].id : null,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 30 * 60_000),
      status: "done" as const,
      source: "import" as const,
      externalId: `${EXCEL_APPOINTMENT_PREFIX}${patientId}:${v.date}`,
      notes: "Aus dem Excel-Import (Rechnungsdatum). Uhrzeit ist ein Platzhalter.",
      homeVisit: v.homeVisit,
    }];
  });
  let count = 0;
  for (const part of chunks(rows)) {
    const done = await tx
      .insert(s.appointments)
      .values(part)
      .onConflictDoNothing({ target: [s.appointments.organizationId, s.appointments.source, s.appointments.externalId] })
      .returning({ id: s.appointments.id });
    count += done.length;
  }
  return count;
}

export const FUTURE_PAYMENT_WARNING = "Zahlungsdatum heute oder in der Zukunft – Betrag nur an der Rechnung als bezahlt vermerkt, ohne Zahlungsbuchung und ohne Kasse. Bei Zahlung per Gutschein bitte den Gutscheinstand prüfen.";

/** CRM-Nummernformat (siehe src/lib/numbering.ts): R2026-0001, Q…, SR…, GS…, G… */
export const CRM_NUMBER_RE = /^(R|Q|SR|GS|G)(\d{4})-(\d+)$/;
const SEQUENCE_KEY: Record<string, string> = { R: "invoice", Q: "receipt", SR: "collective", GS: "credit_note", G: "voucher" };

/** Ermittelt je Nummernkreis/Jahr die höchste importierte Nummer → nächster freier Wert. */
export function sequenceMinimums(numbers: string[]): { key: string; year: number; next: number }[] {
  const max = new Map<string, number>();
  for (const n of numbers) {
    const m = n.trim().match(CRM_NUMBER_RE);
    if (!m) continue;
    const k = `${SEQUENCE_KEY[m[1]]}|${m[2]}`;
    max.set(k, Math.max(max.get(k) ?? 0, Number(m[3])));
  }
  return [...max.entries()].map(([k, n]) => {
    const [key, year] = k.split("|");
    return { key, year: Number(year), next: n + 1 };
  });
}

async function bumpSequences(tx: Tx, organizationId: string, numbers: string[]) {
  const mins = sequenceMinimums(numbers);
  for (const m of mins) await ensureSequenceAtLeast(tx, organizationId, m.key, m.year, m.next);
  return mins;
}
