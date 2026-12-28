import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/safe-equal";
import { log } from "@/lib/log";
import { runReminders } from "@/server/reminders";
import { retryDueWebhooks } from "@/server/webhooks";
import { runPromoTrialReturns } from "@/server/promo-codes";
import { catchUpArchives } from "@/server/archive-catchup";
import { switchOffPendingCheckouts } from "@/server/checkout-off";
import { runPendingWaitlistOffers } from "@/server/calendar-status";

/** Zeitbudget je Lauf für das Nachholen des Beleg-Archivs (der Rest folgt im nächsten Lauf) */
const ARCHIVE_CATCHUP_BUDGET_MS = 20_000;
/** Zeitbudget je Lauf für das Abschalten von Zahlungslinks */
const CHECKOUT_OFF_BUDGET_MS = 10_000;

/**
 * Erinnerungs-Lauf (alle 15 Minuten): POST /api/cron/reminders mit `Authorization: Bearer ${CRON_SECRET}`.
 * - CRON_SECRET nicht gesetzt → 503 (fail closed)
 * - falsches/fehlendes Token → 401 (zeitkonstanter Vergleich)
 * GET wird ebenfalls akzeptiert (Vercel Cron ruft per GET mit demselben Header auf).
 * Zusätzlich: Wiederholung fehlgeschlagener/liegengebliebener Webhook-Ereignisse mit Backoff und Löschung alter
 * Ereignisse (Gesamt-Review H4/H7) – eigener Fehlerpfad, damit Erinnerungen davon unabhängig laufen.
 * Zusätzlich: abgelaufene Aktionscode-Testphasen aus dem Kostenlos-Tarif zurückstellen (runPromoTrialReturns, eigener
 * Fehlerpfad; läuft auch im nächtlichen Cron – die Hinweise versprechen „spätestens in der folgenden Nacht“).
 * Zusätzlich (nach den Erinnerungen): Beleg-Archiv nachholen (PDFs von Belegen/Zahlungsbelegen, deren Ablage
 * gescheitert war) – eigener Fehlerpfad, je Praxis abgesichert, Zeitbudget, Backoff nach Fehlversuchen.
 * Zusätzlich: Wartelisten-Angebote für Absagen aus dem Kalender nachholen, deren verzögerter Versand (Frist für
 * „Rückgängig“) nicht gelaufen ist (runPendingWaitlistOffers, nur letzte 24 h, eigener Fehlerpfad).
 * Zusätzlich: Zahlungslinks stornierter Rechnungen bei SumUp abschalten, wenn das beim Storno nicht gelang
 * (switchOffPendingCheckouts, mit Backoff, eigener Fehlerpfad).
 * Reihenfolge: Webhooks → Aktionscodes → Erinnerungen → Beleg-Archiv → Warteliste → Zahlungslinks; jeder Lauf mit eigenem try/catch,
 * ein Fehler stoppt die übrigen nicht (Antwort dann 500 mit den Zählern der gelaufenen Teile).
 * Antwort enthält nur Zähler, keine Personendaten.
 */

async function handle(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return NextResponse.json({ error: "Cron nicht eingerichtet" }, { status: 503 });
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!safeEqual(token, secret)) return NextResponse.json({ error: "Nicht autorisiert" }, { status: 401 });
  let webhooks: Awaited<ReturnType<typeof retryDueWebhooks>> | null = null;
  try {
    webhooks = await retryDueWebhooks();
  } catch (e) {
    log.error("cron.webhooks.failed", { error: e });
  }
  let promoReturns: Awaited<ReturnType<typeof runPromoTrialReturns>> | null = null;
  try {
    promoReturns = await runPromoTrialReturns();
  } catch (e) {
    log.error("cron.promo_return_free.failed", { error: e });
  }
  // Erinnerungen vor den Nachläufen (zeitkritisch); jeder Lauf mit eigenem Fehlerpfad – ein Fehler stoppt die anderen nicht
  let result: Awaited<ReturnType<typeof runReminders>> | null = null;
  try {
    result = await runReminders();
  } catch (e) {
    log.error("cron.reminders.failed", { error: e });
  }
  // Beleg-Archiv nachholen NACH den Erinnerungen, mit Zeitbudget und Backoff – läuft auch, wenn die Erinnerungen fehlschlagen
  let archives: Awaited<ReturnType<typeof catchUpArchives>> | null = null;
  try {
    // Startposition je Lauf zufällig: bei erschöpftem Budget kommen beim nächsten Mal andere Praxen zuerst dran
    archives = await catchUpArchives({ budgetMs: ARCHIVE_CATCHUP_BUDGET_MS, respectBackoff: true, startAt: Math.floor(Math.random() * 1_000_000) });
  } catch (e) {
    log.error("cron.archive_catchup.failed", { error: e });
  }
  // Wartelisten-Angebote nachholen (Obergrenze je Lauf)
  let waitlistOffers: Awaited<ReturnType<typeof runPendingWaitlistOffers>> | null = null;
  try {
    waitlistOffers = await runPendingWaitlistOffers();
  } catch (e) {
    log.error("cron.waitlist_pending.failed", { error: e });
  }
  let checkoutsOff: Awaited<ReturnType<typeof switchOffPendingCheckouts>> | null = null;
  try {
    checkoutsOff = await switchOffPendingCheckouts({ budgetMs: CHECKOUT_OFF_BUDGET_MS });
  } catch (e) {
    log.error("cron.checkout_off.failed", { error: e });
  }
  if (!result) return NextResponse.json({ error: "Lauf fehlgeschlagen", webhooks, promoReturns, archives, waitlistOffers, checkoutsOff }, { status: 500 });
  if (!webhooks) return NextResponse.json({ error: "Webhook-Wiederholung fehlgeschlagen", ...result, promoReturns, archives, waitlistOffers, checkoutsOff }, { status: 500 });
  return NextResponse.json({ ok: true, ...result, webhooks, promoReturns, archives, waitlistOffers, checkoutsOff }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = handle;
export const GET = handle;
