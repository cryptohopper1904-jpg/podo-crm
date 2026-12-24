import "server-only";
import { cookies } from "next/headers";
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, withOrg, type Tx } from "@/db";
import { appointmentServices, appointments, invoices, messages, organizations, patientLinks, patients, payments, services, vouchers } from "@/db/schema";
import { audit } from "@/lib/audit";
import { assertCan } from "@/lib/auth/assert";
import type { AuthContext } from "@/lib/auth/session";
import { dateDe, timeDe } from "@/lib/format";
import { voucherBalance } from "@/lib/invoice-math";
import { invoiceDocLabel } from "@/lib/invoice-labels";
import {
  canCancelOnline,
  hashPortalToken,
  invoiceVisibleInPortal,
  isPortalToken,
  newPortalToken,
  PORTAL_DAYS,
  PORTAL_PURPOSE,
  portalLinkValid,
  type PortalLink,
} from "@/lib/portal";
import { PORTAL_COOKIE, verifyPortalSession } from "@/lib/portal-session";
import { createRateLimiter } from "@/lib/rate-limit";
import { PORTAL_LOCKED_MSG, portalLockedAppointmentIds } from "./portal-locks";
import { invoicePdfForOrg } from "./invoice-delivery";
import { isDeceased } from "@/lib/patient-deceased";

/** Drosselung je IP: Seitenaufrufe/Downloads und (strenger) ungültige Tokens. */
export const portalLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 60 });
export const portalFailLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 10 });

/** Praxis erzeugt einen Portal-Link (30 Tage). Ältere Portal-Links der Person werden widerrufen. */
export async function createPortalLink(auth: AuthContext, patientId: string) {
  assertCan(auth, "patients.write");
  const org = auth.organization.id;
  if (!z.uuid().safeParse(patientId).success) throw new Error("Person nicht gefunden.");
  const token = newPortalToken();
  const expiresAt = new Date(Date.now() + PORTAL_DAYS * 86400_000);
  // Prüfung der Person in DERSELBEN Transaktion wie das Einfügen, Zeile gesperrt (FOR UPDATE):
  // ein paralleles „verstorben markieren“ kann keinen gültigen Link hinterlassen
  await insertPortalLinkLocked(org, patientId, hashPortalToken(token), expiresAt, auth.user.id, async (tx) => {
    const [p] = await tx
      .select({ id: patients.id, extra: patients.extra })
      .from(patients)
      .where(and(eq(patients.organizationId, org), eq(patients.id, patientId), isNull(patients.archivedAt)))
      .for("update");
    if (!p) throw new Error("Person nicht gefunden.");
    // verstorben: kein Portal-Zugang mehr (Links wurden beim Markieren widerrufen)
    if (isDeceased(p.extra)) throw new Error("Patient:in ist als verstorben markiert.");
  });
  await audit({ organizationId: org, userId: auth.user.id, action: "portal.link_create", entity: "patient", entityId: patientId, meta: { expiresAt: expiresAt.toISOString() } });
  const base = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
  return { url: `${base}/portal/${token}`, expiresAt };
}

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
};

/**
 * Höchstens ein aktiver Portal-Link je Person: pro (Praxis, Person, Zweck) serialisiert über einen
 * transaktionalen Advisory-Lock; darin erst alle aktiven Links widerrufen, dann einfügen.
 * Der partielle Unique-Index patient_links_one_active ist die zweite Sicherung – bei einer Verletzung
 * (z. B. paralleler Schreiber ohne Lock) wird einmal erneut versucht.
 * patient_links hat keine RLS → Mandant immer explizit filtern.
 */
