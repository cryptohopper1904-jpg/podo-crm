"use server";

import { requestMeta } from "@/lib/auth/session";
import { parseAnamnesis } from "@/lib/anamnesis";
import { hashLinkToken, isWellFormedToken } from "@/lib/patient-link";
import { clientKey, createRateLimiter } from "@/lib/rate-limit";
import { formWithinLimits } from "@/lib/form-limits";
import { ONLINE_CONSENTS, submitOnlineAnamnesis, type OnlineConsent } from "@/server/anamnesis";

export type OnlineAnamnesisState = { error?: string; /** Feld zur Meldung */ field?: string; done?: boolean } | undefined;

// Drosselung je Anschluss wie bei der Online-Buchung (clientKey: IPv6 je /64, ohne IP eigener Eimer je Browser; Prozessspeicher mit Eviction; für mehrere Instanzen: Redis)
// Je Anschluss großzügig: Im Wartezimmer füllen mehrere Personen über dasselbe WLAN aus, auch Fehlversuche zählen.
const perConnection = createRateLimiter({ windowMs: 3600_000, max: 60, maxKeys: 5000 });
// Je Link eng: ein Link gehört zu einer Person und gilt einmal
const perLink = createRateLimiter({ windowMs: 3600_000, max: 10, maxKeys: 5000 });
const TOO_MANY = "Zu viele Versuche. Bitte später erneut versuchen oder die Praxis anrufen.";

const INVALID = "Dieser Link ist ungültig, abgelaufen oder wurde bereits verwendet. Bitte wenden Sie sich an die Praxis.";

export async function submitOnlineAnamnesisAction(_: OnlineAnamnesisState, form: FormData): Promise<OnlineAnamnesisState> {
  const meta = await requestMeta();
  const { ip } = meta;
  if (perConnection.limited(clientKey(meta))) return { error: TOO_MANY };
  if (!formWithinLimits(form)) return { error: "Das Formular ist zu groß. Bitte Angaben kürzen." };
  if (String(form.get("website") ?? "") !== "") return { error: INVALID }; // Honeypot
  const token = form.get("token");
  if (!isWellFormedToken(token)) return { error: INVALID };
  if (perLink.limited(hashLinkToken(token))) return { error: TOO_MANY };
  if (form.get("privacy") !== "on") return { error: "Bitte bestätigen Sie, dass Sie die Datenschutzhinweise gelesen haben." };
  const parsed = parseAnamnesis(Object.fromEntries(form), "online");
  if (!parsed.ok) return { error: parsed.error, field: parsed.field };
  const granted = ONLINE_CONSENTS.filter((c): c is OnlineConsent => form.get(`consent_${c}`) === "on");
  const res = await submitOnlineAnamnesis(token, parsed.data, granted, { ip });
  if (!res.ok) return { error: INVALID };
  // Keine Daten zurückgeben – nur Bestätigung
  return { done: true };
}
