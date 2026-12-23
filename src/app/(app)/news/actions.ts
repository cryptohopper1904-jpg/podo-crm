"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth/session";
import { createRateLimiter } from "@/lib/rate-limit";
import { refreshNews } from "@/server/news";

export type NewsState = { error?: string; ok?: string } | undefined;

/** Je Praxis höchstens 2 Abrufe in 30 Minuten; über alle Praxen höchstens einer je 5 Minuten (jeder Abruf lädt alle Feeds). */
const perOrg = createRateLimiter({ windowMs: 30 * 60_000, max: 2 });
const allOrgs = createRateLimiter({ windowMs: 5 * 60_000, max: 1 });

/**
 * Manueller Abruf („Jetzt aktualisieren“); läuft zusätzlich automatisch über /api/cron/news.
 * Nur Inhaber:in (settings.manage), gedrosselt. Es wird nie der KI-Dienst der Praxis verwendet: die Meldungen stehen in
 * einer gemeinsamen Tabelle für alle Praxen (Sicherheitsprüfung M1) – gespeichert wird der geprüfte Anrisstext.
 */
export async function refreshNewsAction(): Promise<NewsState> {
  const auth = await requireAuth("settings.manage");
  if (perOrg.limited(auth.organization.id)) return { error: "Die Meldungen wurden gerade erst aktualisiert. Bitte später erneut versuchen – der Abruf läuft auch automatisch." };
  if (allOrgs.limited("all")) return { error: "Die Meldungen werden gerade aktualisiert. Bitte in einigen Minuten erneut versuchen." };
  const r = await refreshNews();
  if (r.loaded === 0) return { error: `Keine Meldungen geladen. ${r.errors.join("; ")}` };
  await audit({
    organizationId: auth.organization.id,
    userId: auth.user.id,
    action: "news.refresh",
    meta: { loaded: r.loaded, relevant: r.relevant, added: r.added, removed: r.removed, errors: r.errors.length },
  });
  revalidatePath("/news");
  return { ok: `${r.added} neue Podologie-Meldungen.${r.removed ? ` ${r.removed} nicht relevante entfernt.` : ""}${r.errors.length ? ` Hinweise: ${r.errors.join("; ")}` : ""}` };
}
