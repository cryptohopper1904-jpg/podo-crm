import "server-only";
import { UUID } from "./patient-route";
import { and, asc, count, desc, eq, ilike, inArray, isNull, max, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { withOrg, type Tx } from "@/db";
import {
  appointments,
  auditLog,
  billingContacts,
  consents,
  invoices,
  media,
  patients,
  treatmentRecords,
} from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import { revenuePaymentSql } from "./finance";
import { withHashJoins } from "./hash-joins";
import { assertPatientCapacity, PatientLimitError } from "./patient-limit";
import { INACTIVE_AFTER_DAYS, INACTIVE_AFTER_OVERDUE_DAYS, patientStatus } from "@/lib/patient-status";
import { DECEASED_KEY, deceasedInfo, isDeceased } from "@/lib/patient-deceased";
import { sequential } from "@/lib/seq";
import { queryTokens } from "@/lib/patient-search";
import type { RiskFlags } from "@/db/schema";
import { berlinDateIso } from "@/lib/format";
import { appointmentView, medicalView } from "./medical-view";
import { isValidIsoDate } from "@/lib/iso-date";

/** Schlüssel aus dem Risiko-Teil des Formulars; andere (z. B. `other` aus der Anamnese) bleiben beim Speichern stehen */
const FORM_RISKS = "{diabetes,diabetesType,anticoagulation,pavk,neuropathy,mrsa,allergies}";

/**
 * Werte zum Ändern einer Patient:in. Gesundheitsangaben (`risks`) nur mitgeben, wenn die Person sie ändern darf und das
 * Formular sie enthielt – sonst bleiben die gespeicherten unberührt (Empfang speichert nur Stammdaten).
 */
export function patientUpdate({ riskFlags, ...values }: ReturnType<typeof toPatientValues>, risks: boolean) {
  return {
    ...values,
    ...(risks ? { riskFlags: sql<RiskFlags>`(${patients.riskFlags} - ${FORM_RISKS}::text[]) || ${JSON.stringify(riskFlags)}::jsonb` } : {}),
    updatedAt: new Date(),
  };
}

const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optText = z.preprocess(emptyToNull, z.string().trim().max(500).nullable().optional());

/** Geburtsdatum: echter Kalendertag ab 1900, nicht in der Zukunft – sonst scheitert erst die Datenbank bzw. das Alter wird negativ */
const birthDateField = z.string().superRefine((v, ctx) => {
  const message = !/^\d{4}-\d{2}-\d{2}$/.test(v)
    ? "Geburtsdatum bitte als TT.MM.JJJJ eingeben."
    : !isValidIsoDate(v, { minYear: 1900, maxYear: 9999 })
      ? "Dieses Datum gibt es nicht – bitte das Geburtsdatum prüfen (TT.MM.JJJJ, ab 1900)."
      : v > berlinDateIso()
        ? "Das Geburtsdatum liegt in der Zukunft."
        : null;
  if (message) ctx.addIssue({ code: "custom", message });
});

export const patientInput = z.object({
  salutation: optText,
  title: optText,
  lastName: z.string().trim().min(1, "Nachname fehlt").max(120),
  firstName: optText,
  birthDate: z.preprocess(emptyToNull, birthDateField.nullable().optional()),
  street: optText,
  zip: optText,
  city: optText,
  phoneMobile: optText,
  phoneLandline: optText,
  email: z.preprocess(emptyToNull, z.string().trim().email("E-Mail ungültig").nullable().optional()),
  preferredChannel: z.enum(["email", "whatsapp", "sms", "phone", "letter", "none"]).default("none"),
  insuranceType: z.enum(["gkv", "pkv", "self", "beihilfe"]).default("self"),
  insurerName: optText,
  /** Freitext wie bisher (bis 500); bei GKV als KVNR normalisiert, s. unten (PR #111 C4) */
  insuranceNumber: optText,
  /** IK der Krankenkasse (9 Ziffern, Prüfziffer: src/lib/rules/gkv-ids.ts) */
  insurerIk: z.preprocess((v) => (typeof v === "string" ? v.replace(/\s+/g, "") || null : v), z.string().regex(/^\d{9}$/, "IK der Krankenkasse hat 9 Ziffern.").nullable().optional()),
  /** Versichertenstatus 1/3/5 (Mitglied/Familie/Rentner) */
  insuredStatus: z.preprocess(emptyToNull, z.enum(["1", "3", "5"], { message: "Versichertenstatus: 1, 3 oder 5." }).nullable().optional()),
  gpName: optText,
  notes: optText,
  visitIntervalWeeks: z.preprocess(emptyToNull, z.coerce.number().int().min(1).max(52).nullable().optional()),
  homeVisit: z.preprocess((v) => v === "on" || v === true, z.boolean()).default(false),
  risk_diabetes: z.preprocess((v) => v === "on", z.boolean()).optional(),
  risk_diabetesType: optText,
  risk_anticoagulation: z.preprocess((v) => v === "on", z.boolean()).optional(),
  risk_pavk: z.preprocess((v) => v === "on", z.boolean()).optional(),
  risk_neuropathy: z.preprocess((v) => v === "on", z.boolean()).optional(),
  risk_mrsa: z.preprocess((v) => v === "on", z.boolean()).optional(),
  risk_allergies: optText,
})
  // GKV: Versichertennummer ist die KVNR (10 Zeichen, KVNR-Richtlinie § 290 SGB V) → ohne Leerzeichen, Großbuchstaben,
  // höchstens 20 Zeichen (Prüfziffer nur als Hinweis an der Verordnung). Privat/Beihilfe/Selbstzahler: Nummern anderer
  // Systeme bleiben unverändert (bisherige Regel, bis 500 Zeichen).
  .superRefine((d, ctx) => {
    if (d.insuranceType === "gkv" && d.insuranceNumber && d.insuranceNumber.replace(/\s+/g, "").length > 20) {
      ctx.addIssue({ code: "custom", path: ["insuranceNumber"], message: "Versichertennummer zu lang – die KVNR hat 10 Zeichen (z. B. A123456780)." });
    }
  })
  .transform((d) => (d.insuranceType === "gkv" && d.insuranceNumber ? { ...d, insuranceNumber: d.insuranceNumber.replace(/\s+/g, "").toUpperCase() } : d));
export type PatientInput = z.infer<typeof patientInput>;

export function toPatientValues(d: PatientInput) {
  const { risk_diabetes, risk_diabetesType, risk_anticoagulation, risk_pavk, risk_neuropathy, risk_mrsa, risk_allergies, ...rest } = d;
  return {
    ...rest,
    riskFlags: {
      diabetes: !!risk_diabetes,
      diabetesType: risk_diabetesType ?? undefined,
      anticoagulation: !!risk_anticoagulation,
      pavk: !!risk_pavk,
      neuropathy: !!risk_neuropathy,
      mrsa: !!risk_mrsa,
      allergies: risk_allergies ?? undefined,
    },
  };
}

/** `%`/`_`/`\\` im Suchtext wörtlich nehmen */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Suchbedingung der Patientenliste und der Live-Suche (Kopfzeile): Jedes Suchwort muss in Nachname, Vorname,
 * E-Mail, Mobilnummer oder Ort vorkommen oder der Patientennummer entsprechen (TT.MM.JJJJ: Geburtsdatum).
 * „Erika Muster“ und „Muster, Erika“ finden dieselbe Person; ein einzelnes Wort verhält sich wie bisher.
 */
export function patientSearchCondition(q: string): SQL | undefined {
  const tokens = queryTokens(q);
  if (!tokens.length) return undefined;
  const parts = tokens.map((t) => {
    const like = `%${likeEscape(t)}%`;
    const conds: SQL[] = [
      ilike(patients.lastName, like),
      ilike(patients.firstName, like),
      ilike(patients.email, like),
      ilike(patients.phoneMobile, like),
      ilike(patients.city, like),
      sql`${patients.number}::text = ${t}`,
    ];
    const iso = isoDate(t);
    if (iso) conds.push(eq(patients.birthDate, iso));
    return or(...conds)!;
  });
  return parts.length === 1 ? parts[0] : and(...parts);
}

/** „TT.MM.JJJJ“ → „JJJJ-MM-TT“ (nur gültige Kalenderdaten) */
function isoDate(t: string): string | null {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Personen je Seite der Patientenliste */
export const PATIENTS_PER_PAGE = 100;

/**
 * Statusfilter in SQL – gleiche Regel wie patientStatus() (src/lib/patient-status.ts), damit der Filter die ganze Praxis
 * erfasst und nicht nur die geladene Seite. „Verstorben“ zeigt nur Verstorbene; die übrigen Filter (z. B. „Überfällig“
 * für die Rückholung) blenden sie aus. Unbekannter Filter → niemand.
 */
function patientStatusFilter(status: string, last: SQL, now: Date): SQL {
  const deceased = sql`(${patients.extra} -> ${DECEASED_KEY}) is not null`;
  if (status === "deceased") return deceased;
  const days = sql`(extract(epoch from (${now.toISOString()}::timestamptz - ${last})) / 86400.0)`;
  const limit = sql`((coalesce(${patients.visitIntervalWeeks}, 6) + 2) * 7)`;
  const inactive = sql`${days} > greatest(${INACTIVE_AFTER_DAYS}::int, ${limit} + ${INACTIVE_AFTER_OVERDUE_DAYS}::int)`;
  const rule =
    status === "new" ? sql`${last} is null`
    : status === "inactive" ? sql`${last} is not null and ${inactive}`
    : status === "overdue" ? sql`${last} is not null and ${days} > ${limit} and not ${inactive}`
    : status === "active" ? sql`${last} is not null and ${days} <= ${limit}`
    : sql`false`;
  return sql`(not (${deceased}) and ${rule})`;
}

/** Patientenliste: gefiltert, gezählt und seitenweise in der Datenbank (`total` = alle Treffer, nicht nur diese Seite). */
export async function listPatients(auth: AuthContext, opts: { q?: string; status?: string; page?: number; perPage?: number } = {}) {
  const org = auth.organization.id;
  const perPage = opts.perPage ?? PATIENTS_PER_PAGE;
  const now = new Date();
  return withOrg(org, async (tx) => {
    const q = opts.q?.trim();
    const where = [eq(patients.organizationId, org), isNull(patients.archivedAt)];
    const match = q ? patientSearchCondition(q) : null;
    if (match) where.push(match);
    // letzter erledigter Termin je Person: gezielt über den Index (Person, Beginn) nachgeschlagen statt alle Termine der
    // Praxis zusammenzurechnen – bleibt auch direkt nach einem großen Import schnell
    const lastVisit = tx
      .select({ last: max(appointments.startsAt).as("last") })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.patientId, patients.id), eq(appointments.status, "done")))
      .as("lv");
    if (opts.status) where.push(patientStatusFilter(opts.status, sql`${lastVisit.last}`, now));
    const [c] = opts.status
      ? await tx.select({ n: count() }).from(patients).leftJoinLateral(lastVisit, sql`true`).where(and(...where))
      : await tx.select({ n: count() }).from(patients).where(and(...where));
    const total = Number(c?.n ?? 0);
    const pages = Math.max(1, Math.ceil(total / perPage));
    // Seite hinter dem Ende (z. B. nach dem Archivieren) → letzte Seite
    const page = Math.min(Math.max(1, Math.trunc(opts.page ?? 1) || 1), pages);
    const offset = (page - 1) * perPage;
    // eindeutige Reihenfolge (id), sonst könnten Namensgleiche beim Blättern doppelt oder gar nicht erscheinen
    const order = [asc(patients.lastName), asc(patients.firstName), asc(patients.id)];
    // erst die Personen der Seite, dann Termine und Rechnungen nur für sie
    const ids = (
      opts.status
        ? await tx.select({ id: patients.id }).from(patients).leftJoinLateral(lastVisit, sql`true`).where(and(...where)).orderBy(...order).limit(perPage).offset(offset)
        : await tx.select({ id: patients.id }).from(patients).where(and(...where)).orderBy(...order).limit(perPage).offset(offset)
    ).map((r) => r.id);
    const open = tx
      .select({
        patientId: invoices.patientId,
        // nur Forderungen – offene Erstattungen (Stornorechnungen) mindern den offenen Betrag nicht
        openCents: sql<number>`coalesce(sum(${invoices.totalCents} - ${invoices.paidCents}) filter (where ${invoices.totalCents} > 0), 0)`.as("open_cents"),
      })
      .from(invoices)
      .where(and(eq(invoices.organizationId, org), inArray(invoices.patientId, ids), sql`${invoices.status} in ('issued','partially_paid')`))
      .groupBy(invoices.patientId)
      .as("op");
    // Offene Beträge nur mit Rechnungs-Leserecht – ohne (z. B. Azubi) wird die Summe gar nicht erst abgefragt
    const withMoney = auth.can("invoices.read");
    const onPage = and(eq(patients.organizationId, org), inArray(patients.id, ids));
    const found = !ids.length
      ? []
      : withMoney
        ? await tx
            .select({ p: patients, last: lastVisit.last, openCents: open.openCents })
            .from(patients)
            .leftJoinLateral(lastVisit, sql`true`)
            .leftJoin(open, eq(open.patientId, patients.id))
            .where(onPage)
            .orderBy(...order)
        : await tx.select({ p: patients, last: lastVisit.last }).from(patients).leftJoinLateral(lastVisit, sql`true`).where(onPage).orderBy(...order);
    await audit({ organizationId: org, userId: auth.user.id, action: "patients.list", meta: { q: q ? "[suche]" : null, n: found.length, ...(pages > 1 ? { page } : {}) } });
    const rows = found.map((r) => ({
      ...medicalView(auth, r.p),
      lastVisit: r.last ? new Date(r.last) : null,
      /** null = kein Rechnungs-Leserecht (nicht anzeigen) */
      openCents: withMoney ? Number(("openCents" in r ? r.openCents : 0) ?? 0) : null,
      status: patientStatus(r.last ? new Date(r.last) : null, r.p.visitIntervalWeeks, now),
      deceased: isDeceased(r.p.extra),
    }));
    return { rows, total, page, pages, perPage };
  });
}

