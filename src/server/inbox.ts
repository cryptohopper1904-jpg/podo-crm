import "server-only";
import { and, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { withOrg, type Tx } from "@/db";
import { messages, patients } from "@/db/schema";

/** Posteingang: „Neu“ und „Beantwortet“ werden getrennt gezählt und seitenweise geladen – viele beantwortete
 * Nachrichten verdecken so keine offene mehr (vorher: eine gemeinsame Grenze von 200). */
export const OPEN_PER_PAGE = 50;
export const ANSWERED_PER_PAGE = 30;

export type InboxRow = { m: typeof messages.$inferSelect; patient: { id: string; number: number; firstName: string | null; lastName: string } | null };
export type InboxList = { rows: InboxRow[]; total: number; page: number; pages: number };

async function list(tx: Tx, org: string, status: SQL, wanted: number, perPage: number): Promise<InboxList> {
  const where = and(eq(messages.organizationId, org), eq(messages.direction, "inbound"), status);
  const [c] = await tx.select({ n: count() }).from(messages).where(where);
  const total = Number(c?.n ?? 0);
  const pages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(1, Math.trunc(wanted) || 1), pages);
  const rows = await tx
    .select({ m: messages, patient: { id: patients.id, number: patients.number, firstName: patients.firstName, lastName: patients.lastName } })
    .from(messages)
    .leftJoin(patients, eq(patients.id, messages.patientId))
    .where(where)
    .orderBy(desc(messages.receivedAt), desc(messages.id))
    .limit(perPage)
    .offset((page - 1) * perPage);
  return { rows, total, page, pages };
}

export async function inboxPage(org: string, page: { open?: number; answered?: number } = {}): Promise<{ open: InboxList; answered: InboxList }> {
  return withOrg(org, async (tx) => ({
    open: await list(tx, org, inArray(messages.status, ["new", "suggested"]), page.open ?? 1, OPEN_PER_PAGE),
    answered: await list(tx, org, eq(messages.status, "answered"), page.answered ?? 1, ANSWERED_PER_PAGE),
  }));
}
