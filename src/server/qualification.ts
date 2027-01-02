import "server-only";
import { eq, sql } from "drizzle-orm";
import { withOrg } from "@/db";
import { organizations } from "@/db/schema";
import { audit } from "@/lib/audit";
import type { AuthContext } from "@/lib/auth/session";
import { readDocumentSettings } from "@/lib/practice-documents";
import { nextDocumentTitle, readQualification, titleConflict, type Qualification } from "@/lib/qualification";

/** Qualifikation speichern; die Bezeichnung in der Fußzeile der Belege folgt, solange die Praxis keinen eigenen Text hat. Rückgabe: Hinweis, wenn der eigene Text widerspricht. */
export async function saveQualification(auth: AuthContext, value: Qualification, source: "settings" | "onboarding"): Promise<string | null> {
  const org = auth.organization.id;
  return withOrg(org, async (tx) => {
    const [o] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org)).for("update");
    const settings = (o?.settings ?? {}) as Record<string, unknown>;
    const title = nextDocumentTitle(readDocumentSettings(settings).qualification, readQualification(settings), value);
    const documents = { ...((settings.documents ?? {}) as Record<string, unknown>), qualification: title };
    await tx
      .update(organizations)
      .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) || ${JSON.stringify({ qualification: value, documents })}::jsonb` })
      .where(eq(organizations.id, org));
    await audit({ organizationId: org, userId: auth.user.id, action: "settings.qualification", entity: "organization", entityId: org, meta: { kind: value.kind, source } }, tx);
    return titleConflict(title, value);
  });
}