export async function getPatient(auth: AuthContext, id: string) {
  // Kaputte Kennung: kein DB-Aufruf (sonst „invalid input syntax for type uuid“ als Fehler im Log)
  if (!UUID.test(id)) return null;
  const org = auth.organization.id;
  const result = await withOrg(org, async (tx) => {
    const [p] = await tx.select().from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, id)));
    if (!p) return null;
    const medical = auth.can("medical.read");
    const [appts, recs, photos, invs, cons, billing] = await sequential(
      () => tx.select().from(appointments).where(and(eq(appointments.organizationId, org), eq(appointments.patientId, id))).orderBy(desc(appointments.startsAt)).limit(50),
      () => medical
        ? tx.select().from(treatmentRecords).where(and(eq(treatmentRecords.organizationId, org), eq(treatmentRecords.patientId, id))).orderBy(desc(treatmentRecords.treatedAt)).limit(100)
        : Promise.resolve([]),
      () => medical
        ? tx.select().from(media).where(and(eq(media.organizationId, org), eq(media.patientId, id), isNull(media.deletedAt))).orderBy(desc(media.takenAt)).limit(200)
        : Promise.resolve([]),
      () => auth.can("invoices.read")
        ? tx.select().from(invoices).where(and(eq(invoices.organizationId, org), eq(invoices.patientId, id))).orderBy(desc(invoices.createdAt)).limit(50)
        : Promise.resolve([]),
      () => tx.select().from(consents).where(and(eq(consents.organizationId, org), eq(consents.patientId, id))).orderBy(desc(consents.recordedAt)),
      () => p.billingContactId
        ? tx.select().from(billingContacts).where(eq(billingContacts.id, p.billingContactId))
        : Promise.resolve([]),
    );
    const lastDone = appts.find((a) => a.status === "done");
    // Summen über alle Belege; Umsatz wie in der Auswertung (Zahlungen, angerechnete Quittungen/Gutscheine nur einmal)
    const money = auth.can("invoices.read")
      ? (
          await withHashJoins(tx, () => tx.execute<{ open: number; refund: number; revenue: number }>(sql`
            select
              (select coalesce(sum(greatest(i.total_cents - i.paid_cents, 0)) filter (where i.total_cents > 0), 0) from invoices i
                where i.organization_id = ${org} and i.patient_id = ${id} and i.status in ('issued', 'partially_paid'))::int as open,
              (select coalesce(sum(i.paid_cents - i.total_cents) filter (where i.total_cents < 0), 0) from invoices i
                where i.organization_id = ${org} and i.patient_id = ${id} and i.status in ('issued', 'partially_paid'))::int as refund,
              (select coalesce(sum(p.amount_cents), 0) from payments p join invoices i on i.id = p.invoice_id and i.organization_id = p.organization_id
                where p.organization_id = ${org} and i.patient_id = ${id} and ${revenuePaymentSql})::int as revenue`))
        ).rows[0]
      : null;
    return {
      patient: medicalView(auth, p),
      appointments: appts.map((a) => appointmentView(auth, a)),
      records: recs,
      media: photos,
      invoices: invs,
      consents: cons,
      billingContact: billing[0] ?? null,
      status: patientStatus(lastDone ? lastDone.startsAt : null, p.visitIntervalWeeks),
      deceased: deceasedInfo(p.extra),
      /** null = kein Rechnungs-Leserecht: Beträge nicht anzeigen (Rechnungen werden dann auch nicht geladen) */
      openCents: money ? money.open : null,
      /** offene Erstattungen aus Stornorechnungen (getrennt vom offenen Betrag) */
      refundCents: money ? money.refund : null,
      revenueCents: money ? money.revenue : null,
    };
  });
  if (result) await audit({ organizationId: org, userId: auth.user.id, action: "patient.read", entity: "patient", entityId: id });
  return result;
}