export async function insertPortalLinkLocked(org: string, patientId: string, tokenHash: string, expiresAt: Date, createdBy: string | null, guard?: (tx: Tx) => Promise<void>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await withOrg(org, async (tx) => {
        if (guard) await guard(tx);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`plink:${org}:${patientId}:${PORTAL_PURPOSE}`}))`);
        await tx
          .update(patientLinks)
          .set({ revokedAt: new Date() })
          .where(and(eq(patientLinks.organizationId, org), eq(patientLinks.patientId, patientId), eq(patientLinks.purpose, PORTAL_PURPOSE), isNull(patientLinks.revokedAt)));
        await tx.insert(patientLinks).values({ organizationId: org, patientId, purpose: PORTAL_PURPOSE, tokenHash, expiresAt, createdBy });
      });
      return;
    } catch (e) {
      if (attempt < 2 && isUniqueViolation(e)) continue;
      throw e;
    }
  }
}

const linkCols = {
  id: patientLinks.id,
  organizationId: patientLinks.organizationId,
  patientId: patientLinks.patientId,
  purpose: patientLinks.purpose,
  expiresAt: patientLinks.expiresAt,
  revokedAt: patientLinks.revokedAt,
};

/** Link-ID aus der (bereits signaturgeprüften) Portal-Sitzung → Link, nur wenn noch gültig. */
export async function resolvePortalLinkById(linkId: string): Promise<(PortalLink & { id: string }) | null> {
  if (!z.uuid().safeParse(linkId).success) return null;
  const [row] = await db.select(linkCols).from(patientLinks).where(eq(patientLinks.id, linkId)).limit(1);
  return portalLinkValid(row) ? row : null;
}

/** Aktuelle Portal-Sitzung aus dem Cookie (Server Components, Route Handler, Server Actions). */
export async function currentPortalLink() {
  const linkId = verifyPortalSession((await cookies()).get(PORTAL_COOKIE)?.value);
  return linkId ? resolvePortalLinkById(linkId) : null;
}

/** Token → gültiger Link (nur über den Hash, ohne RLS); danach wird mit withOrg(link.organizationId) gearbeitet. */
export async function resolvePortalLink(token: string): Promise<(PortalLink & { id: string }) | null> {
  if (!isPortalToken(token)) return null;
  const [row] = await db
    .select(linkCols)
    .from(patientLinks)
    .where(eq(patientLinks.tokenHash, hashPortalToken(token)))
    .limit(1);
  if (!portalLinkValid(row)) return null;
  return row;
}

export type PortalView = NonNullable<Awaited<ReturnType<typeof loadPortalView>>>;

/** Daten für die Portalseite – bewusst sparsam: Vorname, künftige Termine, offene Rechnungen, Gutscheinguthaben. */
export async function loadPortalView(link: PortalLink & { id: string }) {
  const org = link.organizationId;
  const [o] = await db.select({ name: organizations.name, phone: organizations.phone, email: organizations.email }).from(organizations).where(eq(organizations.id, org));
  if (!o) return null;
  const data = await withOrg(org, async (tx) => {
    const [p] = await tx.select({ firstName: patients.firstName, archivedAt: patients.archivedAt, extra: patients.extra }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, link.patientId)));
    if (!p || p.archivedAt || isDeceased(p.extra)) return null;
    const appts = await tx
      .select({ id: appointments.id, startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status, source: appointments.source })
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.patientId, link.patientId), gte(appointments.startsAt, new Date()), inArray(appointments.status, ["planned", "confirmed"])))
      .orderBy(asc(appointments.startsAt))
      .limit(20);
    // gesperrte Termine (Doctolib/Kalender-Abo, abgerechnet, Anzahlung) ohne „Absagen/Verschieben“ – „nur telefonisch“
    const locked = await portalLockedAppointmentIds(tx, org, appts);
    const svc = appts.length
      ? await tx
          .select({ appointmentId: appointmentServices.appointmentId, name: services.name })
          .from(appointmentServices)
          .innerJoin(services, eq(services.id, appointmentServices.serviceId))
          .where(and(eq(appointmentServices.organizationId, org), inArray(appointmentServices.appointmentId, appts.map((a) => a.id))))
      : [];
    const invs = await tx
      .select({ id: invoices.id, number: invoices.number, kind: invoices.kind, issuedAt: invoices.issuedAt, dueAt: invoices.dueAt, totalCents: invoices.totalCents, paidCents: invoices.paidCents, paymentLinkUrl: invoices.paymentLinkUrl, cancelsInvoiceId: invoices.cancelsInvoiceId })
      .from(invoices)
      // nur eigene Rechnungen – übernommener Altbestand (Import) erscheint nicht als „offen“ im Portal (Buchhaltung P1)
      .where(and(eq(invoices.organizationId, org), eq(invoices.patientId, link.patientId), eq(invoices.source, "crm"), inArray(invoices.status, ["issued", "partially_paid"])))
      .orderBy(asc(invoices.issuedAt));
    const open = invs.filter((i) => i.totalCents - i.paidCents > 0);
    // Storno: Belegart des stornierten Belegs („Storno Zuzahlungsquittung“ statt „Stornorechnung“), mandantengefiltert
    const cancelsIds = open.flatMap((i) => (i.kind === "credit_note" && i.cancelsInvoiceId ? [i.cancelsInvoiceId] : []));
    const cancelled = cancelsIds.length
      ? await tx.select({ id: invoices.id, kind: invoices.kind }).from(invoices).where(and(eq(invoices.organizationId, org), inArray(invoices.id, cancelsIds)))
      : [];
    // Gutscheine der Person = über eine ihrer Rechnungen verkauft
    const vs = await tx
      .select({ id: vouchers.id, code: vouchers.code, amountCents: vouchers.amountCents, validUntil: vouchers.validUntil, openingRedeemedCents: vouchers.openingRedeemedCents })
      .from(vouchers)
      .innerJoin(invoices, eq(invoices.id, vouchers.soldInvoiceId))
      .where(and(eq(vouchers.organizationId, org), isNull(vouchers.cancelledAt), eq(invoices.patientId, link.patientId)));
    const used = vs.length
      ? await tx
          .select({ voucherId: payments.voucherId, amountCents: payments.amountCents })
          .from(payments)
          .where(and(eq(payments.organizationId, org), inArray(payments.voucherId, vs.map((v) => v.id))))
      : [];
    return {
      firstName: p.firstName,
      // die Quelle (Doctolib, Kalender-Abo …) geht nicht an die Portalseite
      appointments: appts.map(({ id, startsAt, endsAt, status }) => ({ id, startsAt, endsAt, status, services: svc.filter((s) => s.appointmentId === id).map((s) => s.name), cancellable: canCancelOnline(startsAt) && !locked.has(id) })),
      invoices: open.map(({ cancelsInvoiceId, ...i }) => ({
        ...i,
        label: invoiceDocLabel(i.kind, cancelled.find((c) => c.id === cancelsInvoiceId)?.kind),
        paymentLinkUrl: i.paymentLinkUrl && /^https:\/\//i.test(i.paymentLinkUrl) ? i.paymentLinkUrl : null,
      })),
      vouchers: vs
        .map((v) => ({ code: v.code, validUntil: v.validUntil, balanceCents: voucherBalance(v.amountCents, used.filter((u) => u.voucherId === v.id), v.openingRedeemedCents) }))
        .filter((v) => v.balanceCents > 0),
    };
  });
  if (!data) return null;
  await audit({ organizationId: org, action: "portal.view", entity: "patient", entityId: link.patientId });
  return { practice: o, ...data };
}

/** Person des Links noch portalberechtigt (nicht archiviert, nicht verstorben)? */
async function portalPatientActive(tx: Tx, org: string, patientId: string) {
  const [p] = await tx.select({ archivedAt: patients.archivedAt, extra: patients.extra }).from(patients).where(and(eq(patients.organizationId, org), eq(patients.id, patientId)));
  return !!p && !p.archivedAt && !isDeceased(p.extra);
}

/** PDF für das Portal – nur, wenn die Rechnung der Person des Links gehört. */
export async function portalInvoicePdf(link: PortalLink, invoiceId: string) {
  if (!z.uuid().safeParse(invoiceId).success) return null;
  const [inv] = await withOrg(link.organizationId, async (tx) =>
    // verstorben/archiviert: kein Portal-Zugriff mehr (Defense in Depth – die Links sind ohnehin widerrufen)
    (await portalPatientActive(tx, link.organizationId, link.patientId))
      ? tx
          .select({ organizationId: invoices.organizationId, patientId: invoices.patientId, status: invoices.status, source: invoices.source })
          .from(invoices)
          .where(and(eq(invoices.organizationId, link.organizationId), eq(invoices.id, invoiceId)))
      : [],
  );
  // übernommener Altbestand (Import) erscheint nicht im Portal (Buchhaltung P1)
  if (!inv || inv.source !== "crm" || !invoiceVisibleInPortal(inv, link)) return null;
  const pdf = await invoicePdfForOrg(link.organizationId, invoiceId, { patientId: link.patientId });
  if (!pdf) return null;
  await audit({ organizationId: link.organizationId, action: "portal.invoice_pdf", entity: "invoice", entityId: invoiceId });
  return pdf;
}

export type PortalCancelResult = { ok: true; message: string; appointmentId: string } | { ok: false; error: string; phone?: string | null };

/** Absage durch die Person: ≥ 24 h vorher → Status „abgesagt“ + Nachricht im Posteingang; sonst Telefonnummer zeigen. */
export async function cancelPortalAppointment(link: PortalLink, appointmentId: string): Promise<PortalCancelResult> {
  const org = link.organizationId;
  const [o] = await db.select({ phone: organizations.phone }).from(organizations).where(eq(organizations.id, org));
  if (!z.uuid().safeParse(appointmentId).success) return { ok: false, error: "Termin nicht gefunden." };
  const res = await withOrg(org, async (tx) => {
    if (!(await portalPatientActive(tx, org, link.patientId))) return { ok: false as const, error: "Absage nicht möglich. Bitte wenden Sie sich an die Praxis.", phone: o?.phone ?? null };
    const [a] = await tx
      .select()
      .from(appointments)
      .where(and(eq(appointments.organizationId, org), eq(appointments.id, appointmentId), eq(appointments.patientId, link.patientId)))
      .for("update");
    if (!a || (a.status !== "planned" && a.status !== "confirmed")) return { ok: false as const, error: "Termin nicht gefunden oder bereits abgesagt." };
    if (!canCancelOnline(a.startsAt)) return { ok: false as const, error: "Eine Online-Absage ist nur bis 24 Stunden vor dem Termin möglich. Bitte rufen Sie uns an.", phone: o?.phone ?? null };
    if ((await portalLockedAppointmentIds(tx, org, [a])).size) return { ok: false as const, error: PORTAL_LOCKED_MSG, phone: o?.phone ?? null };
    await tx.update(appointments).set({ status: "cancelled", updatedAt: new Date() }).where(and(eq(appointments.organizationId, org), eq(appointments.id, a.id)));
    await tx.insert(messages).values({
      organizationId: org,
      patientId: link.patientId,
      channel: "none",
      direction: "inbound",
      subject: "Terminabsage über das Patientenportal",
      body: `Der Termin am ${dateDe(a.startsAt)} um ${timeDe(a.startsAt)} Uhr wurde über das Patientenportal abgesagt (${new Date().toISOString()}).`,
      status: "new",
      threadKey: `portal:${link.patientId}`,
    });
    return { ok: true as const, appointmentId: a.id, message: `Ihr Termin am ${dateDe(a.startsAt)} um ${timeDe(a.startsAt)} Uhr wurde abgesagt.` };
  });
  if (res.ok) await audit({ organizationId: org, action: "portal.appointment_cancel", entity: "appointment", entityId: appointmentId });
  return res;
}
