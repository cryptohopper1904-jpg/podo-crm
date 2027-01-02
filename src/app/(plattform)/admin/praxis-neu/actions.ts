"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { STATES } from "@/lib/holidays";
import { createRateLimiter } from "@/lib/rate-limit";
import { requirePlatformAdmin } from "@/server/platform";
import { createPractice, CreatePracticeError } from "@/server/platform-practices";

/** `practice` gesetzt = Praxis ist angelegt (das Formular wird dann durch die Erfolgsmeldung ersetzt) */
export type PracticeState = { error?: string; practice?: { id: string; name: string; message: string; mailFailed: boolean } } | undefined;

/** Einladungen gehen im Namen von PodoHero raus: höchstens 20 je Admin und Stunde */
const createLimiter = createRateLimiter({ windowMs: 3600_000, max: 20 });

const schema = z.object({
  name: z.string().trim().min(2, "Bitte den Praxisnamen angeben.").max(120).refine((v) => !/https?:|www\.|\/\/|[\p{L}\p{N}-]{2,}\.(de|com|net|org|info|biz|eu|io|app|at|ch|co|me|online|shop|site|xyz|berlin|ly|tv)(?![\p{L}\p{N}])/iu.test(v), "Bitte keine Web-Adresse im Praxisnamen. Nach einem Punkt ein Leerzeichen setzen."),
  state: z.string().refine((v) => Object.hasOwn(STATES, v), "Bitte das Bundesland wählen."),
  billingMode: z.enum(["with_gkv", "private_only"]),
  ownerName: z.string().trim().min(2, "Bitte den Namen der Inhaberin bzw. des Inhabers angeben.").max(120),
  ownerEmail: z.string().trim().toLowerCase().max(254).pipe(z.email("Bitte eine gültige E-Mail-Adresse angeben.")),
  checked: z.literal("on", { message: "Bitte bestätige, dass die Adresse dieser Person gehört." }),
});

export async function createPracticeAction(_: PracticeState, form: FormData): Promise<PracticeState> {
  const row = await requirePlatformAdmin();
  const d = schema.safeParse({ ...Object.fromEntries(form), billingMode: form.get("privateOnly") === "on" ? "private_only" : "with_gkv" });
  if (!d.success) return { error: d.error.issues[0]?.message ?? "Eingaben prüfen." };
  if (!createLimiter.take(row.user.id)) return { error: "Zu viele neue Praxen in kurzer Zeit. Bitte in einer Stunde erneut versuchen." };
  try {
    const r = await createPractice(row.user.id, d.data);
    revalidatePath("/admin");
    const message = r.ownerExisted
      ? r.mailSent
        ? "Das vorhandene Konto ist jetzt Inhaber:in. Eine Nachricht ist per E-Mail unterwegs, das Passwort bleibt gleich."
        : "Das vorhandene Konto ist jetzt Inhaber:in. Die E-Mail dazu ging nicht raus, bitte sag der Person selbst Bescheid."
      : r.mailSent
        ? "Der Link zum Festlegen des Passworts ist per E-Mail unterwegs (30 Minuten gültig)."
        : "Die E-Mail mit dem Passwort-Link ging nicht raus. Schick den Link auf der Seite „Admin“ bei dieser Praxis noch einmal.";
    return { practice: { id: r.organizationId, name: d.data.name, message, mailFailed: !r.mailSent } };
  } catch (e) {
    if (e instanceof CreatePracticeError) return { error: e.message };
    throw e;
  }
}