/** Aktuell gültige Einwilligungen (letzter Eintrag je Typ). */
export function currentConsents(rows: { type: string; granted: boolean; recordedAt: Date }[]) {
  const map = new Map<string, { granted: boolean; recordedAt: Date }>();
  for (const r of [...rows].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())) {
    if (!map.has(r.type)) map.set(r.type, { granted: r.granted, recordedAt: r.recordedAt });
  }
  return map;
}

export async function nextPatientNumber(org: string) {
  return withOrg(org, async (tx) => {
    const [r] = await tx.select({ n: max(patients.number) }).from(patients).where(eq(patients.organizationId, org));
    return (r?.n ?? 0) + 1;
  });
}

/**
 * Mögliche Dubletten: gleicher Name+Geburtsdatum oder gleiche E-Mail/Mobilnummer – auch archivierte (`archived`).
 * Fehlt auf einer Seite das Geburtsdatum, genügt gleicher Vor- und Nachname (Hinweis, Anlegen bleibt möglich).
 */
export async function findDuplicates(org: string, d: { lastName: string; firstName?: string | null; birthDate?: string | null; email?: string | null; phoneMobile?: string | null }, excludeId?: string) {
  return withOrg(org, async (tx) => {
    const conds = [];
    if (d.birthDate) conds.push(and(ilike(patients.lastName, d.lastName), eq(patients.birthDate, d.birthDate)));
    conds.push(
      and(
        sql`lower(btrim(${patients.lastName})) = lower(btrim(${d.lastName}))`,
        sql`lower(btrim(coalesce(${patients.firstName}, ''))) = lower(btrim(${d.firstName ?? ""}))`,
        d.birthDate ? isNull(patients.birthDate) : undefined,
      ),
    );
    if (d.email) conds.push(ilike(patients.email, d.email));
    if (d.phoneMobile) conds.push(eq(patients.phoneMobile, d.phoneMobile));
    const rows = await tx
      .select({ id: patients.id, number: patients.number, lastName: patients.lastName, firstName: patients.firstName, archivedAt: patients.archivedAt })
      .from(patients)
      .where(and(eq(patients.organizationId, org), or(...conds)))
      .orderBy(sql`${patients.archivedAt} is not null`, asc(patients.number))
      .limit(5);
    return rows.filter((r) => r.id !== excludeId).map(({ archivedAt, ...r }) => ({ ...r, archived: archivedAt !== null }));
  });
}

