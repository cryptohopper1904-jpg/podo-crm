import "server-only";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { withOrg } from "@/db";
import { docSnippets } from "@/db/schema";
import { audit } from "@/lib/audit";
import type { AuthContext } from "@/lib/auth/session";
import { isSnippetField, SNIPPET_BODY_MAX, SNIPPET_FIELDS, SNIPPET_LIMIT, SNIPPET_TITLE_MAX, type DocSnippet } from "@/lib/doc-snippets";
import { assertCan, ForbiddenError } from "./authz";

/**
 * Eigene Textbausteine der Praxis für die Behandlungsdokumentation (Tabelle doc_snippets, Migration 0071).
 * Lesen und Einfügen: Doku-Schreibrecht (medical.write) – auch Azubis. Anlegen, Ändern und Löschen: nur Inhaber:in und
 * Podolog:in (canEditSnippets) – Azubis dokumentieren unter Gegenzeichnung und sollen die Vorlagen der Praxis nicht ändern.
 * PodoHero liefert keine medizinischen Texte mit; die Liste ist anfangs leer.
 */
type Auth = Pick<AuthContext, "can" | "organization" | "user">;

/**
 * Wer Textbausteine anlegt, ändert und löscht: Doku-Schreibrecht UND Termin-Schreibrecht. Laut Rollenmatrix
 * (src/lib/auth/permissions.ts) trifft das genau Inhaber:in und Podolog:in: Azubis fehlt appointments.write, dem Empfang
 * medical.write. Bewusst nicht settings.manage (das hat auch der Support).
 */
export const canEditSnippets = (auth: Pick<AuthContext, "can">): boolean => auth.can("medical.write") && auth.can("appointments.write");

function assertEdit(auth: Pick<AuthContext, "can">) {
  if (!canEditSnippets(auth)) throw new ForbiddenError("Textbausteine bearbeiten");
}

/** Zeilenumbrüche vereinheitlichen (CRLF/CR → LF), bevor die Länge geprüft wird – Browser senden Textareas mit CRLF. */
const lf = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n") : v);

const input = z.object({
  title: z.string().trim().min(1, "Bitte einen Titel angeben.").max(SNIPPET_TITLE_MAX, `Der Titel darf höchstens ${SNIPPET_TITLE_MAX} Zeichen haben.`),
  body: z.preprocess(lf, z.string().trim().min(1, "Bitte den Text des Bausteins eingeben.").max(SNIPPET_BODY_MAX, `Der Text darf höchstens ${SNIPPET_BODY_MAX} Zeichen haben.`)),
  field: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.enum(SNIPPET_FIELDS).nullable()),
});

const toSnippet = (r: { id: string; title: string; body: string; field: string | null }): DocSnippet => ({ id: r.id, title: r.title, body: r.body, field: isSnippetField(r.field) ? r.field : null });

export async function listDocSnippets(auth: Auth): Promise<DocSnippet[]> {
  assertCan(auth, "medical.write");
  const org = auth.organization.id;
  const rows = await withOrg(org, (tx) =>
    tx.select({ id: docSnippets.id, title: docSnippets.title, body: docSnippets.body, field: docSnippets.field }).from(docSnippets).where(eq(docSnippets.organizationId, org)).orderBy(asc(docSnippets.title), asc(docSnippets.createdAt)).limit(SNIPPET_LIMIT),
  );
  return rows.map(toSnippet);
}

/** Anlegen (ohne `id`) oder Ändern. Fehler als Meldung für das Formular. */
export async function saveDocSnippet(auth: Auth, raw: { id?: string; title: unknown; body: unknown; field?: unknown }): Promise<{ id: string } | { error: string }> {
  assertEdit(auth);
  const org = auth.organization.id;
  const parsed = input.safeParse({ title: raw.title, body: raw.body, field: raw.field });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  const d = parsed.data;
  const res = await withOrg(org, async (tx) => {
    if (raw.id) {
      const [r] = await tx.update(docSnippets).set({ ...d, updatedAt: new Date() }).where(and(eq(docSnippets.organizationId, org), eq(docSnippets.id, raw.id))).returning({ id: docSnippets.id });
      return r ? { id: r.id } : { error: "Textbaustein nicht gefunden." };
    }
    // paralleles Anlegen darf die Obergrenze nicht überschreiten: pro Mandant serialisieren
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`doc-snippets:${org}`}))`);
    const [{ n }] = await tx.select({ n: count() }).from(docSnippets).where(eq(docSnippets.organizationId, org));
    if (n >= SNIPPET_LIMIT) return { error: `Es sind höchstens ${SNIPPET_LIMIT} Textbausteine möglich. Bitte lösche zuerst einen, den du nicht mehr brauchst.` };
    const [r] = await tx.insert(docSnippets).values({ ...d, organizationId: org }).returning({ id: docSnippets.id });
    return { id: r.id };
  });
  // Protokoll ohne Inhalt (der Text kann Fachliches enthalten)
  if ("id" in res) await audit({ organizationId: org, userId: auth.user.id, action: raw.id ? "doc_snippet.update" : "doc_snippet.create", entity: "doc_snippet", entityId: res.id });
  return res;
}

export async function deleteDocSnippet(auth: Auth, id: string): Promise<boolean> {
  assertEdit(auth);
  const org = auth.organization.id;
  const rows = await withOrg(org, (tx) => tx.delete(docSnippets).where(and(eq(docSnippets.organizationId, org), eq(docSnippets.id, id))).returning({ id: docSnippets.id }));
  if (rows.length) await audit({ organizationId: org, userId: auth.user.id, action: "doc_snippet.delete", entity: "doc_snippet", entityId: id });
  return rows.length > 0;
}