/** Geburtsdatum aus Formularen: „TT.MM.JJJJ“ → JJJJ-MM-TT, sonst unverändert (Prüfung in patientInput) */
export function parseBirthDate(raw: FormDataEntryValue | null) {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return s;
}

/** Kennung einer Anlage-Anfrage (Formular-Token gegen Doppel-Absenden) */
export { REQUEST_ID as CREATE_REQUEST_ID } from "@/lib/request-id";
/** Bereits mit dieser Anfrage-Kennung (von derselben Person) angelegte Patient:in (Audit „patient.create“ der letzten Minuten), sonst null */
async function createdByRequest(tx: Tx, org: string, userId: string, requestId: string) {
  const [row] = await tx
    .select({ id: patients.id, number: patients.number, firstName: patients.firstName, lastName: patients.lastName })
    .from(auditLog)
    .innerJoin(patients, and(eq(patients.organizationId, org), sql`${patients.id}::text = ${auditLog.entityId}`))
    .where(
      and(
        eq(auditLog.organizationId, org),
        eq(auditLog.action, "patient.create"),
        eq(auditLog.userId, userId),
        sql`${auditLog.meta} ->> 'requestId' = ${requestId}`,
        // Wiederholungen derselben Anfrage innerhalb von 10 Minuten liefern dieselbe Patient:in
        sql`${auditLog.at} > now() - interval '10 minutes'`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Schon mit dieser Anfrage-Kennung angelegt? (Vorabprüfung ohne Sperre – die verbindliche Prüfung macht insertPatient) */
export async function patientCreatedByRequest(org: string, userId: string, requestId: string) {
  return withOrg(org, (tx) => createdByRequest(tx, org, userId, requestId));
}

/**
 * Neue Patient:in anlegen (Akte „Patienten → Neu“ und Terminformular): Patientennummer lückenlos unter der Sperre
 * vergeben, Tarif-Obergrenze prüfen. Audit macht der Aufrufer – außer mit `request`: dann schreibt insertPatient den
 * Audit-Eintrag (mit `requestId`) in derselben Transaktion und liefert bei einer Wiederholung derselben Anfrage
 * (Doppel-Enter, erneutes Absenden) die schon angelegte Person (`existing: true`) statt einer zweiten.
 */
export async function insertPatient(
  org: string,
  values: Omit<ReturnType<typeof toPatientValues>, "riskFlags"> & { riskFlags: RiskFlags },
  request?: { requestId: string; userId: string; meta?: Record<string, unknown> },
): Promise<{ ok: true; id: string; number: number; existing: boolean } | { ok: false; error: string }> {
  try {
    return await withOrg(org, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"pnum:" + org}))`);
      if (request) {
        const prev = await createdByRequest(tx, org, request.userId, request.requestId);
        if (prev) return { ok: true as const, id: prev.id, number: prev.number, existing: true };
      }
      await assertPatientCapacity(tx, org);
      const [m] = await tx.select({ n: max(patients.number) }).from(patients).where(eq(patients.organizationId, org));
      const [row] = await tx.insert(patients).values({ ...values, organizationId: org, number: (m?.n ?? 0) + 1, source: "manual" }).returning({ id: patients.id, number: patients.number });
      if (request) {
        await audit({ organizationId: org, userId: request.userId, action: "patient.create", entity: "patient", entityId: row.id, meta: { ...request.meta, requestId: request.requestId } }, tx);
      }
      return { ok: true as const, id: row.id, number: row.number, existing: false };
    });
  } catch (e) {
    if (e instanceof PatientLimitError) return { ok: false, error: e.message };
    throw e;
  }
}
